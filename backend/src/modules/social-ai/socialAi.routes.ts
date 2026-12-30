import crypto from "node:crypto";
import path from "node:path";
import { Router } from "express";
import multer from "multer";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { prisma } from "../../config/prisma";
import { authenticate, requireRole } from "../../middlewares/auth";
import { AppError } from "../../middlewares/errorHandler";
import { logAudit } from "../../services/auditLog";
import { saveBufferToUploads, UPLOADS_DIR } from "../../services/mediaStorage";
import { socialAiQueue } from "../../workers/queues";
import { getSocialSettings, todayInTz, zonedDateTime } from "../../services/social/context";
import { FORMAT_SPECS, PILLARS, seasonalDatesBetween } from "../../services/social/editorial";
import { checkAccount, connectMetaAccounts } from "../../services/social/accounts";
import { buildMetaLoginUrl, finishMetaPick, handleMetaCallback, metaOAuthRedirectUri, pendingMetaPages, saveMetaApp } from "../../services/social/metaOAuth";
import { panelUrl } from "../../services/social/notifier";
import {
  approvePost,
  attachMedia,
  editPost,
  rejectPost,
  requestChanges,
  resendNotification,
  retryFailedPublication,
  revokeApproval,
} from "../../services/social/workflow";
import { IMAGE_STYLES } from "../../services/social/artRenderer";

// LUMA SOCIAL AI — somente administradores (aprovacao expressa e sempre de um ADMIN autenticado)
export const socialAiRouter = Router();
socialAiRouter.use(authenticate, requireRole("ADMIN"));

const VIDEO_MIMES = ["video/mp4", "video/quicktime"];
const IMAGE_MIMES = ["image/jpeg", "image/png"];

const upload = multer({
  storage: multer.diskStorage({
    destination: UPLOADS_DIR,
    filename: (_req, file, cb) => {
      const ext = file.mimetype === "video/quicktime" ? "mov" : file.mimetype.split("/")[1].replace("jpeg", "jpg");
      cb(null, `${Date.now()}-${crypto.randomBytes(6).toString("hex")}.${ext}`);
    },
  }),
  limits: { fileSize: 300 * 1024 * 1024 }, // limite de video do Instagram para Reels
  fileFilter: (_req, file, cb) => cb(null, [...VIDEO_MIMES, ...IMAGE_MIMES].includes(file.mimetype)),
});
const logoUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });

const postInclude = {
  media: { orderBy: { position: "asc" as const } },
  publications: { include: { account: { select: { id: true, label: true, network: true } } }, orderBy: { createdAt: "asc" as const } },
};

type PostWithRelations = Prisma.SocialPostGetPayload<{ include: typeof postInclude }>;

function serializePost(p: PostWithRelations) {
  const media = p.media.filter((m) => m.version === p.version && m.kind !== "BASE");
  const notes = (p.reviewNotes as Array<{ severity: string; message: string }>) ?? [];
  return {
    ...p,
    media,
    publications: p.publications.filter((x) => x.postVersion === p.version || x.status === "PUBLISHED"),
    blockingNotes: notes.filter((n) => n.severity === "bloqueante").length,
  };
}

const idParam = (raw: string) => z.string().min(1).parse(raw);

// ------------------------------------------------------------
// Visao geral / calendario
// ------------------------------------------------------------

socialAiRouter.get("/meta", (_req, res) => {
  res.json({ pillars: PILLARS, formats: Object.fromEntries(Object.entries(FORMAT_SPECS).map(([k, v]) => [k, v.label])), panelUrl: panelUrl() });
});

socialAiRouter.get("/pending-count", async (_req, res) => {
  res.json({ count: await prisma.socialPost.count({ where: { status: "PENDING_APPROVAL" } }) });
});

socialAiRouter.get("/overview", async (_req, res) => {
  const settings = await getSocialSettings();
  const today = todayInTz(settings.timezone);
  const [todayPosts, pending, upcoming, accounts, failed] = await Promise.all([
    prisma.socialPost.findMany({ where: { plannedDate: today, status: { notIn: ["CANCELED"] } }, include: postInclude }),
    prisma.socialPost.findMany({ where: { status: "PENDING_APPROVAL" }, include: postInclude, orderBy: { plannedDate: "asc" } }),
    prisma.socialPost.findMany({ where: { status: "APPROVED" }, include: postInclude, orderBy: { scheduledAt: "asc" } }),
    prisma.socialAccount.findMany({ select: { id: true, network: true, label: true, active: true, lastCheckOk: true, lastCheckMessage: true, tokenExpiresAt: true } }),
    prisma.socialPost.findMany({ where: { status: { in: ["FAILED", "PARTIALLY_PUBLISHED"] }, updatedAt: { gte: new Date(Date.now() - 14 * 86400000) } }, include: postInclude }),
  ]);
  res.json({
    enabled: settings.enabled,
    lastDailyRunAt: settings.lastDailyRunAt,
    lastDailyRunStatus: settings.lastDailyRunStatus,
    today: todayPosts.map(serializePost),
    pending: pending.map(serializePost),
    approved: upcoming.map(serializePost),
    failed: failed.map(serializePost),
    accounts,
    seasonal: seasonalDatesBetween(today, 30),
  });
});

socialAiRouter.get("/posts", async (req, res) => {
  const q = z.object({ from: z.string().optional(), to: z.string().optional(), status: z.string().optional() }).parse(req.query);
  const where: Prisma.SocialPostWhereInput = {};
  if (q.from || q.to) where.plannedDate = { ...(q.from ? { gte: new Date(`${q.from}T00:00:00Z`) } : {}), ...(q.to ? { lte: new Date(`${q.to}T00:00:00Z`) } : {}) };
  if (q.status) where.status = { in: q.status.split(",") as any };
  const posts = await prisma.socialPost.findMany({ where, include: postInclude, orderBy: { plannedDate: "asc" }, take: 200 });
  res.json(posts.map(serializePost));
});

socialAiRouter.get("/posts/:id", async (req, res) => {
  const post = await prisma.socialPost.findUnique({ where: { id: idParam(req.params.id) }, include: { ...postInclude, revisions: { orderBy: { createdAt: "desc" }, take: 50 } } });
  if (!post) throw new AppError("Publicação não encontrada", 404);
  const userIds = [...new Set(post.revisions.map((r) => r.userId).filter(Boolean))] as string[];
  const users = await prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } });
  res.json({ ...serializePost(post), revisions: post.revisions.map((r) => ({ ...r, userName: users.find((u) => u.id === r.userId)?.name ?? null })) });
});

const manualPostSchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  time: z.string().regex(/^\d{2}:\d{2}$/).default("12:00"),
  segment: z.enum(["FUNERAL", "PET", "INSTITUCIONAL"]),
  pillar: z.enum(Object.keys(PILLARS) as [string, ...string[]]),
  format: z.enum(["FEED_4_5", "FEED_1_1", "CAROUSEL", "REELS", "STORY"]),
  networks: z.array(z.enum(["INSTAGRAM", "FACEBOOK"])).min(1),
  topic: z.string().min(5),
  angle: z.string().optional(),
  generateNow: z.boolean().default(true),
});

socialAiRouter.post("/posts", async (req, res) => {
  const data = manualPostSchema.parse(req.body);
  const settings = await getSocialSettings();
  const post = await prisma.socialPost.create({
    data: {
      plannedDate: new Date(`${data.date}T00:00:00Z`),
      scheduledAt: zonedDateTime(data.date, data.time, settings.timezone),
      segment: data.segment,
      pillar: data.pillar,
      format: data.format,
      networks: data.networks,
      topic: data.topic,
      angle: data.angle,
      rationale: "Pauta criada manualmente pela equipe",
    },
  });
  await prisma.socialPostRevision.create({ data: { postId: post.id, version: 0, action: "EDITED", userId: req.user!.sub, note: "Pauta criada manualmente" } });
  if (data.generateNow) await socialAiQueue.add("generate", { postId: post.id }, { jobId: `generate-${post.id}-v0`, removeOnComplete: true });
  res.status(201).json(post);
});

// ------------------------------------------------------------
// Decisoes (ETAPA 3/4)
// ------------------------------------------------------------

socialAiRouter.post("/posts/:id/approve", async (req, res) => {
  const body = z
    .object({
      version: z.number().int(),
      confirm: z.literal(true, { errorMap: () => ({ message: "Confirmação expressa obrigatória" }) }),
      publishNow: z.boolean().optional(),
      scheduledAt: z.string().datetime().nullable().optional(),
    })
    .parse(req.body);
  const post = await approvePost(idParam(req.params.id), req.user!.sub, { ...body, scheduledAt: body.scheduledAt ? new Date(body.scheduledAt) : null });
  await logAudit(req.user!.sub, "approve", "SocialPost", req.params.id, { version: body.version, publishNow: body.publishNow ?? false });
  res.json(post);
});

socialAiRouter.post("/posts/:id/request-changes", async (req, res) => {
  const body = z.object({ version: z.number().int(), feedback: z.string().trim().min(5, "Descreva o ajuste desejado"), imageStyle: z.enum(IMAGE_STYLES).nullable().optional() }).parse(req.body);
  await requestChanges(idParam(req.params.id), req.user!.sub, body);
  await logAudit(req.user!.sub, "request_changes", "SocialPost", req.params.id, { version: body.version });
  res.json({ ok: true });
});

socialAiRouter.post("/posts/:id/reject", async (req, res) => {
  const body = z.object({ version: z.number().int(), reason: z.string().optional() }).parse(req.body);
  await rejectPost(idParam(req.params.id), req.user!.sub, body);
  await logAudit(req.user!.sub, "reject", "SocialPost", req.params.id, { version: body.version });
  res.json({ ok: true });
});

socialAiRouter.post("/posts/:id/revoke", async (req, res) => {
  await revokeApproval(idParam(req.params.id), req.user!.sub);
  await logAudit(req.user!.sub, "revoke_approval", "SocialPost", req.params.id);
  res.json({ ok: true });
});

socialAiRouter.patch("/posts/:id", async (req, res) => {
  const body = z
    .object({
      caption: z.string().max(2200).optional(),
      cta: z.string().optional(),
      hashtags: z.array(z.string()).optional(),
      overlayTexts: z.array(z.object({ headline: z.string().min(1), body: z.string().optional() })).min(1).max(10).optional(),
      scheduledAt: z.string().datetime().nullable().optional(),
      networks: z.array(z.enum(["INSTAGRAM", "FACEBOOK"])).min(1).optional(),
      topic: z.string().min(5).optional(),
    })
    .parse(req.body);
  const post = await editPost(idParam(req.params.id), req.user!.sub, {
    ...body,
    scheduledAt: body.scheduledAt === undefined ? undefined : body.scheduledAt ? new Date(body.scheduledAt) : null,
  });
  await logAudit(req.user!.sub, "edit", "SocialPost", req.params.id);
  res.json(post);
});

socialAiRouter.post("/posts/:id/media", upload.single("file"), async (req, res) => {
  if (!req.file) throw new AppError("Envie um vídeo MP4/MOV ou imagem JPG/PNG", 422);
  let relativeUrl = `/uploads/${req.file.filename}`;
  let mimeType = req.file.mimetype;
  // O Instagram so aceita JPEG para imagens: converte PNG
  if (mimeType === "image/png") {
    const sharp = (await import("sharp")).default;
    const jpg = await sharp(path.join(UPLOADS_DIR, req.file.filename)).flatten({ background: "#ffffff" }).jpeg({ quality: 92 }).toBuffer();
    relativeUrl = saveBufferToUploads(jpg, "image/jpeg").relativeUrl;
    mimeType = "image/jpeg";
  }
  await attachMedia(idParam(req.params.id), req.user!.sub, { relativeUrl, mimeType, replaceImages: req.body.replaceImages === "true" });
  res.json({ ok: true });
});

socialAiRouter.post("/posts/:id/regenerate", async (req, res) => {
  const id = idParam(req.params.id);
  const post = await prisma.socialPost.findUnique({ where: { id } });
  if (!post) throw new AppError("Publicação não encontrada", 404);
  if (!["PLANNED", "FAILED", "CHANGES_REQUESTED"].includes(post.status)) throw new AppError("Use 'Solicitar alterações' para refazer uma peça pronta", 409);
  const feedback = (req.body?.feedback as string | undefined) ?? post.pendingFeedback;
  const { imageStyle } = z.object({ imageStyle: z.enum(IMAGE_STYLES).nullable().optional() }).parse(req.body ?? {});
  if (imageStyle !== undefined) await prisma.socialPost.update({ where: { id }, data: { imageStyle } });
  await socialAiQueue.add("generate", { postId: id, feedback, newImage: imageStyle !== undefined }, { jobId: `generate-${id}-v${post.version}-r${Date.now()}`, removeOnComplete: true });
  res.json({ ok: true });
});

socialAiRouter.post("/posts/:id/notify", async (req, res) => {
  await resendNotification(idParam(req.params.id));
  res.json({ ok: true });
});

socialAiRouter.post("/posts/:id/retry-publish", async (req, res) => {
  await retryFailedPublication(idParam(req.params.id), req.user!.sub);
  await logAudit(req.user!.sub, "retry_publish", "SocialPost", req.params.id);
  res.json({ ok: true });
});

socialAiRouter.post("/posts/:id/cancel", async (req, res) => {
  const id = idParam(req.params.id);
  const updated = await prisma.socialPost.updateMany({ where: { id, status: { in: ["PLANNED", "FAILED", "CHANGES_REQUESTED"] } }, data: { status: "CANCELED" } });
  if (updated.count === 0) throw new AppError("Só é possível cancelar pautas ainda não aprovadas (use Reprovar para peças prontas)", 409);
  await prisma.socialPostRevision.create({ data: { postId: id, version: 0, action: "REJECTED", userId: req.user!.sub, note: "Pauta cancelada" } });
  res.json({ ok: true });
});

// ------------------------------------------------------------
// Pesquisa e execucao manual
// ------------------------------------------------------------

socialAiRouter.get("/research", async (_req, res) => {
  res.json(await prisma.socialResearchRun.findMany({ orderBy: { createdAt: "desc" }, take: 10 }));
});

socialAiRouter.post("/run", async (req, res) => {
  const { step } = z.object({ step: z.enum(["all", "research", "plan"]) }).parse(req.body);
  const name = step === "all" ? "run-now" : step;
  await socialAiQueue.add(name, {}, { jobId: `${name}-${Date.now()}`, removeOnComplete: true });
  await logAudit(req.user!.sub, `run_${step}`, "SocialAgent");
  res.json({ ok: true });
});

// ------------------------------------------------------------
// Configuracoes e contas
// ------------------------------------------------------------

socialAiRouter.get("/settings", async (_req, res) => {
  const [settings, ais] = await Promise.all([
    getSocialSettings(),
    prisma.aISettings.findMany({ select: { id: true, name: true, provider: true, model: true, active: true } }),
  ]);
  res.json({ ...publicSettings(settings), availableAIs: ais, metaRedirectUri: metaOAuthRedirectUri() });
});

const hex = z.string().regex(/^#[0-9A-Fa-f]{6}$/, "Cor inválida (use #RRGGBB)");
socialAiRouter.put("/settings", async (req, res) => {
  const data = z
    .object({
      enabled: z.boolean(),
      aiSettingsId: z.string().nullable(),
      imageModel: z.string().min(1),
      imageStyle: z.enum(IMAGE_STYLES),
      dailyRunHour: z.number().int().min(0).max(23),
      leadDays: z.number().int().min(0).max(7),
      planningDays: z.number().int().min(3).max(30),
      defaultNetworks: z.array(z.enum(["INSTAGRAM", "FACEBOOK"])).min(1),
      enabledFormats: z.array(z.enum(["FEED_4_5", "FEED_1_1", "CAROUSEL", "REELS", "STORY"])).min(1),
      brandGuidelines: z.string(),
      forbiddenTopics: z.string(),
      primaryColor: hex,
      secondaryColor: hex,
      backgroundColor: hex,
      fontFamily: z.string().min(1),
      approverPhone: z.string().nullable(),
      notifyWhatsApp: z.boolean(),
      maxOffersPerWeek: z.number().int().min(0).max(7),
      webResearchEnabled: z.boolean(),
    })
    .partial()
    .parse(req.body);
  const current = await getSocialSettings();
  const updated = await prisma.socialAgentSettings.update({ where: { id: current.id }, data });
  await logAudit(req.user!.sub, "update", "SocialAgentSettings", updated.id, { fields: Object.keys(data) });
  res.json(publicSettings(updated));
});

socialAiRouter.post("/settings/logo", logoUpload.single("file"), async (req, res) => {
  if (!req.file || !["image/png", "image/jpeg", "image/webp", "image/svg+xml"].includes(req.file.mimetype)) throw new AppError("Envie o logo em PNG (fundo transparente), JPG, WEBP ou SVG", 422);
  const sharp = (await import("sharp")).default;
  const png = await sharp(req.file.buffer).resize({ width: 800, withoutEnlargement: true }).png().toBuffer();
  const saved = saveBufferToUploads(png, "image/png", "logo.png");
  const current = await getSocialSettings();
  await prisma.socialAgentSettings.update({ where: { id: current.id }, data: { logoUrl: saved.relativeUrl } });
  res.json({ logoUrl: saved.relativeUrl });
});

// A chave secreta do app da Meta nunca volta ao navegador
function publicSettings<T extends { metaAppSecretEncrypted: string | null }>(s: T) {
  const { metaAppSecretEncrypted, ...rest } = s;
  return { ...rest, hasMetaAppSecret: Boolean(metaAppSecretEncrypted) };
}

// ------------------------------------------------------------
// Login com Facebook (Pagina + Instagram)
// ------------------------------------------------------------

socialAiRouter.put("/meta-app", async (req, res) => {
  const { appId, appSecret, loginConfigId } = z
    .object({
      appId: z.string().regex(/^\d{5,20}$/, "App ID inválido (só números)"),
      appSecret: z.string().optional(),
      loginConfigId: z.string().regex(/^\d{5,25}$/, "ID da configuração inválido (só números)").or(z.literal("")).optional(),
    })
    .parse(req.body);
  await saveMetaApp(appId, appSecret?.trim() || undefined, loginConfigId === undefined ? undefined : loginConfigId || null);
  await logAudit(req.user!.sub, "update_meta_app", "SocialAgentSettings", null, { appId });
  res.json({ ok: true });
});

socialAiRouter.get("/oauth/start", async (req, res) => {
  res.json({ url: await buildMetaLoginUrl(req.user!.sub) });
});

socialAiRouter.get("/oauth/pending/:nonce", async (req, res) => {
  const data = await pendingMetaPages(String(req.params.nonce), req.user!.sub);
  res.json({ pages: data.pages });
});

socialAiRouter.post("/oauth/finish", async (req, res) => {
  const { nonce, pageId } = z.object({ nonce: z.string().min(10), pageId: z.string().min(1) }).parse(req.body);
  const result = await finishMetaPick(nonce, pageId, req.user!.sub);
  await logAudit(req.user!.sub, "connect_oauth", "SocialAccount", null, { accounts: result.accounts });
  res.json(result);
});

// Retorno do Facebook: publico (o navegador chega sem o token do CRM); protegido pelo "state" assinado
export const socialAiOAuthRouter = Router();
socialAiOAuthRouter.get("/callback", async (req, res) => {
  const result = await handleMetaCallback(req.query as Record<string, unknown>);
  if (result.userId && result.accounts) await logAudit(result.userId, "connect_oauth", "SocialAccount", null, { accounts: result.accounts });
  res.redirect(302, result.redirect);
});

socialAiRouter.get("/accounts", async (_req, res) => {
  const accounts = await prisma.socialAccount.findMany({ orderBy: { network: "asc" } });
  res.json(accounts.map(({ accessTokenEncrypted, ...a }) => ({ ...a, hasToken: Boolean(accessTokenEncrypted) })));
});

socialAiRouter.post("/accounts/connect", async (req, res) => {
  const body = z
    .object({ accessToken: z.string().min(20), appId: z.string().optional(), appSecret: z.string().optional(), pageId: z.string().optional() })
    .parse(req.body);
  const result = await connectMetaAccounts({ ...body, appId: body.appId || undefined, appSecret: body.appSecret || undefined, pageId: body.pageId || undefined });
  await logAudit(req.user!.sub, "connect", "SocialAccount", null, { accounts: result.accounts });
  res.json(result);
});

socialAiRouter.post("/accounts/:id/check", async (req, res) => {
  const { accessTokenEncrypted, ...account } = await checkAccount(idParam(req.params.id));
  res.json(account);
});

socialAiRouter.patch("/accounts/:id", async (req, res) => {
  const { active } = z.object({ active: z.boolean() }).parse(req.body);
  await prisma.socialAccount.update({ where: { id: idParam(req.params.id) }, data: { active } });
  await logAudit(req.user!.sub, active ? "activate" : "deactivate", "SocialAccount", req.params.id);
  res.json({ ok: true });
});

socialAiRouter.delete("/accounts/:id", async (req, res) => {
  const id = idParam(req.params.id);
  const published = await prisma.socialPublication.count({ where: { accountId: id } });
  if (published > 0) {
    await prisma.socialAccount.update({ where: { id }, data: { active: false, accessTokenEncrypted: "" } });
  } else {
    await prisma.socialAccount.delete({ where: { id } });
  }
  await logAudit(req.user!.sub, "disconnect", "SocialAccount", id);
  res.status(204).end();
});
