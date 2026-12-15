// ETAPA 4 — EXECUCAO. So chega aqui o que foi aprovado; mesmo assim o portao (checkPublishable)
// e verificado de novo imediatamente antes de chamar a rede social.
import { SocialPublicationStatus } from "@prisma/client";
import { prisma } from "../../config/prisma";
import { env } from "../../config/env";
import { logger } from "../../config/logger";
import { socialAiQueue } from "../../workers/queues";
import { checkPublishable } from "./approvalGate";
import { buildFinalCaption } from "./editorial";
import { accountToken } from "./accounts";
import { PUBLISHERS, parseGraphError } from "./publishers";
import { notifyText } from "./notifier";

const MAX_ATTEMPTS = 3;

export async function enqueuePublish(postId: string, version: number, at: Date | null, attempt = 0) {
  const delay = Math.max(0, (at?.getTime() ?? Date.now()) - Date.now());
  await socialAiQueue.add("publish", { postId, version }, { delay, jobId: `publish-${postId}-v${version}-a${attempt}`, removeOnComplete: true, removeOnFail: 100 });
}

function publicMediaUrl(relative: string): string {
  const base = env.appBaseUrl.replace(/\/$/, "");
  if (!/^https:\/\//.test(base) || /localhost|127\.0\.0\.1/.test(base)) {
    throw new Error("APP_BASE_URL precisa ser uma URL pública https: a Meta baixa a mídia a partir dela");
  }
  return `${base}${relative}`;
}

function aggregateStatus(statuses: SocialPublicationStatus[]) {
  const published = statuses.filter((s) => s === "PUBLISHED").length;
  const open = statuses.some((s) => s === "PENDING" || s === "PUBLISHING");
  if (open) return null;
  if (published === 0) return "FAILED";
  return statuses.every((s) => s === "PUBLISHED" || s === "SKIPPED") ? "PUBLISHED" : "PARTIALLY_PUBLISHED";
}

export async function publishPost(postId: string, version: number): Promise<void> {
  const post = await prisma.socialPost.findUnique({ where: { id: postId }, include: { media: true, publications: { include: { account: true } } } });
  if (!post) return;

  // Job de uma versao antiga (conteudo alterado depois): ignora
  if (post.version !== version) {
    logger.info({ postId, version, current: post.version }, "LUMA SOCIAL AI: job de publicação de versão antiga ignorado");
    return;
  }

  const gate = checkPublishable(post, post.media);
  if (!gate.ok) {
    logger.warn({ postId, reason: gate.reason }, "LUMA SOCIAL AI: publicação bloqueada pelo portão de aprovação");
    return;
  }

  // Disparado cedo (ex.: horario alterado): reagenda
  if (post.scheduledAt && post.scheduledAt.getTime() - Date.now() > 60_000) {
    await enqueuePublish(post.id, post.version, post.scheduledAt);
    return;
  }

  // Nunca publica duas vezes o mesmo conteudo
  if (post.contentHash) {
    const dup = await prisma.socialPost.findFirst({ where: { id: { not: post.id }, contentHash: post.contentHash, status: { in: ["PUBLISHED", "PARTIALLY_PUBLISHED"] } } });
    if (dup) {
      await prisma.socialPost.update({ where: { id: post.id }, data: { status: "FAILED", lastError: "Conteúdo idêntico já publicado — publicação bloqueada" } });
      return;
    }
  }

  await prisma.socialPost.update({ where: { id: post.id }, data: { status: "PUBLISHING" } });

  const media = post.media.filter((m) => m.version === post.version && m.kind !== "BASE").sort((a, b) => a.position - b.position);
  const caption = buildFinalCaption(post.caption ?? "", post.cta, post.hashtags);
  const results: string[] = [];
  let retryScheduled = false;

  for (const pub of post.publications.filter((p) => p.postVersion === post.version)) {
    // Reserva atomica da publicacao (evita dois workers publicando a mesma peca)
    const claimed = await prisma.socialPublication.updateMany({
      where: { id: pub.id, status: { in: ["PENDING", "FAILED"] } },
      data: { status: "PUBLISHING", attempts: { increment: 1 } },
    });
    if (claimed.count === 0) continue;

    const publisher = PUBLISHERS[pub.network];
    const unsupported = publisher.unsupportedReason(post.format);
    if (unsupported || !pub.account.active) {
      await prisma.socialPublication.update({ where: { id: pub.id }, data: { status: "SKIPPED", lastError: unsupported ?? "Conta desativada" } });
      results.push(`${pub.network}: ignorado (${unsupported ?? "conta desativada"})`);
      continue;
    }

    try {
      const ctx = {
        externalId: pub.account.externalId,
        token: accountToken(pub.account),
        format: post.format,
        caption,
        media: media.map((m) => ({ kind: m.kind, url: publicMediaUrl(m.url) })),
        coverUrl: post.format === "REELS" ? media.find((m) => m.kind === "IMAGE") && publicMediaUrl(media.find((m) => m.kind === "IMAGE")!.url) : undefined,
        containerId: pub.containerId,
        saveContainer: async (id: string) => {
          await prisma.socialPublication.update({ where: { id: pub.id }, data: { containerId: id } });
        },
      };

      // Tentativa anterior interrompida: confere se ja foi ao ar antes de publicar de novo
      let result = pub.containerId ? await publisher.findExisting(ctx, new Date(pub.createdAt.getTime() - 3600_000)).catch(() => null) : null;
      if (!result) result = await publisher.publish(ctx);

      await prisma.socialPublication.update({
        where: { id: pub.id },
        data: { status: "PUBLISHED", externalId: result.externalId, permalink: result.permalink, publishedAt: new Date(), lastError: null },
      });
      results.push(`${pub.network}: publicado ${result.permalink ?? ""}`);
    } catch (err) {
      const e = parseGraphError(err);
      const attempts = pub.attempts + 1;
      await prisma.socialPublication.update({ where: { id: pub.id }, data: { status: "FAILED", lastError: e.message } });
      results.push(`${pub.network}: erro — ${e.message}`);
      logger.error({ postId, network: pub.network, err: e.message }, "LUMA SOCIAL AI: falha ao publicar");
      if (e.retryable && attempts < MAX_ATTEMPTS && !retryScheduled) {
        retryScheduled = true;
        await enqueuePublish(post.id, post.version, new Date(Date.now() + attempts * 5 * 60_000), attempts);
      }
    }
  }

  const fresh = await prisma.socialPublication.findMany({ where: { postId: post.id, postVersion: post.version } });
  const final = retryScheduled ? null : aggregateStatus(fresh.map((p) => p.status));
  if (final) {
    await prisma.socialPost.update({
      where: { id: post.id },
      data: { status: final, lastError: final === "PUBLISHED" ? null : results.filter((r) => r.includes("erro")).join(" | ") || null },
    });
  } else if (retryScheduled) {
    await prisma.socialPost.update({ where: { id: post.id }, data: { status: "APPROVED", lastError: `Nova tentativa agendada: ${results.join(" | ")}` } });
  }

  if (results.length) {
    await prisma.socialPostRevision.create({
      data: { postId: post.id, version: post.version, action: final === "PUBLISHED" || final === "PARTIALLY_PUBLISHED" ? "PUBLISHED" : "FAILED", note: results.join("\n") },
    });
    await notifyText(`*LUMA SOCIAL AI* — ${post.topic}\n${results.join("\n")}`).catch(() => undefined);
  }
}

// Recupera aprovados sem job (ex.: Redis reiniciado) e destrava tentativas interrompidas
export async function sweepPublications() {
  const stuck = await prisma.socialPublication.updateMany({
    where: { status: "PUBLISHING", updatedAt: { lt: new Date(Date.now() - 20 * 60_000) } },
    data: { status: "FAILED", lastError: "Tentativa interrompida — será verificada antes de nova publicação" },
  });
  if (stuck.count) logger.warn({ count: stuck.count }, "LUMA SOCIAL AI: publicações interrompidas marcadas para verificação");

  const due = await prisma.socialPost.findMany({
    where: { status: { in: ["APPROVED", "PUBLISHING"] }, scheduledAt: { lte: new Date() }, updatedAt: { lt: new Date(Date.now() - 10 * 60_000) } },
    select: { id: true, version: true },
  });
  for (const p of due) await enqueuePublish(p.id, p.version, null, 90);
}

export async function syncInsights() {
  const pubs = await prisma.socialPublication.findMany({
    where: {
      status: "PUBLISHED",
      externalId: { not: null },
      publishedAt: { gte: new Date(Date.now() - 30 * 86400000) },
      OR: [{ insightsAt: null }, { insightsAt: { lt: new Date(Date.now() - 20 * 3600_000) } }],
    },
    include: { account: true, post: { select: { format: true } } },
    take: 50,
  });
  for (const p of pubs) {
    try {
      const data = await PUBLISHERS[p.network].insights(p.externalId!, accountToken(p.account), p.post.format);
      await prisma.socialPublication.update({ where: { id: p.id }, data: { insights: data, insightsAt: new Date() } });
    } catch (err) {
      logger.warn({ id: p.id, err: parseGraphError(err).message }, "LUMA SOCIAL AI: falha ao ler métricas");
    }
  }
}
