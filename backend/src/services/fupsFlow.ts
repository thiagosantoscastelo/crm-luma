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
