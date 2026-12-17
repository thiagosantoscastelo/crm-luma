import fs from "node:fs";
import path from "node:path";
import axios from "axios";
import { PDFParse } from "pdf-parse";
import { prisma } from "../config/prisma";
import { decryptSecret } from "./crypto";
import { logger } from "../config/logger";
import { UPLOADS_DIR, saveBufferToUploads } from "./mediaStorage";
import { APPROVED_REPLY_TAG } from "./aiProvider";

const EMBEDDING_MODEL = "text-embedding-3-small";
const CHUNK_SIZE = 800;
const CHUNK_OVERLAP = 100;

export async function getAuxOpenAIKey(): Promise<string | null> {
  const aux = await prisma.aIAuxKeys.findFirst();
  if (aux?.openaiApiKeyEncrypted) return decryptSecret(aux.openaiApiKeyEncrypted);

  const activeOpenAI = await prisma.aISettings.findFirst({ where: { active: true, provider: "OPENAI" } });
  if (activeOpenAI) return decryptSecret(activeOpenAI.apiKeyEncrypted);

  return null;
}

async function extractText(buffer: Buffer, mimeType: string): Promise<string> {
  if (mimeType === "application/pdf") {
    const parser = new PDFParse({ data: buffer });
    try {
      const result = await parser.getText();
      return result.text ?? "";
    } finally {
      await parser.destroy();
    }
  }
  if (mimeType.startsWith("text/")) {
    return buffer.toString("utf-8");
  }
  return "";
}

function chunkText(text: string, size = CHUNK_SIZE, overlap = CHUNK_OVERLAP): string[] {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return [];

  const chunks: string[] = [];
  let start = 0;
  while (start < clean.length) {
    const end = Math.min(start + size, clean.length);
    chunks.push(clean.slice(start, end));
    if (end === clean.length) break;
    start = end - overlap;
  }
  return chunks;
}

async function embedTexts(texts: string[], apiKey: string): Promise<number[][]> {
  const response = await axios.post(
    "https://api.openai.com/v1/embeddings",
    { model: EMBEDDING_MODEL, input: texts },
    { headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" }, timeout: 30000 }
  );
  return response.data.data.map((d: { embedding: number[] }) => d.embedding);
}

export async function processDocument(documentId: string): Promise<void> {
  const doc = await prisma.knowledgeDocument.findUnique({ where: { id: documentId } });
  if (!doc) return;

  try {
    const apiKey = await getAuxOpenAIKey();
    if (!apiKey) {
      throw new Error("Nenhuma chave da OpenAI configurada (Configurações → Inteligência Artificial)");
    }

    const filePath = path.join(UPLOADS_DIR, path.basename(doc.fileUrl));
    const buffer = fs.readFileSync(filePath);
    const extracted = await extractText(buffer, doc.mimeType);
    const fullText = [doc.description, extracted].filter(Boolean).join("\n\n").trim();

    if (!fullText) {
      throw new Error("Nenhum texto extraído do arquivo — para imagens, preencha a descrição.");
    }

    const chunks = chunkText(fullText);
    const embeddings = await embedTexts(chunks, apiKey);

    await prisma.$transaction([
      prisma.knowledgeChunk.deleteMany({ where: { documentId } }),
      prisma.knowledgeChunk.createMany({
        data: chunks.map((content, i) => ({
          documentId,
          content,
          embedding: embeddings[i],
          chunkIndex: i,
        })),
      }),
      prisma.knowledgeDocument.update({ where: { id: documentId }, data: { status: "READY", errorMessage: null } }),
    ]);
  } catch (err) {
    const message = axios.isAxiosError(err) ? JSON.stringify(err.response?.data ?? err.message) : String(err);
    logger.error({ err: message, documentId }, "Falha ao processar documento da base de conhecimento");
    await prisma.knowledgeDocument.update({ where: { id: documentId }, data: { status: "FAILED", errorMessage: message.slice(0, 500) } });
  }
}

export interface ApprovedReplyInput {
  question: string;
  answer: string;
  context: Array<{ role: "user" | "assistant"; content: string }>;
  attachments: string[];
  aiSettingsId: string;
}

/**
 * Guarda uma resposta corrigida no Testar IA como documento da base de conhecimento. Fica num trecho
 * unico (pergunta e resposta juntas) indexado pela pergunta do cliente, para a busca trazer o exemplo
 * inteiro quando alguem perguntar algo parecido.
 */
export async function createApprovedReplyDocument(input: ApprovedReplyInput): Promise<{ id: string; fileName: string }> {
  const apiKey = await getAuxOpenAIKey();
  if (!apiKey) throw new Error("Nenhuma chave da OpenAI configurada para a base de conhecimento (Configurações → Inteligência Artificial)");

  const contextText = input.context
    .map((m) => `${m.role === "user" ? "Cliente" : "Atendente"}: ${m.content}`)
    .join("\n");
  const content = [
    `${APPROVED_REPLY_TAG} (modelo de resposta para perguntas parecidas)`,
    contextText ? `Conversa antes da pergunta:\n${contextText}` : "",
    `Pergunta do cliente: ${input.question}`,
    `Resposta aprovada: ${input.answer}`,
    input.attachments.length ? `Arquivos enviados junto: ${input.attachments.join(", ")}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");

  const [embedding] = await embedTexts([`Pergunta do cliente: ${input.question}`], apiKey);
  const title = input.question.replace(/\s+/g, " ").trim().slice(0, 60);
  const fileName = `Resposta aprovada - ${title}.txt`;
  const buffer = Buffer.from(content, "utf-8");
  const saved = saveBufferToUploads(buffer, "text/plain", fileName);

  const doc = await prisma.knowledgeDocument.create({
    data: {
      fileName,
      mimeType: "text/plain",
      fileUrl: saved.relativeUrl,
      sizeBytes: buffer.length,
      status: "READY",
      aiLinks: { create: [{ aiSettingsId: input.aiSettingsId }] },
      chunks: { create: [{ content, embedding, chunkIndex: 0 }] },
    },
  });
  return { id: doc.id, fileName };
}

function cosineSimilarity(a: number[], b: number[]): number {
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

export interface KnowledgeMatch {
  documentId: string;
  fileName: string;
  fileUrl: string;
  mimeType: string;
  content: string;
  score: number;
}

export async function searchRelevantChunks(query: string, topK = 5, aiSettingsId?: string | null): Promise<KnowledgeMatch[]> {
  if (!query.trim()) return [];

  const apiKey = await getAuxOpenAIKey();
  if (!apiKey) return [];

  const chunks = await prisma.knowledgeChunk.findMany({
    where: {
      document: {
        active: true,
        status: "READY",
        // sem nenhum vinculo de IA = disponivel pra todas; com vinculo, so pra IA resolvida
        ...(aiSettingsId ? { OR: [{ aiLinks: { none: {} } }, { aiLinks: { some: { aiSettingsId } } }] } : {}),
      },
    },
    include: { document: { select: { id: true, fileName: true, fileUrl: true, mimeType: true } } },
  });
  if (chunks.length === 0) return [];

  let queryEmbedding: number[];
  try {
    [queryEmbedding] = await embedTexts([query], apiKey);
  } catch (err) {
    logger.error({ err }, "Falha ao gerar embedding da pergunta para busca na base de conhecimento");
    return [];
  }

  return chunks
    .map((chunk) => ({
      documentId: chunk.document.id,
      fileName: chunk.document.fileName,
      fileUrl: chunk.document.fileUrl,
      mimeType: chunk.document.mimeType,
      content: chunk.content,
      score: cosineSimilarity(queryEmbedding, chunk.embedding as number[]),
    }))
    .sort((a, b) => b.score - a.score)
    .slice(0, topK);
}
