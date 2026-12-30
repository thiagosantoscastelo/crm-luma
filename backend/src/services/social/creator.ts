// ETAPA 2 — CRIACAO: legenda, CTA, hashtags, textos da arte, revisao ortografica/factual e arte final.
// Ao terminar, a peca vai para PENDING_APPROVAL e o aprovador e notificado (ETAPA 3).
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Prisma, SocialPost } from "@prisma/client";
import { prisma } from "../../config/prisma";
import { logger } from "../../config/logger";
import { saveBufferToUploads, UPLOADS_DIR } from "../mediaStorage";
import { getAuxOpenAIKey } from "../knowledgeBase";
import { brandSystemPrompt, getSocialSettings, recentRejections, SEGMENT_LABELS, servicesCatalog } from "./context";
import { buildFinalCaption, FORMAT_SPECS, normalizeHashtags, PILLARS, HUMAN_INPUT_PILLARS, Pillar } from "./editorial";
import { generateStructured, resolveAgentModel } from "./llm";
import { BrandStyle, generateBaseImage, normalizeImageStyle, renderSlide } from "./artRenderer";
import { notifyApprovalRequest } from "./notifier";

interface Slide {
  headline: string;
  body?: string;
}

interface CreatedContent {
  title: string;
  caption: string;
  cta: string;
  hashtags: string[];
  slides: Slide[];
  visualBrief: string;
  videoScript?: string;
  rationale: string;
  regenerateImage?: boolean;
}

interface ReviewResult {
  caption: string;
  cta: string;
  slides: Slide[];
  notes: Array<{ severity: "bloqueante" | "atencao" | "ok"; message: string }>;
}

const SLIDE_SCHEMA = {
  type: "array",
  items: {
    type: "object",
    properties: { headline: { type: "string" }, body: { type: "string" } },
    required: ["headline"],
  },
};

const CONTENT_SCHEMA = {
  type: "object",
  properties: {
    title: { type: "string", description: "Título interno curto" },
    caption: { type: "string", description: "Legenda completa (sem hashtags e sem o CTA final), com quebras de linha, gancho na 1ª linha" },
    cta: { type: "string", description: "Chamada para ação final" },
    hashtags: { type: "array", items: { type: "string" }, description: "5 a 8 hashtags relevantes em português" },
    slides: { ...SLIDE_SCHEMA, description: "Texto que vai NA ARTE. Feed/Story/Reels: 1 item. Carrossel: 4 a 7 itens. headline até ~70 caracteres; body opcional até ~160" },
    visualBrief: { type: "string", description: "Descrição detalhada da imagem de fundo do primeiro slide (cena, pessoas/animais, luz, paleta próxima de verde-petróleo e dourado). Sem texto na imagem." },
    videoScript: { type: "string", description: "Somente Reels: roteiro cena a cena com duração, falas/legendas na tela e sugestão de áudio em alta (sem inventar nomes de músicas)" },
    rationale: { type: "string", description: "Justificativa estratégica: objetivo, público, por que este formato e horário" },
    regenerateImage: { type: "boolean", description: "Em ajustes: true se a imagem precisa ser refeita" },
  },
  required: ["title", "caption", "cta", "hashtags", "slides", "visualBrief", "rationale"],
};

const REVIEW_SCHEMA = {
  type: "object",
  properties: {
    caption: { type: "string" },
    cta: { type: "string" },
    slides: SLIDE_SCHEMA,
    notes: {
      type: "array",
      items: {
        type: "object",
        properties: { severity: { type: "string", enum: ["bloqueante", "atencao", "ok"] }, message: { type: "string" } },
        required: ["severity", "message"],
      },
    },
  },
  required: ["caption", "cta", "slides", "notes"],
};

function brandStyle(s: Awaited<ReturnType<typeof getSocialSettings>>): BrandStyle {
  return { primaryColor: s.primaryColor, secondaryColor: s.secondaryColor, backgroundColor: s.backgroundColor, fontFamily: s.fontFamily, logoUrl: s.logoUrl };
}

export function contentHash(caption: string, slides: Slide[]): string {
  const norm = (t: string) => t.toLowerCase().replace(/\s+/g, " ").trim();
  return crypto.createHash("sha256").update(norm(caption) + "|" + slides.map((s) => norm(s.headline)).join("|")).digest("hex");
}

export async function snapshotOf(post: SocialPost) {
  return { caption: post.caption, cta: post.cta, hashtags: post.hashtags, overlayTexts: post.overlayTexts, scheduledAt: post.scheduledAt, format: post.format, networks: post.networks } as Prisma.InputJsonValue;
}

async function previousBase(postId: string, version: number): Promise<Buffer | null> {
  const base = await prisma.socialPostMedia.findFirst({ where: { postId, version, kind: "BASE" } });
  if (!base) return null;
  const file = path.join(UPLOADS_DIR, path.basename(base.url));
  return fs.existsSync(file) ? fs.readFileSync(file) : null;
}

/** Renderiza e grava as midias de uma versao a partir dos textos (reaproveita a base se existir). */
export async function renderMedia(post: Pick<SocialPost, "id" | "format">, version: number, slides: Slide[], base: Buffer | null) {
  const settings = await getSocialSettings();
  const style = brandStyle(settings);
  const spec = FORMAT_SPECS[post.format];
  if (base) {
    const saved = saveBufferToUploads(base, "image/png", "base.png");
    await prisma.socialPostMedia.create({ data: { postId: post.id, version, position: -1, kind: "BASE", url: saved.relativeUrl, mimeType: "image/png", source: "AI" } });
  }
  const list = post.format === "CAROUSEL" ? slides.slice(0, 10) : slides.slice(0, 1);
  for (let i = 0; i < list.length; i++) {
    const buf = await renderSlide(
      { format: post.format, headline: list[i].headline, body: list[i].body, base: i === 0 ? base : null, index: i, total: list.length },
      style
    );
    const saved = saveBufferToUploads(buf, "image/jpeg", `slide-${i + 1}.jpg`);
    await prisma.socialPostMedia.create({
      data: { postId: post.id, version, position: i, kind: "IMAGE", url: saved.relativeUrl, mimeType: "image/jpeg", width: spec.width, height: spec.height, source: "AI" },
    });
  }
}

export async function generatePostContent(postId: string, feedback?: string | null, forceNewImage = false): Promise<void> {
  // Reserva atomica: so um worker gera por vez e so a partir de estados permitidos
  const claimed = await prisma.socialPost.updateMany({
    where: { id: postId, status: { in: ["PLANNED", "CHANGES_REQUESTED", "FAILED"] } },
    data: { status: "GENERATING", lastError: null },
  });
  if (claimed.count === 0) return;

  const post = await prisma.socialPost.findUniqueOrThrow({ where: { id: postId } });
  const settings = await getSocialSettings();
  const newVersion = post.version + 1;

  try {
    const model = await resolveAgentModel(settings.aiSettingsId);
    const system = brandSystemPrompt(settings);
    const refs = (post.researchRefs as Array<{ title: string; url: string | null; source: string }>) ?? [];
    const needsHuman = HUMAN_INPUT_PILLARS.includes(post.pillar as Pillar);

    const previous = feedback
      ? `\n\nVERSÃO ANTERIOR (v${post.version}):\nLegenda: ${post.caption}\nCTA: ${post.cta}\nTextos da arte: ${JSON.stringify(post.overlayTexts)}\n\nALTERAÇÕES PEDIDAS PELO APROVADOR (siga à risca):\n${feedback}\nInforme regenerateImage=true somente se o pedido exigir outra imagem.`
      : "";

    const content = await generateStructured<CreatedContent>(model, {
      system,
      toolName: "entregar_publicacao",
      toolDescription: "Entrega a publicação pronta para revisão",
      schema: CONTENT_SCHEMA,
      maxTokens: 8000,
      prompt: `Crie a publicação abaixo para o Instagram${post.networks.includes("FACEBOOK") ? " e Facebook" : ""} da Luma Benefícios.

Segmento: ${SEGMENT_LABELS[post.segment]}
Pilar: ${PILLARS[post.pillar as Pillar] ?? post.pillar}
Formato: ${FORMAT_SPECS[post.format].label}
Assunto: ${post.topic}
Abordagem: ${post.angle ?? "-"}
Justificativa do planejamento: ${post.rationale ?? "-"}
${refs.length ? `Referências de pesquisa (inspiração; cite dados somente se estiverem aqui):\n${refs.map((r) => `- ${r.title}${r.url ? ` (${r.url})` : ""}`).join("\n")}` : ""}
${needsHuman ? "ATENÇÃO: este pilar exige depoimento REAL autorizado. Use o marcador [INSERIR DEPOIMENTO AUTORIZADO] no lugar do depoimento." : ""}

Boas práticas: gancho forte na primeira linha; parágrafos curtos; emojis com moderação (nada de emoji em tema de luto); pergunta ou convite que gere comentários/salvamentos quando fizer sentido; CTA leve (ex.: chamar no WhatsApp / link na bio) — oferta explícita só no pilar "oferta".

CATÁLOGO REAL DE SERVIÇOS:
${await servicesCatalog()}

FEEDBACK HUMANO RECENTE:
${await recentRejections()}${previous}`,
    });

    if (!Array.isArray(content.slides) || content.slides.length === 0) throw new Error("A IA não retornou os textos da arte");

    // Revisao independente: ortografia, gramatica, fatos, conformidade
    const review = await generateStructured<ReviewResult>(model, {
      system: "Você é revisor(a) sênior de português do Brasil e de compliance de marketing de uma empresa de assistência funeral e pet. Seja rigoroso(a).",
      toolName: "entregar_revisao",
      toolDescription: "Entrega os textos revisados e os apontamentos",
      schema: REVIEW_SCHEMA,
      maxTokens: 6000,
      prompt: `Revise os textos abaixo. Corrija ortografia, acentuação, concordância, pontuação e clareza SEM mudar o sentido nem o tom. Devolva os textos corrigidos.
Em "notes", aponte:
- bloqueante: afirmação factual não sustentada, número/estatística sem fonte, preço ou cobertura fora do catálogo, promessa absoluta, depoimento inventado, marcador [INSERIR ...] pendente, conteúdo desrespeitoso com o luto, cópia evidente de terceiros;
- atencao: riscos menores de tom ou clareza;
- ok: se estiver tudo certo, uma nota "ok" resumindo.

CATÁLOGO REAL:
${await servicesCatalog()}

FONTES DISPONÍVEIS: ${refs.map((r) => r.url ?? r.source).join(", ") || "nenhuma"}

LEGENDA:
${content.caption}

CTA: ${content.cta}

TEXTOS DA ARTE:
${JSON.stringify(content.slides, null, 2)}`,
    });

    const slides = review.slides?.length === content.slides.length ? review.slides : content.slides;
    const caption = review.caption?.trim() || content.caption;
    const cta = review.cta?.trim() || content.cta;
    const hashtags = normalizeHashtags(content.hashtags ?? []);

    // Imagem de fundo: reaproveita a anterior em ajustes so de texto
    let base: Buffer | null = null;
    const notes = [...(review.notes ?? [])];
    if (feedback && !content.regenerateImage && !forceNewImage) base = await previousBase(post.id, post.version);
    if (!base) {
      const openaiKey = await getAuxOpenAIKey();
      if (openaiKey) {
        try {
          base = await generateBaseImage(openaiKey, settings.imageModel, content.visualBrief, post.format, normalizeImageStyle(post.imageStyle ?? settings.imageStyle));
        } catch (err) {
          logger.warn({ err: (err as Error).message }, "LUMA SOCIAL AI: falha ao gerar imagem — usando arte tipográfica");
          notes.push({ severity: "atencao", message: `Imagem por IA indisponível (${(err as Error).message.slice(0, 160)}); foi usada arte tipográfica da marca.` });
        }
      } else {
        notes.push({ severity: "atencao", message: "Sem chave OpenAI para gerar imagens (Configurações → IA → chave auxiliar). Foi usada arte tipográfica da marca." });
      }
    }

    await renderMedia(post, newVersion, slides, base);
    if (post.format === "REELS") {
      notes.push({ severity: "bloqueante", message: "Reels: grave o vídeo seguindo o roteiro e anexe-o antes de aprovar (a capa já foi criada)." });
    }

    const hash = contentHash(caption, slides);
    const duplicate = await prisma.socialPost.findFirst({ where: { id: { not: post.id }, contentHash: hash, status: { in: ["PUBLISHED", "APPROVED", "PENDING_APPROVAL"] } } });
    if (duplicate) notes.push({ severity: "bloqueante", message: "Conteúdo idêntico a outra publicação já existente." });

    const updated = await prisma.socialPost.update({
      where: { id: post.id },
      data: {
        version: newVersion,
        status: "PENDING_APPROVAL",
        title: content.title,
        caption,
        cta,
        hashtags,
        overlayTexts: slides as unknown as Prisma.InputJsonValue,
        visualBrief: content.visualBrief,
        videoScript: content.videoScript ?? null,
        rationale: content.rationale || post.rationale,
        reviewNotes: notes as unknown as Prisma.InputJsonValue,
        pendingFeedback: null,
        contentHash: hash,
        approvedById: null,
        approvedAt: null,
        approvedVersion: null,
        notifiedAt: null,
      },
    });
    await prisma.socialPostRevision.create({
      data: { postId: post.id, version: newVersion, action: "GENERATED", note: feedback ? `Refeito a partir do ajuste: ${feedback}` : null, snapshot: await snapshotOf(updated) },
    });

    await notifyApprovalRequest(post.id).catch((err) => logger.error({ err }, "LUMA SOCIAL AI: falha ao notificar aprovador"));
  } catch (err) {
    const message = (err as Error).message;
    logger.error({ postId, message }, "LUMA SOCIAL AI: falha ao criar publicação");
    await prisma.socialPost.update({ where: { id: postId }, data: { status: "FAILED", lastError: message, pendingFeedback: feedback ?? null } });
    await prisma.socialPostRevision.create({ data: { postId, version: post.version, action: "FAILED", note: message } });
  }
}

export { buildFinalCaption };
