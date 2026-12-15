// Rotina diaria do LUMA SOCIAL AI: pesquisa -> calendario -> criacao -> pedido de aprovacao.
// A publicacao NAO faz parte da rotina: so acontece por job disparado a partir de uma aprovacao.
import { prisma } from "../../config/prisma";
import { logger } from "../../config/logger";
import { socialAiQueue } from "../../workers/queues";
import { dateKey, getSocialSettings, todayInTz } from "./context";
import { runResearch } from "./research";
import { updateEditorialCalendar } from "./planner";
import { checkAccount } from "./accounts";
import { syncInsights } from "./publishing";
import { notifyText } from "./notifier";

function localHour(timezone: string): number {
  return Number(new Intl.DateTimeFormat("en-US", { timeZone: timezone, hour: "2-digit", hour12: false }).format(new Date())) % 24;
}

/** Chamado de hora em hora; executa a rotina uma vez por dia, na hora configurada. */
export async function dailyTick(): Promise<void> {
  const settings = await getSocialSettings();
  if (!settings.enabled) return;
  const today = dateKey(todayInTz(settings.timezone));
  const localDay = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: settings.timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
  const lastRunDay = settings.lastDailyRunAt ? localDay(settings.lastDailyRunAt) : null;
  if (localHour(settings.timezone) < settings.dailyRunHour || lastRunDay === today) return;
  await runDailyCycle();
}

export async function runDailyCycle(): Promise<string> {
  const settings = await getSocialSettings();
  const log: string[] = [];
  await prisma.socialAgentSettings.update({ where: { id: settings.id }, data: { lastDailyRunAt: new Date(), lastDailyRunStatus: "Em execução..." } });

  try {
    const research = await runResearch();
    const items = Array.isArray(research.items) ? research.items.length : 0;
    log.push(`Pesquisa: ${research.status} (${items} itens)${research.error ? ` — ${research.error}` : ""}`);
  } catch (err) {
    log.push(`Pesquisa falhou: ${(err as Error).message}`);
  }

  try {
    const plan = await updateEditorialCalendar();
    log.push(`Calendário: ${plan.created} pauta(s) nova(s), ${plan.replaced} revista(s)${plan.issues.length ? `; ${plan.issues.length} dia(s) pendente(s)` : ""}`);
  } catch (err) {
    log.push(`Calendário falhou: ${(err as Error).message}`);
  }

  // Produz as pecas dentro da janela de antecedencia (ex.: amanha), para dar tempo de aprovar
  const until = todayInTz(settings.timezone, settings.leadDays);
  const toCreate = await prisma.socialPost.findMany({
    where: { status: "PLANNED", plannedDate: { gte: todayInTz(settings.timezone), lte: until } },
    select: { id: true, version: true },
  });
  for (const p of toCreate) {
    await socialAiQueue.add("generate", { postId: p.id }, { jobId: `generate-${p.id}-v${p.version}`, removeOnComplete: true, removeOnFail: 50 });
  }
  log.push(`Criação: ${toCreate.length} peça(s) em produção`);

  // Saude das contas e metricas (alimentam o planejamento)
  const accounts = await prisma.socialAccount.findMany({ where: { active: true } });
  for (const a of accounts) {
    const checked = await checkAccount(a.id).catch(() => null);
    if (checked && (!checked.lastCheckOk || checked.lastCheckMessage?.includes("expira"))) {
      await notifyText(`*LUMA SOCIAL AI* — atenção com a conta ${a.label}: ${checked.lastCheckMessage}`).catch(() => undefined);
    }
  }
  await syncInsights().catch((err) => log.push(`Métricas: ${(err as Error).message}`));

  // Lembrete do que segue sem decisao (silencio nunca vira aprovacao)
  const waiting = await prisma.socialPost.count({ where: { status: "PENDING_APPROVAL" } });
  if (waiting > 0) log.push(`${waiting} publicação(ões) aguardando sua decisão`);

  const status = log.join("\n");
  await prisma.socialAgentSettings.update({ where: { id: settings.id }, data: { lastDailyRunStatus: status } });
  logger.info({ status }, "LUMA SOCIAL AI: rotina diária concluída");
  return status;
}
