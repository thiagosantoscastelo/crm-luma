import { Worker } from "bullmq";
import { redisConnection } from "../config/redis";
import { prisma } from "../config/prisma";
import { logger } from "../config/logger";
import { sendTextMessage, SendTextResult } from "../services/evolution";
import { resolveInstanceByPurpose } from "../services/whatsappInstances";
import { findOrCreateOpenConversation } from "../services/conversationHelper";
import { publishEvent } from "../services/eventBus";
import { noResponseSkipReason } from "../services/followUpEligibility";
import { env } from "../config/env";
import { getFupsStageId } from "../services/funnelStages";
import { moveClientToStage } from "../services/fupsFlow";

// So leads criados a partir da data de corte recebem follow-up.
const newLeadsOnly = () => ({ createdAt: { gte: env.followUpLeadsSince } });

/** Cada follow-up so vale para leads que entraram depois que ele foi criado (e depois da data de corte). */
function leadsSinceFollowUp(followUp: { createdAt: Date }) {
  const since = followUp.createdAt > env.followUpLeadsSince ? followUp.createdAt : env.followUpLeadsSince;
  return { createdAt: { gte: since } };
}

/** Contato excluido deste follow-up pela tela: nunca volta a entrar nele. */
async function removedClientIds(followUpId: string): Promise<Set<string>> {
  const rows = await prisma.followUpRun.findMany({
    where: { followUpId, metadata: { path: ["removed"], equals: true } },
    select: { clientId: true },
    distinct: ["clientId"],
  });
  return new Set(rows.map((r) => r.clientId));
}

interface FollowUpStep {
  message: string;
  delayMinutes: number;
}

const RUN_COOLDOWN_HOURS = 24;

async function canStartNewRun(followUpId: string, clientId: string): Promise<boolean> {
  const cooldownSince = new Date(Date.now() - RUN_COOLDOWN_HOURS * 60 * 60 * 1000);
  const recentOrRunning = await prisma.followUpRun.findFirst({
    where: {
      followUpId,
      clientId,
      OR: [{ status: "RUNNING" }, { updatedAt: { gte: cooldownSince } }],
    },
  });
  return !recentOrRunning;
}

function noResponseThresholdHours(config: any): number {
  // formato legado: { hours: number }. formato atual: { amount: number, unit: "minutes" | "hours" | "days" }
  if (typeof config.hours === "number") return config.hours;
  const amount = typeof config.amount === "number" ? config.amount : 24;
  if (config.unit === "minutes") return amount / 60;
  if (config.unit === "days") return amount * 24;
  return amount;
}

async function findEligibleClientsForNoResponse(
  followUp: { id: string; createdAt: Date },
  hours: number
): Promise<{ clientId: string; conversationId: string }[]> {
  const followUpId = followUp.id;
  const threshold = new Date(Date.now() - hours * 60 * 60 * 1000);
  const conversations = await prisma.conversation.findMany({
    where: {
      status: { in: ["ABERTA", "PENDENTE"] },
      lastMessageAt: { lte: threshold },
      client: leadsSinceFollowUp(followUp),
    },
    include: { messages: { orderBy: { createdAt: "desc" }, take: 1 } },
  });

  const silent = conversations.filter((c) => c.messages[0]?.direction === "OUTBOUND");
  if (silent.length === 0) return [];

  const clientIds = [...new Set(silent.map((c) => c.clientId))];
  const [clients, clientConversations, lastInteraction, lastRuns] = await Promise.all([
    prisma.client.findMany({
      where: { id: { in: clientIds } },
      select: {
        id: true,
        funnelStage: { select: { name: true } },
        clientServices: { where: { status: "ATIVO" }, select: { id: true }, take: 1 },
      },
    }),
    // todas as conversas do cliente (inclusive resolvidas), para achar a ultima resposta dele
    prisma.conversation.findMany({ where: { clientId: { in: clientIds } }, select: { id: true, clientId: true } }),
    prisma.message.groupBy({
      by: ["conversationId"],
      // interacao real: mensagem do cliente ou da atendente, pelo CRM ou pelo app do WhatsApp
      // (follow-up, automacao e IA nao contam)
      where: {
        conversation: { clientId: { in: clientIds } },
        OR: [{ direction: "INBOUND" }, { direction: "OUTBOUND", sender: "HUMAN" }],
      },
      _max: { createdAt: true },
    }),
    prisma.followUpRun.groupBy({
      by: ["clientId"],
      where: { clientId: { in: clientIds }, followUpId },
      _max: { createdAt: true },
    }),
  ]);

  const clientById = new Map(clients.map((c) => [c.id, c]));
  const conversationClient = new Map(clientConversations.map((c) => [c.id, c.clientId]));
  const lastInteractionByClient = new Map<string, Date>();
  for (const row of lastInteraction) {
    const clientId = conversationClient.get(row.conversationId);
    const at = row._max.createdAt;
    if (!clientId || !at) continue;
    const current = lastInteractionByClient.get(clientId);
    if (!current || at > current) lastInteractionByClient.set(clientId, at);
  }
  const lastRunByClient = new Map(lastRuns.map((r) => [r.clientId, r._max.createdAt]));

  const eligible: { clientId: string; conversationId: string }[] = [];
  for (const conversation of silent) {
    const client = clientById.get(conversation.clientId);
    const reason = noResponseSkipReason({
      aiEnabled: conversation.aiEnabled,
      hasActiveService: (client?.clientServices.length ?? 0) > 0,
      funnelStageName: client?.funnelStage?.name ?? null,
      lastRunOfThisFollowUpAt: lastRunByClient.get(conversation.clientId) ?? null,
      lastInteractionAt: lastInteractionByClient.get(conversation.clientId) ?? null,
    });
    if (reason) {
      logger.debug({ clientId: conversation.clientId, reason }, "Follow-up sem resposta ignorado");
      continue;
    }
    eligible.push({ clientId: conversation.clientId, conversationId: conversation.id });
  }
  return eligible;
}

async function findEligibleClientsForStuckInStage(
  followUp: { createdAt: Date },
  funnelStageId: string,
  days: number
): Promise<{ clientId: string }[]> {
  const threshold = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  const clients = await prisma.client.findMany({
    where: { funnelStageId, updatedAt: { lte: threshold }, ...leadsSinceFollowUp(followUp) },
    select: { id: true },
  });
  return clients.map((c) => ({ clientId: c.id }));
}

async function findEligibleClientsForTag(followUp: { createdAt: Date }, tagId: string, fupsStageId: string): Promise<{ clientId: string }[]> {
  const rows = await prisma.clientTag.findMany({
    where: { tagId, client: { ...leadsSinceFollowUp(followUp), funnelStageId: fupsStageId } },
    select: { clientId: true },
  });
  return rows.map((r) => ({ clientId: r.clientId }));
}

async function hasActiveRun(clientId: string): Promise<boolean> {
  const run = await prisma.followUpRun.findFirst({
    where: { clientId, status: { in: ["RUNNING", "PAUSED"] } },
    select: { id: true },
  });
  return !!run;
}

async function createRun(followUp: { id: string; steps: unknown }, clientId: string, conversationId?: string) {
  // O passo 1 tambem respeita o "aguardar" configurado nele (antes era enviado na hora)
  const firstDelay = ((followUp.steps as FollowUpStep[] | null)?.[0]?.delayMinutes ?? 0) * 60 * 1000;
  await prisma.followUpRun.create({
    data: { followUpId: followUp.id, clientId, conversationId, currentStep: 0, status: "RUNNING", nextRunAt: new Date(Date.now() + firstDelay) },
  });
}

async function scanAndStartRuns() {
  const followUps = await prisma.followUp.findMany({ where: { active: true } });
  if (followUps.length === 0) return;

  const fupsStageId = await getFupsStageId();
  // Clientes que ja ganharam um follow-up nesta rodada: recebem um por vez, nunca varios juntos.
  const startedNow = new Set<string>();

  // Follow-ups "sem resposta" do menor para o maior tempo: Fup 1, depois Fup 2, depois Fup 3.
  // O tempo de cada um conta a partir da ultima mensagem enviada (inclusive a do follow-up anterior).
  const noResponse = followUps
    .filter((f) => f.triggerType === "NO_RESPONSE")
    .sort((a, b) => noResponseThresholdHours(a.triggerConfig as any) - noResponseThresholdHours(b.triggerConfig as any));

  for (const followUp of noResponse) {
    const candidates = await findEligibleClientsForNoResponse(followUp, noResponseThresholdHours(followUp.triggerConfig as any));
    const removed = await removedClientIds(followUp.id);
    for (const candidate of candidates) {
      if (removed.has(candidate.clientId)) continue;
      if (startedNow.has(candidate.clientId) || (await hasActiveRun(candidate.clientId))) continue;
      const client = await prisma.client.findUnique({ where: { id: candidate.clientId }, select: { funnelStageId: true } });
      if (!client) continue;
      // Cliente parou de responder (em qualquer etapa): o card vai para FUPs e o follow-up roda la.
      if (client.funnelStageId !== fupsStageId) {
        await moveClientToStage(candidate.clientId, fupsStageId);
        logger.info({ clientId: candidate.clientId }, "Cliente sem resposta movido para FUPs");
      }
      await createRun(followUp, candidate.clientId, candidate.conversationId);
      startedNow.add(candidate.clientId);
    }
  }

  // Demais gatilhos: so iniciam para clientes que ja estao na etapa FUPs.
  for (const followUp of followUps.filter((f) => f.triggerType !== "NO_RESPONSE")) {
    const config = followUp.triggerConfig as any;
    let candidates: { clientId: string }[] = [];
    if (followUp.triggerType === "STUCK_IN_STAGE") {
      if (config.funnelStageId !== fupsStageId) continue;
      candidates = await findEligibleClientsForStuckInStage(followUp, config.funnelStageId, config.days);
    } else if (followUp.triggerType === "AFTER_TAG") {
      candidates = await findEligibleClientsForTag(followUp, config.tagId, fupsStageId);
    }
    const removed = await removedClientIds(followUp.id);
    for (const candidate of candidates) {
      if (removed.has(candidate.clientId) || startedNow.has(candidate.clientId)) continue;
      if (!(await canStartNewRun(followUp.id, candidate.clientId))) continue;
      await createRun(followUp, candidate.clientId);
      startedNow.add(candidate.clientId);
    }
  }
}

/** Leads anteriores a data de corte nao recebem follow-up. */
async function stopRunsForOldLeads() {
  const { count } = await prisma.followUpRun.updateMany({
    where: { status: { in: ["RUNNING", "PAUSED"] }, client: { createdAt: { lt: env.followUpLeadsSince } } },
    data: { status: "STOPPED", nextRunAt: null },
  });
  if (count > 0) logger.info({ count }, "Follow-ups de leads antigos interrompidos");
}

/** Leads que entraram antes da criacao do follow-up nao recebem esse follow-up. */
async function stopRunsForLeadsBeforeFollowUp() {
  const active = await prisma.followUpRun.findMany({
    where: { status: { in: ["RUNNING", "PAUSED"] } },
    select: { id: true, client: { select: { createdAt: true } }, followUp: { select: { createdAt: true } } },
  });
  const ids = active.filter((r) => r.client.createdAt < r.followUp.createdAt).map((r) => r.id);
  if (ids.length === 0) return;
  await prisma.followUpRun.updateMany({ where: { id: { in: ids } }, data: { status: "STOPPED", nextRunAt: null } });
  logger.info({ count: ids.length }, "Follow-ups interrompidos: lead entrou antes da criacao do follow-up");
}

/** Card saiu de FUPs (manualmente ou por automacao): o follow-up para. */
async function stopRunsOutsideFups() {
  const fupsStageId = await getFupsStageId();
  const { count } = await prisma.followUpRun.updateMany({
    where: {
      status: { in: ["RUNNING", "PAUSED"] },
      client: { OR: [{ funnelStageId: null }, { funnelStageId: { not: fupsStageId } }] },
    },
    data: { status: "STOPPED", nextRunAt: null },
  });
  if (count > 0) logger.info({ count }, "Follow-ups interrompidos: card fora da etapa FUPs");
}

async function processDueRuns() {
  const dueRuns = await prisma.followUpRun.findMany({
    where: { status: "RUNNING", nextRunAt: { lte: new Date() }, client: { ...newLeadsOnly(), funnelStageId: await getFupsStageId() } },
    include: { followUp: true, client: true },
  });
  if (dueRuns.length === 0) return;

  const instance = await resolveInstanceByPurpose("FOLLOWUP");

  for (const run of dueRuns) {
    const steps = (run.followUp.steps as unknown as FollowUpStep[]) ?? [];
    const step = steps[run.currentStep];

    if (!step) {
      await prisma.followUpRun.update({ where: { id: run.id }, data: { status: "COMPLETED", nextRunAt: null } });
      continue;
    }

    try {
      const result: SendTextResult = instance
        ? await sendTextMessage(instance, run.client.phone, step.message)
        : { success: false, errorMessage: "Evolution API nao configurada para follow-ups" };

      const conversation = run.conversationId
        ? await prisma.conversation.findUnique({ where: { id: run.conversationId } })
        : (await findOrCreateOpenConversation(run.clientId, run.client.phone, instance?.instanceId)).conversation;

      if (conversation) {
        const message = await prisma.message.create({
          data: {
            conversationId: conversation.id,
            direction: "OUTBOUND",
            type: "TEXT",
            content: step.message,
            status: result.success ? "SENT" : "FAILED",
            sender: "AUTOMATION",
            evolutionMessageId: result.evolutionMessageId,
            errorMessage: result.errorMessage,
            instanceId: instance?.instanceId ?? undefined,
          },
        });
        await prisma.conversation.update({ where: { id: conversation.id }, data: { lastMessageAt: new Date() } });
        await publishEvent({ type: "message", conversationId: conversation.id, message });
      }

      const nextStep = run.currentStep + 1;
      const nextStepConfig = steps[nextStep];

      if (!nextStepConfig) {
        await prisma.followUpRun.update({
          where: { id: run.id },
          data: { status: "COMPLETED", currentStep: nextStep, nextRunAt: null },
        });
      } else {
        await prisma.followUpRun.update({
          where: { id: run.id },
          data: {
            currentStep: nextStep,
            nextRunAt: new Date(Date.now() + nextStepConfig.delayMinutes * 60 * 1000),
          },
        });
      }
    } catch (err) {
      logger.error({ err, runId: run.id }, "Falha ao processar follow-up run");
      await prisma.followUpRun.update({ where: { id: run.id }, data: { status: "FAILED" } });
    }
  }
}

export const followUpWorker = new Worker(
  "follow-ups",
  async () => {
    await stopRunsForOldLeads();
    await stopRunsForLeadsBeforeFollowUp();
    await stopRunsOutsideFups();
    await scanAndStartRuns();
    await processDueRuns();
  },
  { connection: redisConnection }
);

followUpWorker.on("failed", (job, err) => {
  logger.error({ err, jobId: job?.id }, "Job de follow-up falhou");
});
