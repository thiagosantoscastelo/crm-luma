import axios from "axios";
import { prisma } from "../config/prisma";
import { decryptSecret } from "./crypto";
import { logger } from "../config/logger";
import { PlanCandidate, buildPlansContext, chosenPlanToolProperty, readChosenPlanId, CHOSEN_PLAN_FIELD } from "./leadPlanInterest";

export type ContentPart = { type: "text"; text: string } | { type: "image"; base64: string; mimeType: string };

export interface ChatMessage {
  role: "user" | "assistant";
  content: string | ContentPart[];
}

// Contexto textual (RAG) usado só pra IA responder com precisão — NUNCA vira anexo.
export interface KnowledgeCandidate {
  id: string;
  fileName: string;
  content: string;
}

// Catalogo de arquivos que a IA pode escolher enviar ao cliente — separado da base de
// conhecimento. Sem chunking/embeddings: a IA decide direto pelo nome/descricao.
export interface SendableFileCandidate {
  id: string;
  fileName: string;
  description: string;
}

export interface AIReplyResult {
  text: string;
  /** Arquivos enviaveis escolhidos pela IA, na ordem de envio (no maximo MAX_ATTACHMENTS). */
  attachDocumentIds: string[];
  /** Plano/servico que o cliente disse que quer (id de Service), ou null quando nao escolheu/trocou. */
  chosenPlanId: string | null;
}

/** Planos ativos e o plano ja marcado no lead, para a IA registrar a escolha do cliente. */
export interface PlanContext {
  plans: PlanCandidate[];
  currentPlanId: string | null;
}

const MAX_ATTACHMENTS = 3;

type AISettingsRow = {
  id: string;
  provider: string;
  apiKeyEncrypted: string;
  model: string;
  baseUrl: string | null;
  systemPrompt: string;
  temperature: unknown;
  maxTokens: number;
  whatsAppInstanceId?: string | null;
};

const TOOL_NAME = "responder_cliente";

/** Marca dos exemplos salvos pelo Testar IA na base de conhecimento. */
export const APPROVED_REPLY_TAG = "RESPOSTA APROVADA PELA EQUIPE";

// IA especifica da instancia da conversa tem prioridade; sem uma, cai na IA padrao (sem numero vinculado).
export async function resolveActiveAISettings(instanceId: string | null): Promise<AISettingsRow | null> {
  if (instanceId) {
    const specific = await prisma.aISettings.findFirst({ where: { active: true, whatsAppInstanceId: instanceId } });
    if (specific) return specific;
  }
  return prisma.aISettings.findFirst({ where: { active: true, whatsAppInstanceId: null }, orderBy: { updatedAt: "desc" } });
}

function buildKnowledgeContext(candidates: KnowledgeCandidate[]): string {
  if (candidates.length === 0) return "";
  const items = candidates.map((c) => `[id: ${c.id}] ${c.fileName}\n${c.content}`).join("\n\n---\n\n");
  const approvedGuide = candidates.some((c) => c.content.includes(APPROVED_REPLY_TAG))
    ? `\nTrechos marcados "${APPROVED_REPLY_TAG}" são respostas corrigidas pela equipe. Quando a mensagem do cliente for parecida com a pergunta de um deles, ` +
      `responda seguindo a resposta aprovada: mesmas informações, mesmo tom e mesmo formato, adaptando só o que a conversa atual exigir ` +
      `(nome do cliente, detalhes já ditos). Se ela cita arquivos enviados junto, envie os mesmos quando estiverem na lista de arquivos.`
    : "";
  return `\n\nContexto da base de conhecimento (use para responder com precisão — isto é só referência, nunca é um arquivo pra anexar):${approvedGuide}\n${items}`;
}

function buildSendableFilesContext(files: SendableFileCandidate[]): string {
  if (files.length === 0) return "";
  const items = files.map((f) => `- [id: ${f.id}] ${f.fileName} — quando usar: ${f.description || "sem descrição"}`).join("\n");
  return (
    `\n\nARQUIVOS PARA ENVIAR AO CLIENTE (imagens, vídeos e documentos que vão junto da sua resposta no WhatsApp):\n${items}\n\n` +
    `Regras de envio de arquivos:\n` +
    `- Sempre que o cliente perguntar sobre um assunto que um destes arquivos cobre (pela descrição "quando usar" ou pelo nome), ` +
    `ENVIE o arquivo colocando o id dele em "anexar_documentos_ids". Não descreva o conteúdo do arquivo no lugar de enviá-lo.\n` +
    `- Se o cliente pedir explicitamente um arquivo, foto, tabela, vídeo ou material, envie o que corresponder.\n` +
    `- Pode enviar até ${MAX_ATTACHMENTS} arquivos na mesma resposta quando o assunto pedir mais de um (ex.: os dois planos).\n` +
    `- Não reenvie um arquivo que já foi enviado nesta conversa, a menos que o cliente peça de novo.\n` +
    `- Se nenhum arquivo tiver relação com a mensagem, deixe "anexar_documentos_ids" vazio.\n` +
    `- Escreva a mensagem considerando que o arquivo chega junto (ex.: "Te mandei aqui a tabela dos planos").`
  );
}

export function buildResponderTool(files: SendableFileCandidate[], plans: PlanCandidate[] = []) {
  const properties: Record<string, unknown> = {
    mensagem: { type: "string", description: "Texto da resposta ao cliente." },
  };
  if (files.length > 0) {
    properties.anexar_documentos_ids = {
      type: "array",
      items: { type: "string", enum: files.map((f) => f.id) },
      maxItems: MAX_ATTACHMENTS,
      description:
        "Ids dos arquivos (da lista ARQUIVOS PARA ENVIAR AO CLIENTE) que devem ir junto com a resposta. Preencha sempre que o assunto da mensagem do cliente corresponder a um arquivo; vazio se nenhum tiver relação.",
    };
  }
  const planProperty = chosenPlanToolProperty(plans);
  if (planProperty) properties[CHOSEN_PLAN_FIELD] = planProperty;
  return {
    name: TOOL_NAME,
    description: "Use esta função sempre para formular sua resposta ao cliente.",
    parameters: { type: "object", properties, required: ["mensagem"] },
  };
}

export function parseToolArguments(raw: unknown): AIReplyResult | null {
  const args = typeof raw === "string" ? JSON.parse(raw) : raw;
  if (!args?.mensagem) return null;
  const ids: unknown[] = Array.isArray(args.anexar_documentos_ids) ? args.anexar_documentos_ids : args.anexar_documento_id ? [args.anexar_documento_id] : [];
  const attachDocumentIds = Array.from(new Set(ids.filter((id): id is string => typeof id === "string" && id.length > 0))).slice(0, MAX_ATTACHMENTS);
  return { text: String(args.mensagem).trim(), attachDocumentIds, chosenPlanId: readChosenPlanId(args) };
}

function toOpenAIContent(content: string | ContentPart[]) {
  if (typeof content === "string") return content;
  return content.map((part) =>
    part.type === "text" ? { type: "text", text: part.text } : { type: "image_url", image_url: { url: `data:${part.mimeType};base64,${part.base64}` } }
  );
}

// Modelos Claude recentes mudaram o contrato da API:
// - Opus 5.5, Sonnet 5.5, Fable/Mythos 5.1+ retornam 400 para tool_choice forcado ("tool"/"any");
// - Opus 4.7+, Sonnet 5+, Haiku 5+, Fable e Mythos retornam 400 para temperature.
// Modelos antigos (ex.: Sonnet 4.6, Haiku 4.5) continuam com o comportamento original.
export function anthropicModelOptions(model: string): { forcedToolChoice: boolean; temperature: boolean } {
  const m = model.toLowerCase();
  const noForcedTool = /claude-(opus|sonnet)-(5-[5-9]|[6-9])|claude-(fable|mythos)-(5-[1-9]|[6-9])/.test(m);
  const noTemperature = /claude-(fable|mythos)|claude-opus-(4-[7-9]|[5-9])|claude-sonnet-[5-9]|claude-haiku-[5-9]/.test(m);
  return { forcedToolChoice: !noForcedTool, temperature: !noTemperature };
}

function toAnthropicContent(content: string | ContentPart[]) {
  if (typeof content === "string") return content;
  return content.map((part) =>
    part.type === "text"
      ? { type: "text", text: part.text }
      : { type: "image", source: { type: "base64", media_type: part.mimeType, data: part.base64 } }
  );
}

export async function generateAIReply(
  settings: AISettingsRow | null,
  conversationHistory: ChatMessage[],
  knowledgeCandidates: KnowledgeCandidate[] = [],
  sendableFiles: SendableFileCandidate[] = [],
  planContext: PlanContext = { plans: [], currentPlanId: null }
): Promise<AIReplyResult | null> {
  if (!settings) {
    logger.warn("Nenhuma configuracao de IA ativa encontrada para esta instancia");
    return null;
  }

  try {
    return await requestAIReply(settings, conversationHistory, knowledgeCandidates, sendableFiles, planContext);
  } catch (err) {
    const detail = axios.isAxiosError(err) ? JSON.stringify(err.response?.data) : String(err);
    logger.error({ detail }, "Falha ao gerar resposta de IA");
    return null;
  }
}

/** Mesma geracao do atendimento, mas propaga o erro do provedor (usado no ambiente de teste). */
export async function requestAIReply(
  settings: AISettingsRow,
  conversationHistory: ChatMessage[],
  knowledgeCandidates: KnowledgeCandidate[] = [],
  sendableFiles: SendableFileCandidate[] = [],
  planContext: PlanContext = { plans: [], currentPlanId: null }
): Promise<AIReplyResult | null> {
  const apiKey = decryptSecret(settings.apiKeyEncrypted);
  const systemPrompt =
    settings.systemPrompt +
    buildKnowledgeContext(knowledgeCandidates) +
    buildSendableFilesContext(sendableFiles) +
    buildPlansContext(planContext.plans, planContext.currentPlanId);
  const tool = buildResponderTool(sendableFiles, planContext.plans);
  if (settings.provider === "OPENAI") return callOpenAI(settings, apiKey, conversationHistory, systemPrompt, tool);
  if (settings.provider === "ANTHROPIC") return callAnthropic(settings, apiKey, conversationHistory, systemPrompt, tool);
  return callOpenAICompatible(settings, apiKey, conversationHistory, systemPrompt, tool);
}

async function callOpenAI(
  settings: { model: string; temperature: any; maxTokens: number },
  apiKey: string,
  history: ChatMessage[],
  systemPrompt: string,
  tool: ReturnType<typeof buildResponderTool>
): Promise<AIReplyResult | null> {
  const response = await axios.post(
    "https://api.openai.com/v1/chat/completions",
    {
      model: settings.model,
      temperature: Number(settings.temperature),
      // Modelos novos (gpt-5.x, o-series) recusam max_tokens; max_completion_tokens vale para todos na API oficial.
      max_completion_tokens: settings.maxTokens,
      messages: [{ role: "system", content: systemPrompt }, ...history.map((m) => ({ role: m.role, content: toOpenAIContent(m.content) }))],
      tools: [{ type: "function", function: tool }],
      tool_choice: { type: "function", function: { name: tool.name } },
    },
    { headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" }, timeout: 30000 }
  );

  const message = response.data?.choices?.[0]?.message;
  const toolCall = message?.tool_calls?.[0];
  if (toolCall?.function?.arguments) {
    const parsed = parseToolArguments(toolCall.function.arguments);
    if (parsed) return parsed;
  }
  // Fallback: modelo respondeu em texto puro apesar do tool_choice forcado.
  const text = message?.content?.trim();
  return text ? { text, attachDocumentIds: [], chosenPlanId: null } : null;
}

async function callAnthropic(
  settings: { model: string; temperature: any; maxTokens: number },
  apiKey: string,
  history: ChatMessage[],
  systemPrompt: string,
  tool: ReturnType<typeof buildResponderTool>
): Promise<AIReplyResult | null> {
  const options = anthropicModelOptions(settings.model);
  const response = await axios.post(
    "https://api.anthropic.com/v1/messages",
    {
      model: settings.model,
      // Sem tool_choice forcado, a instrucao no system prompt garante o uso da ferramenta
      system: options.forcedToolChoice ? systemPrompt : `${systemPrompt}\n\nResponda SEMPRE chamando a ferramenta "${tool.name}".`,
      max_tokens: settings.maxTokens,
      ...(options.temperature ? { temperature: Number(settings.temperature) } : {}),
      messages: history.map((m) => ({ role: m.role, content: toAnthropicContent(m.content) })),
      tools: [{ name: tool.name, description: tool.description, input_schema: tool.parameters }],
      tool_choice: options.forcedToolChoice ? { type: "tool", name: tool.name } : { type: "auto" },
    },
    {
      headers: { "x-api-key": apiKey, "anthropic-version": "2023-06-01", "Content-Type": "application/json" },
      timeout: 30000,
    }
  );

  if (response.data?.stop_reason === "refusal") {
    logger.warn({ model: settings.model }, "IA recusou responder (stop_reason refusal)");
    return null;
  }
  const blocks = response.data?.content ?? [];
  const toolUse = blocks.find((b: { type: string }) => b.type === "tool_use");
  if (toolUse?.input) {
    const parsed = parseToolArguments(toolUse.input);
    if (parsed) return parsed;
  }
  // Fallback: nenhum tool_use no retorno, usa os blocks de texto.
  const text = blocks
    .filter((b: { type: string }) => b.type === "text")
    .map((b: { type: string; text?: string }) => b.text ?? "")
    .join("")
    .trim();
  return text ? { text, attachDocumentIds: [], chosenPlanId: null } : null;
}

async function callOpenAICompatible(
  settings: { model: string; temperature: any; maxTokens: number; baseUrl: string | null },
  apiKey: string,
  history: ChatMessage[],
  systemPrompt: string,
  tool: ReturnType<typeof buildResponderTool>
): Promise<AIReplyResult | null> {
  if (!settings.baseUrl) {
    logger.warn("Provedor de IA customizado sem baseUrl configurada");
    return null;
  }
  const response = await axios.post(
    `${settings.baseUrl.replace(/\/$/, "")}/chat/completions`,
    {
      model: settings.model,
      temperature: Number(settings.temperature),
      max_tokens: settings.maxTokens,
      messages: [{ role: "system", content: systemPrompt }, ...history.map((m) => ({ role: m.role, content: toOpenAIContent(m.content) }))],
      tools: [{ type: "function", function: tool }],
      tool_choice: { type: "function", function: { name: tool.name } },
    },
    { headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" }, timeout: 30000 }
  );

  const message = response.data?.choices?.[0]?.message;
  const toolCall = message?.tool_calls?.[0];
  if (toolCall?.function?.arguments) {
    const parsed = parseToolArguments(toolCall.function.arguments);
    if (parsed) return parsed;
  }
  const text = message?.content?.trim();
  return text ? { text, attachDocumentIds: [], chosenPlanId: null } : null;
}
