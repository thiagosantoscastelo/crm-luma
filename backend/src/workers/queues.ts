import { Queue } from "bullmq";
import { redisConnection } from "../config/redis";

export const followUpQueue = new Queue("follow-ups", { connection: redisConnection });
export const scheduledMessageQueue = new Queue("scheduled-messages", { connection: redisConnection });
export const billingReminderQueue = new Queue("billing-reminders", { connection: redisConnection });
export const metaAdsQueue = new Queue("meta-ads", { connection: redisConnection });
// LUMA SOCIAL AI: rotina diaria, criacao de pecas, publicacao (somente apos aprovacao) e metricas
export const socialAiQueue = new Queue("social-ai", { connection: redisConnection });

export async function scheduleRepeatableJobs() {
  await followUpQueue.add(
    "scan-and-process",
    {},
    { repeat: { pattern: "*/5 * * * *" }, jobId: "follow-ups-scan" }
  );

  await scheduledMessageQueue.add(
    "dispatch-due",
    {},
    { repeat: { pattern: "*/1 * * * *" }, jobId: "scheduled-messages-dispatch" }
  );

  await billingReminderQueue.add(
    "daily-check",
    {},
    { repeat: { pattern: "0 8 * * *" }, jobId: "billing-reminders-daily" }
  );

  // Meta Ads: recoloca na fila eventos PENDING que ficaram sem job (ex.: Redis reiniciado)
  await metaAdsQueue.add(
    "sweep-pending",
    {},
    { repeat: { pattern: "*/15 * * * *" }, jobId: "meta-ads-sweep" }
  );

  // LUMA SOCIAL AI: verificacao horaria — a rotina diaria roda na hora configurada (fuso da empresa)
  await socialAiQueue.add("tick", {}, { repeat: { pattern: "5 * * * *" }, jobId: "social-ai-tick" });
  // Recupera publicacoes aprovadas cujo job se perdeu e destrava publicacoes interrompidas
  await socialAiQueue.add("sweep", {}, { repeat: { pattern: "*/5 * * * *" }, jobId: "social-ai-sweep" });
}
