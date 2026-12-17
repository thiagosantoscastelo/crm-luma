import { Router } from "express";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../../config/prisma";
import { authenticate } from "../../middlewares/auth";
import { AppError } from "../../middlewares/errorHandler";
import { logAudit } from "../../services/auditLog";
import { toCsv } from "../../services/csv";

export const followUpsRouter = Router();
followUpsRouter.use(authenticate);

const stepSchema = z.object({
  message: z.string().min(1),
  // Atraso sempre guardado em minutos (o worker usa este campo); delayUnit e so para a tela mostrar como foi digitado.
  delayMinutes: z.number().int().nonnegative(),
  delayUnit: z.enum(["minutes", "hours", "days"]).optional(),
});

const triggerConfigSchema = z.union([
  z.object({ type: z.literal("NO_RESPONSE"), amount: z.number().positive(), unit: z.enum(["minutes", "hours", "days"]) }),
  z.object({ type: z.literal("STUCK_IN_STAGE"), funnelStageId: z.string(), days: z.number().positive() }),
  z.object({ type: z.literal("AFTER_TAG"), tagId: z.string() }),
]);

const followUpSchema = z.object({
  name: z.string().min(1),
  triggerType: z.enum(["NO_RESPONSE", "STUCK_IN_STAGE", "AFTER_TAG"]),
  triggerConfig: triggerConfigSchema,
  steps: z.array(stepSchema).min(1),
  stopCondition: z
    .object({
      onReply: z.boolean().optional(),
      onFunnelStageChange: z.boolean().optional(),
    })
    .default({ onReply: true }),
  active: z.boolean().optional(),
});

// Contato excluido pela tela: a execucao fica guardada (historico), mas some da lista e nao volta a entrar.
// (NOT sobre o campo JSON descartaria tambem as linhas sem a marca; AnyNull = marca ausente)
const notRemoved = { metadata: { path: ["removed"], equals: Prisma.AnyNull } };

followUpsRouter.get("/", async (_req, res) => {
  const followUps = await prisma.followUp.findMany({
    orderBy: { createdAt: "desc" },
    include: { _count: { select: { runs: { where: notRemoved } } } },
  });
  res.json(followUps);
});

followUpsRouter.get("/:id", async (req, res) => {
  const followUp = await prisma.followUp.findUnique({ where: { id: req.params.id } });
  if (!followUp) throw new AppError("Follow-up nao encontrado", 404);
  res.json(followUp);
});

const RUN_STATUS_PT: Record<string, string> = {
  RUNNING: "Em andamento",
  PAUSED: "Pausado",
  COMPLETED: "Concluído",
  STOPPED: "Interrompido",
  FAILED: "Falhou",
};

// Numeros de todos os contatos deste follow-up (um por contato, com a execucao mais recente).
followUpsRouter.get("/:id/contacts/export", async (req, res) => {
  const followUp = await prisma.followUp.findUnique({ where: { id: req.params.id }, select: { name: true } });
  if (!followUp) throw new AppError("Follow-up nao encontrado", 404);
  const runs = await prisma.followUpRun.findMany({
    where: { followUpId: req.params.id, ...notRemoved },
    include: { client: { select: { id: true, name: true, phone: true, createdAt: true } } },
    orderBy: { createdAt: "desc" },
  });
  const seen = new Set<string>();
  const rows: string[][] = [];
  for (const run of runs) {
    if (seen.has(run.clientId)) continue;
    seen.add(run.clientId);
    rows.push([
      run.client.name,
      run.client.phone,
      RUN_STATUS_PT[run.status] ?? run.status,
      String(run.currentStep),
      run.createdAt.toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" }),
      run.client.createdAt.toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" }),
    ]);
  }
  const slug = followUp.name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "") || "follow-up";
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="follow-up-${slug}.csv"`);
  res.send(toCsv(["nome", "telefone", "status", "passo", "entrou no follow-up", "lead criado em"], rows));
});

// Exclui o contato deste follow-up: para o envio e impede que ele entre de novo neste follow-up.
followUpsRouter.delete("/:id/contacts/:clientId", async (req, res) => {
  const { count } = await prisma.followUpRun.updateMany({
    where: { followUpId: req.params.id, clientId: req.params.clientId },
    data: { status: "STOPPED", nextRunAt: null, metadata: { removed: true, removedAt: new Date().toISOString(), removedBy: req.user!.sub } },
  });
  if (count === 0) throw new AppError("Contato não está neste follow-up", 404);
  await logAudit(req.user!.sub, "remove_contact", "FollowUp", req.params.id, { clientId: req.params.clientId, runs: count });
  res.json({ removed: count });
});

followUpsRouter.get("/:id/runs", async (req, res) => {
  const runs = await prisma.followUpRun.findMany({
    where: { followUpId: req.params.id, ...notRemoved },
    include: { client: { select: { id: true, name: true, phone: true } } },
    orderBy: { createdAt: "desc" },
    take: 100,
  });
  res.json(runs);
});

followUpsRouter.post("/", async (req, res) => {
  const data = followUpSchema.parse(req.body);
  const followUp = await prisma.followUp.create({ data });
  await logAudit(req.user!.sub, "create", "FollowUp", followUp.id, { name: followUp.name });
  res.status(201).json(followUp);
});

followUpsRouter.put("/:id", async (req, res) => {
  const data = followUpSchema.partial().parse(req.body);
  const followUp = await prisma.followUp.update({ where: { id: req.params.id }, data });
  await logAudit(req.user!.sub, "update", "FollowUp", followUp.id);
  res.json(followUp);
});

followUpsRouter.patch("/:id/toggle", async (req, res) => {
  const followUp = await prisma.followUp.findUnique({ where: { id: req.params.id } });
  if (!followUp) throw new AppError("Follow-up nao encontrado", 404);
  const updated = await prisma.followUp.update({ where: { id: req.params.id }, data: { active: !followUp.active } });
  await logAudit(req.user!.sub, "toggle", "FollowUp", updated.id, { active: updated.active });
  res.json(updated);
});

followUpsRouter.patch("/runs/:runId/pause", async (req, res) => {
  const run = await prisma.followUpRun.findUnique({ where: { id: req.params.runId } });
  if (!run) throw new AppError("Execução de follow-up não encontrada", 404);
  if (run.status !== "RUNNING") throw new AppError("Só é possível pausar uma execução em andamento", 400);

  const updated = await prisma.followUpRun.update({ where: { id: run.id }, data: { status: "PAUSED" } });
  await logAudit(req.user!.sub, "pause", "FollowUpRun", updated.id, { clientId: updated.clientId });
  res.json(updated);
});

followUpsRouter.patch("/runs/:runId/resume", async (req, res) => {
  const run = await prisma.followUpRun.findUnique({ where: { id: req.params.runId } });
  if (!run) throw new AppError("Execução de follow-up não encontrada", 404);
  if (run.status !== "PAUSED") throw new AppError("Só é possível retomar uma execução pausada", 400);

  const updated = await prisma.followUpRun.update({ where: { id: run.id }, data: { status: "RUNNING" } });
  await logAudit(req.user!.sub, "resume", "FollowUpRun", updated.id, { clientId: updated.clientId });
  res.json(updated);
});

followUpsRouter.get("/by-client/:clientId/status", async (req, res) => {
  const [running, paused] = await Promise.all([
    prisma.followUpRun.count({ where: { clientId: req.params.clientId, status: "RUNNING" } }),
    prisma.followUpRun.count({ where: { clientId: req.params.clientId, status: "PAUSED" } }),
  ]);
  res.json({ running, paused });
});

followUpsRouter.patch("/by-client/:clientId/pause", async (req, res) => {
  const { count } = await prisma.followUpRun.updateMany({
    where: { clientId: req.params.clientId, status: "RUNNING" },
    data: { status: "PAUSED" },
  });
  await logAudit(req.user!.sub, "pause", "FollowUpRun", req.params.clientId, { clientId: req.params.clientId, count });
  res.json({ paused: count });
});

followUpsRouter.patch("/by-client/:clientId/resume", async (req, res) => {
  const { count } = await prisma.followUpRun.updateMany({
    where: { clientId: req.params.clientId, status: "PAUSED" },
    data: { status: "RUNNING" },
  });
  await logAudit(req.user!.sub, "resume", "FollowUpRun", req.params.clientId, { clientId: req.params.clientId, count });
  res.json({ resumed: count });
});

followUpsRouter.delete("/:id", async (req, res) => {
  await prisma.followUp.delete({ where: { id: req.params.id } });
  await logAudit(req.user!.sub, "delete", "FollowUp", req.params.id);
  res.status(204).send();
});
