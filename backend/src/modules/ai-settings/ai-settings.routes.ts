import axios from "axios";
import { Router } from "express";
import { z } from "zod";
import { prisma } from "../../config/prisma";
import { authenticate, requireRole } from "../../middlewares/auth";
import { AppError } from "../../middlewares/errorHandler";
import { logger } from "../../config/logger";
import { encryptSecret, maskSecret } from "../../services/crypto";
import { logAudit } from "../../services/auditLog";
import { requestAIReply, resolveActiveAISettings } from "../../services/aiProvider";
import { resolvePlanChange } from "../../services/leadPlanInterest";
import { buildAIContext } from "../../services/automationEngine";
import { reconcileAttachments } from "../../services/fileMatching";
import { createApprovedReplyDocument } from "../../services/knowledgeBase";

export const aiSettingsRouter = Router();
aiSettingsRouter.use(authenticate);

const aiSettingsSchema = z.object({
  name: z.string().min(1),
  provider: z.enum(["OPENAI", "ANTHROPIC", "CUSTOM"]),
  apiKey: z.string().min(1),
  model: z.string().min(1),
  baseUrl: z.string().url().optional().nullable(),
  systemPrompt: z.string().min(1),
  temperature: z.number().min(0).max(2).optional(),
  maxTokens: z.number().int().positive().optional(),
  allowedAutomationIds: z.array(z.string()).optional(),
  whatsAppInstanceId: z.string().nullable().optional(),
  active: z.boolean().optional(),
});

function serialize(settings: any) {
  const { apiKeyEncrypted, ...rest } = settings;
  return { ...rest, apiKeyMasked: maskSecret(apiKeyEncrypted ? "********" : "") };
}

// No maximo uma AISettings ativa por instancia (incluindo null = IA padrao) — mesmo espirito
// de assertSinglePurposeActive em settings.routes.ts, mas por numero de WhatsApp em vez de proposito.
async function assertSingleInstanceAI(whatsAppInstanceId: string | null | undefined, active: boolean | undefined, excludeId?: string) {
  if (!active) return;
  const conflicting = await prisma.aISettings.findFirst({
    where: { whatsAppInstanceId: whatsAppInstanceId ?? null, active: true, ...(excludeId ? { id: { not: excludeId } } : {}) },
  });
  if (conflicting) {
    const where = whatsAppInstanceId ? "esse numero" : "a IA padrao (sem numero especifico)";
    throw new AppError(`Ja existe uma IA ativa para ${where} ("${conflicting.name}"). Desative-a antes de ativar outra.`, 409);
  }
}

aiSettingsRouter.get("/", requireRole("ADMIN"), async (_req, res) => {
  const list = await prisma.aISettings.findMany({
    orderBy: { updatedAt: "desc" },
    include: { whatsAppInstance: { select: { id: true, label: true } } },
  });
  res.json(list.map(serialize));
});

aiSettingsRouter.post("/", requireRole("ADMIN"), async (req, res) => {
  const data = aiSettingsSchema.parse(req.body);
  const { apiKey, ...rest } = data;
  await assertSingleInstanceAI(data.whatsAppInstanceId, data.active ?? true);

  const created = await prisma.aISettings.create({
    data: { ...rest, apiKeyEncrypted: encryptSecret(apiKey), active: data.active ?? true },
  });

  await logAudit(req.user!.sub, "create", "AISettings", created.id, { name: created.name, provider: created.provider });
  res.status(201).json(serialize(created));
});

// IMPORTANTE: rotas com segmento literal (/models, /active, /aux-key) precisam ser
// registradas ANTES de "/:id" — senão o Express trata o literal como um :id e cai
// nas rotas genéricas por engano (ex: PUT /aux-key vira PUT /:id com id="aux-key").
const OPENAI_EXCLUDED_PATTERNS = /embedding|whisper|tts|dall-e|moderation|davinci|babbage|ada|curie/i;

const modelsSchema = z.object({
  provider: z.enum(["OPENAI", "ANTHROPIC", "CUSTOM"]),
  apiKey: z.string().min(1),
});

aiSettingsRouter.post("/models", requireRole("ADMIN"), async (req, res) => {
  const { provider, apiKey } = modelsSchema.parse(req.body);

  if (provider === "CUSTOM") {
    throw new AppError("Listagem de modelos não disponível para provedor customizado", 400);
  }

  try {
    if (provider === "OPENAI") {
      const response = await axios.get("https://api.openai.com/v1/models", {
        headers: { Authorization: `Bearer ${apiKey}` },
        timeout: 15000,
      });
      const models = (response.data?.data ?? [])
        .map((m: { id: string }) => m.id)
        .filter((id: string) => (id.startsWith("gpt-") || /^o[0-9]/.test(id)) && !OPENAI_EXCLUDED_PATTERNS.test(id))
        .sort();
      return res.json({ models });
    }

    const response = await axios.get("https://api.anthropic.com/v1/models", {
      headers: { "x-api-key": apiKey, "anthropic-version": "2023-06-01" },
      timeout: 15000,
    });
    const models = (response.data?.data ?? []).map((m: { id: string }) => m.id).sort();
    res.json({ models });
  } catch (err) {
    const detail = axios.isAxiosError(err) ? err.response?.data : String(err);
    logger.warn({ detail, provider }, "Falha ao listar modelos do provedor de IA");
    throw new AppError("Não foi possível consultar os modelos — verifique a chave de API", 502);
  }
});

aiSettingsRouter.get("/active", async (_req, res) => {
  const active = await prisma.aISettings.findFirst({ where: { active: true, whatsAppInstanceId: null }, orderBy: { updatedAt: "desc" } });
  if (!active) throw new AppError("Nenhuma IA padrao ativa", 404);
  res.json(serialize(active));
});

// IA que atende uma instancia, pela mesma regra do atendimento (IA da instancia; sem ela, a IA padrao).
// Usada pelo Testar IA para testar exatamente a IA daquele numero.
aiSettingsRouter.get("/for-instance", requireRole("ADMIN"), async (req, res) => {
  const instanceId = typeof req.query.instanceId === "string" && req.query.instanceId ? req.query.instanceId : null;
  const settings = await resolveActiveAISettings(instanceId);
  if (!settings) throw new AppError("Nenhuma IA ativa atende esse número", 404);
  const full = await prisma.aISettings.findUnique({
    where: { id: settings.id },
    include: { whatsAppInstance: { select: { id: true, label: true } } },
  });
  res.json(serialize(full));
});

// Chave da OpenAI usada só para Embeddings (base de conhecimento) e Whisper (transcrição de áudio),
// independente do provider de chat ativo acima.
aiSettingsRouter.get("/aux-key", requireRole("ADMIN"), async (_req, res) => {
  const aux = await prisma.aIAuxKeys.findFirst();
  res.json({ configured: Boolean(aux?.openaiApiKeyEncrypted), maskedKey: aux?.openaiApiKeyEncrypted ? maskSecret("********") : null });
});

const auxKeySchema = z.object({ apiKey: z.string().min(1) });

aiSettingsRouter.put("/aux-key", requireRole("ADMIN"), async (req, res) => {
  const { apiKey } = auxKeySchema.parse(req.body);
  const existing = await prisma.aIAuxKeys.findFirst();
  const encrypted = encryptSecret(apiKey);

  if (existing) {
    await prisma.aIAuxKeys.update({ where: { id: existing.id }, data: { openaiApiKeyEncrypted: encrypted } });
  } else {
    await prisma.aIAuxKeys.create({ data: { openaiApiKeyEncrypted: encrypted } });
  }

  await logAudit(req.user!.sub, "update", "AIAuxKeys", "singleton");
  res.json({ configured: true });
});

aiSettingsRouter.delete("/aux-key", requireRole("ADMIN"), async (req, res) => {
  const existing = await prisma.aIAuxKeys.findFirst();
  if (existing) await prisma.aIAuxKeys.update({ where: { id: existing.id }, data: { openaiApiKeyEncrypted: null } });
  await logAudit(req.user!.sub, "delete", "AIAuxKeys", "singleton");
  res.json({ configured: false });
});

aiSettingsRouter.put("/:id", requireRole("ADMIN"), async (req, res) => {
  const data = aiSettingsSchema.partial().parse(req.body);
  const { apiKey, ...rest } = data;
  const existing = await prisma.aISettings.findUnique({ where: { id: req.params.id } });
  if (!existing) throw new AppError("Configuracao de IA nao encontrada", 404);

  await assertSingleInstanceAI(
    data.whatsAppInstanceId !== undefined ? data.whatsAppInstanceId : existing.whatsAppInstanceId,
    data.active ?? existing.active,
    existing.id
  );

  const updated = await prisma.aISettings.update({
    where: { id: req.params.id },
    data: { ...rest, ...(apiKey ? { apiKeyEncrypted: encryptSecret(apiKey) } : {}) },
  });

  await logAudit(req.user!.sub, "update", "AISettings", updated.id, { fields: Object.keys(rest) });
  res.json(serialize(updated));
});

// Ambiente de teste: gera a resposta como no atendimento (mesmo prompt, base de conhecimento e
// arquivos), mas nao envia nada pelo WhatsApp nem grava mensagens. Opcionalmente testa um prompt
// alterado sem salvar.
const testSchema = z.object({
  messages: z
    .array(z.object({ role: z.enum(["user", "assistant"]), content: z.string().trim().min(1).max(4000) }))
    .min(1)
    .max(40),
  systemPromptOverride: z.string().trim().min(1).max(20000).optional(),
  // Plano que o teste ja marcou numa resposta anterior (simula o plano salvo no lead).
  currentPlanId: z.string().max(100).nullable().optional(),
});

aiSettingsRouter.post("/:id/test", requireRole("ADMIN"), async (req, res) => {
  const { messages, systemPromptOverride, currentPlanId } = testSchema.parse(req.body);
  const settings = await prisma.aISettings.findUnique({ where: { id: req.params.id } });
  if (!settings) throw new AppError("IA não encontrada", 404);
  if (messages[messages.length - 1].role !== "user") throw new AppError("A última mensagem do teste precisa ser do cliente", 400);

  const lastUser = [...messages].reverse().find((m) => m.role === "user")!.content;
  const { knowledgeContext, sendableFiles } = await buildAIContext(settings.id, lastUser);
  const plans = await prisma.service.findMany({
    where: { active: true },
    select: { id: true, name: true, category: true, price: true },
    orderBy: { name: "asc" },
  });
  const planContext = { plans, currentPlanId: currentPlanId ?? null };
  const started = Date.now();
  let reply;
  try {
    reply = await requestAIReply({ ...settings, systemPrompt: systemPromptOverride ?? settings.systemPrompt }, messages, knowledgeContext, sendableFiles, planContext);
  } catch (err) {
    const detail = axios.isAxiosError(err) ? JSON.stringify(err.response?.data ?? err.message) : String(err);
    throw new AppError(`O provedor de IA retornou erro: ${detail.slice(0, 500)}`, 422);
  }
  if (!reply?.text) throw new AppError("A IA não retornou resposta", 422);
  reply.attachDocumentIds = reconcileAttachments(reply.attachDocumentIds, lastUser, sendableFiles);

  const attachments = reply.attachDocumentIds
    .map((id) => sendableFiles.find((f) => f.id === id))
    .filter((f): f is (typeof sendableFiles)[number] => !!f)
    .map((f) => ({ id: f.id, fileName: f.fileName }));
  // Mesmo criterio do atendimento: so conta como marcacao se for um plano ativo diferente do atual.
  const markedPlanId = resolvePlanChange(reply.chosenPlanId, plans, planContext.currentPlanId);
  const markedPlan = markedPlanId ? plans.find((p) => p.id === markedPlanId) : undefined;
  res.json({
    text: reply.text,
    attachments,
    markedPlan: markedPlan ? { id: markedPlan.id, name: markedPlan.name } : null,
    knowledgeUsed: knowledgeContext.map((k) => k.fileName),
    sendableFilesAvailable: sendableFiles.length,
    model: settings.model,
    elapsedMs: Date.now() - started,
  });
});

// Resposta corrigida no Testar IA vira exemplo na base de conhecimento desta IA.
const approvedReplySchema = z.object({
  question: z.string().trim().min(1).max(4000),
  answer: z.string().trim().min(1).max(4000),
  context: z
    .array(z.object({ role: z.enum(["user", "assistant"]), content: z.string().trim().min(1).max(4000) }))
    .max(6)
    .default([]),
  attachments: z.array(z.string().max(200)).max(3).default([]),
});

aiSettingsRouter.post("/:id/approved-replies", requireRole("ADMIN"), async (req, res) => {
  const data = approvedReplySchema.parse(req.body);
  const settings = await prisma.aISettings.findUnique({ where: { id: req.params.id }, select: { id: true } });
  if (!settings) throw new AppError("IA não encontrada", 404);
  let doc;
  try {
    doc = await createApprovedReplyDocument({ ...data, aiSettingsId: settings.id });
  } catch (err) {
    const detail = axios.isAxiosError(err) ? JSON.stringify(err.response?.data ?? err.message) : err instanceof Error ? err.message : String(err);
    throw new AppError(`Não foi possível salvar na base de conhecimento: ${detail.slice(0, 300)}`, 422);
  }
  await logAudit(req.user!.sub, "create", "KnowledgeDocument", doc.id, { fileName: doc.fileName, source: "testar-ia" });
  res.status(201).json(doc);
});

aiSettingsRouter.delete("/:id", requireRole("ADMIN"), async (req, res) => {
  await prisma.aISettings.delete({ where: { id: req.params.id } });
  await logAudit(req.user!.sub, "delete", "AISettings", req.params.id);
  res.status(204).send();
});
