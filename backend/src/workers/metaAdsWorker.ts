import { Worker } from "bullmq";
import { redisConnection } from "../config/redis";
import { logger } from "../config/logger";
import { deliverMetaEvent, requeueEvents, syncMetaAudiences } from "../services/metaAds";

// Fila "meta-ads": envio de conversoes (com novas tentativas automaticas), sincronizacao de publicos
// e varredura de eventos pendentes.
export const metaAdsWorker = new Worker(
  "meta-ads",
  async (job) => {
    if (job.name === "deliver") {
      await deliverMetaEvent(job.data.eventRowId);
    } else if (job.name === "sync-audiences") {
      const results = await syncMetaAudiences(job.data.serviceId);
      logger.info({ results }, "Meta Ads: sincronizacao de publicos concluida");
      return results;
    } else if (job.name === "sweep-pending") {
      const stale = new Date(Date.now() - 15 * 60 * 1000);
      const count = await requeueEvents({ status: "PENDING", updatedAt: { lt: stale } });
      if (count > 0) logger.info({ count }, "Meta Ads: eventos pendentes recolocados na fila");
    }
  },
  { connection: redisConnection, concurrency: 3 }
);

metaAdsWorker.on("failed", (job, err) => {
  logger.warn({ jobId: job?.id, name: job?.name, attempts: job?.attemptsMade, err: err.message }, "Meta Ads: job falhou");
});
