import { prisma } from "../config/prisma";
import { logger } from "../config/logger";
import { logAudit } from "./auditLog";
import { publishEvent } from "./eventBus";
import type { PlanContext } from "./aiProvider";
import { resolvePlanChange } from "./leadPlanInterest";

/** Planos/servicos ativos e o plano ja marcado no lead, para irem junto da IA. */
export async function loadPlanContext(clientId: string): Promise<PlanContext> {
  const [plans, client] = await Promise.all([
    prisma.service.findMany({
      where: { active: true },
      select: { id: true, name: true, category: true, price: true },
      orderBy: { name: "asc" },
    }),
    prisma.client.findUnique({ where: { id: clientId }, select: { interestServiceId: true } }),
  ]);
  return { plans, currentPlanId: client?.interestServiceId ?? null };
}

/**
 * Grava o plano que a IA identificou na conversa. Nao faz nada quando a IA nao marcou plano,
 * quando o id nao e de um plano ativo ou quando o plano e o mesmo ja marcado.
 * Uma falha aqui nunca impede a resposta ao cliente.
 */
export async function applyLeadPlanChoice(
  clientId: string,
  conversationId: string | undefined,
  chosenPlanId: string | null,
  planContext: PlanContext
): Promise<boolean> {
  const newPlanId = resolvePlanChange(chosenPlanId, planContext.plans, planContext.currentPlanId);
  if (!newPlanId) return false;
  try {
    await prisma.client.update({
      where: { id: clientId },
      data: { interestServiceId: newPlanId, interestServiceAt: new Date(), interestServiceSource: "AI" },
    });
    await logAudit(null, "lead_plan_interest_changed", "Client", clientId, {
      from: planContext.currentPlanId,
      to: newPlanId,
      via: "ai",
    });
    if (conversationId) await publishEvent({ type: "conversation_updated", conversationId });
    return true;
  } catch (err) {
    logger.error({ err, clientId, chosenPlanId }, "Falha ao marcar o plano de interesse do lead");
    return false;
  }
}
