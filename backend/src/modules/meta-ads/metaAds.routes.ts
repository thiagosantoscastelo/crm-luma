import { Router } from "express";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { prisma } from "../../config/prisma";
import { authenticate, requireRole } from "../../middlewares/auth";
import { AppError } from "../../middlewares/errorHandler";
import { logAudit } from "../../services/auditLog";
import { encryptSecret } from "../../services/crypto";
import { addDeliveryJob, getMetaIntegration, requeueEvents, testMetaConnection } from "../../services/metaAds";
import { META_EVENT_KINDS, META_EVENT_NAMES } from "../../services/metaPayload";
import { metaAdsQueue } from "../../workers/queues";

// Integracao Meta Ads: somente administradores. O token nunca e devolvido ao frontend.
export const metaAdsRouter = Router();
metaAdsRouter.use(authenticate, requireRole("ADMIN"));

const KIND_ENUM = z.enum(META_EVENT_KINDS as [string, ...string[]]);

function serializeIntegration(integration: Awaited<ReturnType<typeof getMetaIntegration>>) {
  const { accessTokenEncrypted, ...rest } = integration;
  return { ...rest, hasAccessToken: Boolean(accessTokenEncrypted), eventNames: META_EVENT_NAMES };
}

metaAdsRouter.get("/settings", async (_req, res) => {
  res.json(serializeIntegration(await getMetaIntegration()));
});

const settingsSchema = z.object({
  enabled: z.boolean().optional(),
  pixelId: z.string().trim().regex(/^\d*$/, "O ID do Pixel/Dataset deve conter apenas numeros").optional(),
  accessToken: z.string().trim().optional(),
  testEventCode: z.string().trim().optional(),
  testMode: z.boolean().optional(),
  adAccountId: z.string().trim().regex(/^(act_)?\d*$/, "ID da conta de anuncios invalido").optional(),
  qualifiedStageId: z.string().nullable().optional(),
  contractedStageId: z.string().nullable().optional(),
  enabledEvents: z.array(KIND_ENUM).optional(),
  audiencesEnabled: z.boolean().optional(),
  legalBasisNote: z.string().optional(),
});

metaAdsRouter.put("/settings", async (req, res) => {
  const data = settingsSchema.parse(req.body);
  const current = await getMetaIntegration();
  const updated = await prisma.metaIntegration.update({
    where: { id: current.id },
    data: {
      ...(data.enabled !== undefined ? { enabled: data.enabled } : {}),
      ...(data.pixelId !== undefined ? { pixelId: data.pixelId || null } : {}),
      // Campo vazio mantem o token atual; so troca quando um novo e informado
      ...(data.accessToken ? { accessTokenEncrypted: encryptSecret(data.accessToken) } : {}),
      ...(data.testEventCode !== undefined ? { testEventCode: data.testEventCode || null } : {}),
      ...(data.testMode !== undefined ? { testMode: data.testMode } : {}),
      ...(data.adAccountId !== undefined ? { adAccountId: data.adAccountId || null } : {}),
      ...(data.qualifiedStageId !== undefined ? { qualifiedStageId: data.qualifiedStageId || null } : {}),
      ...(data.contractedStageId !== undefined ? { contractedStageId: data.contractedStageId || null } : {}),
      ...(data.enabledEvents !== undefined ? { enabledEvents: data.enabledEvents } : {}),
      ...(data.audiencesEnabled !== undefined ? { audiencesEnabled: data.audiencesEnabled } : {}),
      ...(data.legalBasisNote !== undefined ? { legalBasisNote: data.legalBasisNote || null } : {}),
    },
  });
  await logAudit(req.user!.sub, "update", "MetaIntegration", updated.id, {
    enabled: updated.enabled,
    testMode: updated.testMode,
    tokenChanged: Boolean(data.accessToken),
    enabledEvents: updated.enabledEvents,
  });
  res.json(serializeIntegration(updated));
});

metaAdsRouter.delete("/settings/token", async (req, res) => {
  const current = await getMetaIntegration();
  await prisma.metaIntegration.update({ where: { id: current.id }, data: { accessTokenEncrypted: null, enabled: false } });
  await logAudit(req.user!.sub, "remove_token", "MetaIntegration", current.id);
  res.status(204).send();
});

metaAdsRouter.post("/test", async (req, res) => {
  const result = await testMetaConnection();
  await logAudit(req.user!.sub, "test", "MetaIntegration", null, { ok: result.ok });
  res.json(result);
});

// ------------------------------------------------------------
// Historico, indicadores e reprocessamento
// ------------------------------------------------------------

const filtersSchema = z.object({
  from: z.string().optional(),
  to: z.string().optional(),
  serviceId: z.string().optional(),
  category: z.string().optional(),
  status: z.enum(["PENDING", "SENT", "FAILED", "SKIPPED"]).optional(),
  kind: KIND_ENUM.optional(),
  page: z.coerce.number().int().min(1).optional(),
  pageSize: z.coerce.number().int().min(1).max(200).optional(),
});

function buildWhere(filters: z.infer<typeof filtersSchema>, withStatus = true): Prisma.MetaConversionEventWhereInput {
  const occurredAt: Prisma.DateTimeFilter = {};
  if (filters.from) occurredAt.gte = new Date(`${filters.from}T00:00:00`);
  if (filters.to) occurredAt.lte = new Date(`${filters.to}T23:59:59`);
  return {
    ...(filters.from || filters.to ? { occurredAt } : {}),
    ...(filters.serviceId ? { serviceId: filters.serviceId } : {}),
    ...(filters.category ? { service: { category: filters.category } } : {}),
    ...(filters.kind ? { kind: filters.kind as any } : {}),
    ...(withStatus && filters.status ? { status: filters.status } : {}),
  };
}

metaAdsRouter.get("/stats", async (req, res) => {
  const filters = filtersSchema.parse(req.query);
  const where = buildWhere(filters, false);
  const grouped = await prisma.metaConversionEvent.groupBy({ by: ["status"], where, _count: { _all: true } });
  const count = (status: string) => grouped.find((g) => g.status === status)?._count._all ?? 0;
  const sent = count("SENT");
  const failed = count("FAILED");
  const pending = count("PENDING");
  const skipped = count("SKIPPED");
  const contracted = await prisma.metaConversionEvent.count({ where: { ...where, kind: "PLAN_CONTRACTED", status: "SENT" } });
  const lastSent = await prisma.metaConversionEvent.findFirst({ where: { status: "SENT" }, orderBy: { sentAt: "desc" }, select: { sentAt: true } });
  const audiences = await prisma.metaAudience.findMany({ select: { lastSyncCount: true } });

  res.json({
    total: sent + failed + pending + skipped,
    sent,
    failed,
    pending,
    skipped,
    contractedSent: contracted,
    successRate: sent + failed > 0 ? Math.round((sent / (sent + failed)) * 1000) / 10 : null,
    lastSentAt: lastSent?.sentAt ?? null,
    syncedClients: audiences.reduce((sum, a) => sum + (a.lastSyncCount ?? 0), 0),
  });
});

metaAdsRouter.get("/events", async (req, res) => {
  const filters = filtersSchema.parse(req.query);
  const page = filters.page ?? 1;
  const pageSize = filters.pageSize ?? 50;
  const where = buildWhere(filters);
  const [items, total] = await Promise.all([
    prisma.metaConversionEvent.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * pageSize,
      take: pageSize,
      include: {
        client: { select: { id: true, name: true } },
        service: { select: { id: true, name: true, category: true } },
      },
    }),
    prisma.metaConversionEvent.count({ where }),
  ]);
  res.json({ items, total, page, pageSize });
});

metaAdsRouter.post("/events/:id/retry", async (req, res) => {
  const event = await prisma.metaConversionEvent.findUnique({ where: { id: req.params.id } });
  if (!event) throw new AppError("Evento nao encontrado", 404);
  if (event.status === "SENT") throw new AppError("Este evento ja foi enviado", 400);
  await prisma.metaConversionEvent.update({ where: { id: event.id }, data: { status: "PENDING", lastError: null } });
  await addDeliveryJob(event.id);
  await logAudit(req.user!.sub, "retry", "MetaConversionEvent", event.id);
  res.json({ queued: 1 });
});

metaAdsRouter.post("/events/retry-failed", async (req, res) => {
  const queued = await requeueEvents({ status: "FAILED" });
  await logAudit(req.user!.sub, "retry_failed", "MetaConversionEvent", null, { queued });
  res.json({ queued });
});

// ------------------------------------------------------------
// Publicos personalizados (compradores por plano)
// ------------------------------------------------------------

metaAdsRouter.get("/audiences", async (_req, res) => {
  const services = await prisma.service.findMany({
    orderBy: { name: "asc" },
    select: {
      id: true,
      name: true,
      category: true,
      active: true,
      metaAudience: true,
      _count: { select: { subscriptions: { where: { status: "ATIVO", client: { metaOptOut: false } } } } },
    },
  });
  res.json(
    services.map((s) => ({
      serviceId: s.id,
      serviceName: s.name,
      category: s.category,
      active: s.active,
      activeClients: s._count.subscriptions,
      audience: s.metaAudience,
    }))
  );
});

metaAdsRouter.post("/audiences/sync", async (req, res) => {
  const { serviceId } = z.object({ serviceId: z.string().optional() }).parse(req.body ?? {});
  const integration = await getMetaIntegration();
  if (!integration.enabled || !integration.audiencesEnabled) throw new AppError("Ative a integracao e os publicos personalizados antes", 400);
  if (!integration.adAccountId || !integration.accessTokenEncrypted) throw new AppError("Informe a conta de anuncios e o token", 400);

  await metaAdsQueue.add("sync-audiences", { serviceId }, { jobId: `meta-audiences-${Date.now()}`, removeOnComplete: 50, removeOnFail: 50 });
  await logAudit(req.user!.sub, "sync_audiences", "MetaAudience", serviceId ?? null);
  res.status(202).json({ queued: true });
});
