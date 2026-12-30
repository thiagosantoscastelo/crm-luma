import { Worker } from "bullmq";
import { redisConnection } from "../config/redis";
import { logger } from "../config/logger";
import { dailyTick, runDailyCycle } from "../services/social/agent";
import { generatePostContent } from "../services/social/creator";
import { publishPost, sweepPublications, syncInsights } from "../services/social/publishing";
import { runResearch } from "../services/social/research";
import { updateEditorialCalendar } from "../services/social/planner";

// Concorrencia 1: geracao e publicacao em serie (custos de IA previsiveis, sem corrida entre jobs)
export const socialAiWorker = new Worker(
  "social-ai",
  async (job) => {
    switch (job.name) {
      case "tick":
        return dailyTick();
      case "run-now":
        return runDailyCycle();
      case "research":
        return runResearch();
      case "plan":
        return updateEditorialCalendar();
      case "generate":
        return generatePostContent(job.data.postId, job.data.feedback ?? null, job.data.newImage === true);
      case "publish":
        return publishPost(job.data.postId, job.data.version);
      case "sweep":
        return sweepPublications();
      case "insights":
        return syncInsights();
      default:
        logger.warn({ name: job.name }, "LUMA SOCIAL AI: job desconhecido");
    }
  },
  { connection: redisConnection, concurrency: 1, lockDuration: 15 * 60_000 }
);

socialAiWorker.on("failed", (job, err) => {
  logger.error({ jobId: job?.id, name: job?.name, err: err.message }, "LUMA SOCIAL AI: job falhou");
});
