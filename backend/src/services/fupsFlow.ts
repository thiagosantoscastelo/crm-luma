import { prisma } from "../config/prisma";
import { logger } from "../config/logger";
import { runAutomationsForEvent } from "./automationEngine";
import { trackFunnelStageChanged } from "./metaAds";
import { getFupsStageId, getNewLeadStageId } from "./funnelStages";

/** Move o card do cliente para outra etapa, disparando as mesmas integracoes da troca manual. */
export async function moveClientToStage(clientId: string, funnelStageId: string): Promise<void> {
  await prisma.client.update({ where: { id: clientId }, data: { funnelStageId } });
  trackFunnelStageChanged([clientId], funnelStageId);
  await runAutomationsForEvent({ trigger: "funnel_stage_changed", clientId, funnelStageId });
}

/**
 * Lead respondeu: para os follow-ups dele (em andamento ou pausados, salvo os configurados para
 * nao parar com resposta), liga a IA na conversa e, se o card estava em FUPs, devolve para
 * "Novo Lead". A resposta da IA vem em seguida pela automacao "mensagem recebida".
 * Vale tambem quando o lead responde depois do ultimo passo (follow-up ja concluido).
 */
export async function handOverToAIOnLeadReply(clientId: string, conversationId: string): Promise<void> {
  try {
    const [runs, client, fupsStageId] = await Promise.all([
      prisma.followUpRun.findMany({
        where: { clientId, status: { in: ["RUNNING", "PAUSED"] } },
        select: { id: true, followUp: { select: { stopCondition: true } } },
      }),
      prisma.client.findUnique({ where: { id: clientId }, select: { funnelStageId: true } }),
      getFupsStageId(),
    ]);

    const toStop = runs.filter((r) => (r.followUp.stopCondition as { onReply?: boolean } | null)?.onReply !== false).map((r) => r.id);
    if (toStop.length > 0) {
      await prisma.followUpRun.updateMany({ where: { id: { in: toStop } }, data: { status: "STOPPED", nextRunAt: null } });
    }

    const wasInFups = !!client && !!fupsStageId && client.funnelStageId === fupsStageId;
    if (toStop.length === 0 && !wasInFups) return;

    await prisma.conversation.updateMany({ where: { id: conversationId, aiEnabled: false }, data: { aiEnabled: true } });

    if (wasInFups) {
      const newLeadStageId = await getNewLeadStageId();
      if (newLeadStageId) await moveClientToStage(clientId, newLeadStageId);
      else logger.warn({ clientId }, "Etapa 'Novo Lead' nao encontrada no funil; card mantido em FUPs");
    }
    logger.info({ clientId, stoppedRuns: toStop.length, wasInFups }, "Lead respondeu o follow-up: atendimento passado para a IA");
  } catch (err) {
    logger.error({ err, clientId }, "Falha ao passar o lead do follow-up para a IA");
  }
}

/**
 * Atendente retomou a conversa: se o card estava em FUPs, encerra os follow-ups
 * e devolve o card para "Novo Lead". Cards em outras etapas nao sao mexidos.
 */
export async function returnFromFupsOnAgentReply(clientId: string): Promise<void> {
  try {
    const [client, fupsStageId] = await Promise.all([
      prisma.client.findUnique({ where: { id: clientId }, select: { funnelStageId: true } }),
      getFupsStageId(),
    ]);
    if (!client || client.funnelStageId !== fupsStageId) return;

    await prisma.followUpRun.updateMany({
      where: { clientId, status: { in: ["RUNNING", "PAUSED"] } },
      data: { status: "STOPPED", nextRunAt: null },
    });

    const newLeadStageId = await getNewLeadStageId();
    if (!newLeadStageId) {
      logger.warn({ clientId }, "Etapa 'Novo Lead' nao encontrada no funil; card mantido em FUPs");
      return;
    }
    await moveClientToStage(clientId, newLeadStageId);
  } catch (err) {
    logger.error({ err, clientId }, "Falha ao devolver card de FUPs para Novo Lead");
  }
}
