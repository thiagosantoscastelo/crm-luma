// Decisoes humanas e edicoes. Invariante: a aprovacao vale para UMA versao; qualquer mudanca de
// conteudo cria nova versao e exige nova aprovacao.
import { Prisma, SocialNetwork } from "@prisma/client";
import { prisma } from "../../config/prisma";
import { AppError } from "../../middlewares/errorHandler";
import { socialAiQueue } from "../../workers/queues";
import { canDecide, checkPublishable } from "./approvalGate";
import { normalizeHashtags } from "./editorial";
import { contentHash, renderMedia, snapshotOf } from "./creator";
import { enqueuePublish } from "./publishing";
import { notifyApprovalRequest } from "./notifier";

async function loadPost(id: string) {
  const post = await prisma.socialPost.findUnique({ where: { id }, include: { media: true } });
  if (!post) throw new AppError("Publicação não encontrada", 404);
  return post;
}

export async function approvePost(id: string, userId: string, input: { version: number; confirm: true; publishNow?: boolean; scheduledAt?: Date | null }) {
  const post = await loadPost(id);
  if (!canDecide(post.status)) throw new AppError(`Esta publicação está em "${post.status}" e não pode ser aprovada agora`, 409);
  if (input.version !== post.version) throw new AppError("O conteúdo foi alterado enquanto você revisava. Recarregue e revise a versão atual.", 409);

  const accounts = await prisma.socialAccount.findMany({ where: { active: true, network: { in: post.networks } } });
  const missing = post.networks.filter((n) => !accounts.some((a) => a.network === n));
  if (missing.length) throw new AppError(`Nenhuma conta ativa conectada para: ${missing.join(", ")}`, 422);

  const scheduledAt = input.publishNow ? new Date() : input.scheduledAt ?? post.scheduledAt;
  const when = !scheduledAt || scheduledAt.getTime() < Date.now() ? new Date() : scheduledAt;

  // Mesma verificacao que o worker fara — falha cedo com mensagem clara para o aprovador
  const gate = checkPublishable({ ...post, status: "APPROVED", approvedById: userId, approvedAt: new Date(), approvedVersion: post.version }, post.media);
  if (!gate.ok) throw new AppError(gate.reason, 422);

  await prisma.$transaction(async (tx) => {
    const res = await tx.socialPost.updateMany({
      where: { id, version: input.version, status: "PENDING_APPROVAL" },
      data: { status: "APPROVED", approvedById: userId, approvedAt: new Date(), approvedVersion: post.version, scheduledAt: when, lastError: null },
    });
    if (res.count === 0) throw new AppError("A publicação mudou de estado. Recarregue a página.", 409);
    for (const account of accounts) {
      await tx.socialPublication.upsert({
        where: { idempotencyKey: `${id}:${account.id}:v${post.version}` },
        create: { postId: id, accountId: account.id, network: account.network, postVersion: post.version, idempotencyKey: `${id}:${account.id}:v${post.version}` },
        update: {},
      });
    }
    await tx.socialPostRevision.create({
      data: { postId: id, version: post.version, action: "APPROVED", userId, note: `Aprovado para ${when.toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" })}` },
    });
  });

  await enqueuePublish(id, post.version, when);
  return prisma.socialPost.findUnique({ where: { id } });
}

export async function requestChanges(id: string, userId: string, input: { version: number; feedback: string; imageStyle?: string | null }) {
  const post = await loadPost(id);
  if (!canDecide(post.status) && post.status !== "FAILED") throw new AppError("Esta publicação não está aguardando decisão", 409);
  if (input.version !== post.version) throw new AppError("O conteúdo foi alterado enquanto você revisava. Recarregue a página.", 409);
  const styleChanged = input.imageStyle !== undefined && input.imageStyle !== post.imageStyle;
  await prisma.socialPost.update({ where: { id }, data: { status: "CHANGES_REQUESTED", pendingFeedback: input.feedback, ...(styleChanged ? { imageStyle: input.imageStyle } : {}) } });
  await prisma.socialPostRevision.create({ data: { postId: id, version: post.version, action: "CHANGES_REQUESTED", userId, note: input.feedback } });
  await socialAiQueue.add("generate", { postId: id, feedback: input.feedback, newImage: styleChanged }, { jobId: `generate-${id}-v${post.version}-fb`, removeOnComplete: true });
}

export async function rejectPost(id: string, userId: string, input: { version: number; reason?: string }) {
  const post = await loadPost(id);
  if (["PUBLISHED", "PUBLISHING", "PARTIALLY_PUBLISHED"].includes(post.status)) throw new AppError("Publicação já enviada à rede social", 409);
  await prisma.socialPost.update({
    where: { id },
    data: { status: "REJECTED", rejectedReason: input.reason ?? null, approvedById: null, approvedAt: null, approvedVersion: null },
  });
  await prisma.socialPublication.updateMany({ where: { postId: id, status: { in: ["PENDING", "FAILED"] } }, data: { status: "SKIPPED", lastError: "Reprovado" } });
  await prisma.socialPostRevision.create({ data: { postId: id, version: post.version, action: "REJECTED", userId, note: input.reason ?? null } });
}

// Volta um aprovado (ainda nao publicado) para analise, cancelando a publicacao agendada
export async function revokeApproval(id: string, userId: string) {
  const post = await loadPost(id);
  if (post.status !== "APPROVED") throw new AppError("Somente publicações aprovadas e ainda não publicadas podem voltar para análise", 409);
  await prisma.socialPost.update({ where: { id }, data: { status: "PENDING_APPROVAL", approvedById: null, approvedAt: null, approvedVersion: null } });
  await prisma.socialPublication.updateMany({ where: { postId: id, status: { in: ["PENDING", "FAILED"] } }, data: { status: "SKIPPED", lastError: "Aprovação revogada" } });
  await prisma.socialPostRevision.create({ data: { postId: id, version: post.version, action: "EDITED", userId, note: "Aprovação revogada" } });
}

export interface ManualEdit {
  caption?: string;
  cta?: string;
  hashtags?: string[];
  overlayTexts?: Array<{ headline: string; body?: string }>;
  scheduledAt?: Date | null;
  networks?: SocialNetwork[];
  topic?: string;
}

/** Edicao manual pelo humano: gera nova versao (copiando/re-renderizando midia) e volta para aprovacao. */
export async function editPost(id: string, userId: string, edit: ManualEdit) {
  const post = await loadPost(id);
  if (["PUBLISHED", "PUBLISHING", "PARTIALLY_PUBLISHED", "GENERATING"].includes(post.status)) throw new AppError("Não é possível editar neste estado", 409);

  // Pauta ainda nao produzida: so ajusta o planejamento
  if (post.status === "PLANNED") {
    const updated = await prisma.socialPost.update({
      where: { id },
      data: { ...(edit.topic ? { topic: edit.topic } : {}), ...(edit.scheduledAt !== undefined ? { scheduledAt: edit.scheduledAt } : {}), ...(edit.networks ? { networks: edit.networks } : {}) },
    });
    await prisma.socialPostRevision.create({ data: { postId: id, version: post.version, action: "EDITED", userId, note: "Pauta ajustada", snapshot: await snapshotOf(updated) } });
    return updated;
  }

  const newVersion = post.version + 1;
  const textsChanged = edit.overlayTexts && JSON.stringify(edit.overlayTexts) !== JSON.stringify(post.overlayTexts);
  const current = post.media.filter((m) => m.version === post.version);

  if (textsChanged) {
    const baseRow = current.find((m) => m.kind === "BASE");
    let base: Buffer | null = null;
    if (baseRow) {
      const fs = await import("node:fs");
      const path = await import("node:path");
      const { UPLOADS_DIR } = await import("../mediaStorage");
      const file = path.join(UPLOADS_DIR, path.basename(baseRow.url));
      base = fs.existsSync(file) ? fs.readFileSync(file) : null;
    }
    await renderMedia(post, newVersion, edit.overlayTexts!, base);
    // Video anexado continua valendo
    for (const m of current.filter((m) => m.kind === "VIDEO")) {
      await prisma.socialPostMedia.create({ data: { postId: id, version: newVersion, position: m.position, kind: m.kind, url: m.url, mimeType: m.mimeType, width: m.width, height: m.height, source: m.source } });
    }
  } else {
    for (const m of current) {
      await prisma.socialPostMedia.create({ data: { postId: id, version: newVersion, position: m.position, kind: m.kind, url: m.url, mimeType: m.mimeType, width: m.width, height: m.height, source: m.source } });
    }
  }

  const caption = edit.caption ?? post.caption ?? "";
  const overlay = (edit.overlayTexts ?? post.overlayTexts) as Array<{ headline: string; body?: string }>;
  const wasApproved = post.status === "APPROVED";
  const updated = await prisma.socialPost.update({
    where: { id },
    data: {
      version: newVersion,
      status: "PENDING_APPROVAL",
      caption,
      ...(edit.cta !== undefined ? { cta: edit.cta } : {}),
      ...(edit.hashtags ? { hashtags: normalizeHashtags(edit.hashtags, 15) } : {}),
      ...(edit.overlayTexts ? { overlayTexts: edit.overlayTexts as unknown as Prisma.InputJsonValue } : {}),
      ...(edit.scheduledAt !== undefined ? { scheduledAt: edit.scheduledAt } : {}),
      ...(edit.networks ? { networks: edit.networks } : {}),
      contentHash: contentHash(caption, overlay),
      approvedById: null,
      approvedAt: null,
      approvedVersion: null,
    },
  });
  if (wasApproved) {
    await prisma.socialPublication.updateMany({ where: { postId: id, status: { in: ["PENDING", "FAILED"] } }, data: { status: "SKIPPED", lastError: "Conteúdo editado após aprovação" } });
  }
  await prisma.socialPostRevision.create({
    data: { postId: id, version: newVersion, action: "EDITED", userId, note: wasApproved ? "Editado após aprovação — requer nova aprovação" : "Editado manualmente", snapshot: await snapshotOf(updated) },
  });
  return updated;
}

/** Anexa video (Reels) ou imagem enviada pela equipe — cria nova versao. */
export async function attachMedia(id: string, userId: string, file: { relativeUrl: string; mimeType: string; replaceImages: boolean }) {
  const post = await loadPost(id);
  if (!["PENDING_APPROVAL", "APPROVED", "FAILED"].includes(post.status)) throw new AppError("Não é possível anexar mídia neste estado", 409);
  const isVideo = file.mimeType.startsWith("video/");
  const newVersion = post.version + 1;
  const current = post.media.filter((m) => m.version === post.version);

  for (const m of current) {
    if (isVideo && m.kind === "VIDEO") continue; // substitui video anterior
    if (!isVideo && file.replaceImages && m.kind === "IMAGE") continue;
    await prisma.socialPostMedia.create({ data: { postId: id, version: newVersion, position: m.position, kind: m.kind, url: m.url, mimeType: m.mimeType, width: m.width, height: m.height, source: m.source } });
  }
  const position = isVideo ? 0 : file.replaceImages ? 0 : current.filter((m) => m.kind === "IMAGE").length;
  await prisma.socialPostMedia.create({ data: { postId: id, version: newVersion, position, kind: isVideo ? "VIDEO" : "IMAGE", url: file.relativeUrl, mimeType: file.mimeType, source: "UPLOAD" } });

  const notes = ((post.reviewNotes as Array<{ severity: string; message: string }>) ?? []).filter((n) => !(isVideo && n.message.startsWith("Reels:")));
  if (post.status === "APPROVED") {
    await prisma.socialPublication.updateMany({ where: { postId: id, status: { in: ["PENDING", "FAILED"] } }, data: { status: "SKIPPED", lastError: "Mídia alterada após aprovação" } });
  }
  await prisma.socialPost.update({
    where: { id },
    data: { version: newVersion, status: "PENDING_APPROVAL", approvedById: null, approvedAt: null, approvedVersion: null, reviewNotes: notes as unknown as Prisma.InputJsonValue },
  });
  await prisma.socialPostRevision.create({ data: { postId: id, version: newVersion, action: "EDITED", userId, note: isVideo ? "Vídeo anexado" : "Imagem anexada" } });
}

export async function resendNotification(id: string) {
  const post = await loadPost(id);
  if (post.status !== "PENDING_APPROVAL") throw new AppError("Somente publicações aguardando aprovação", 409);
  await notifyApprovalRequest(id);
}

export async function retryFailedPublication(id: string, userId: string) {
  const post = await loadPost(id);
  if (!["FAILED", "PARTIALLY_PUBLISHED"].includes(post.status) || post.approvedVersion !== post.version || !post.approvedById) {
    throw new AppError("Só é possível tentar de novo publicações aprovadas que falharam. Para falhas de criação, use 'Recriar'.", 409);
  }
  await prisma.socialPost.update({ where: { id }, data: { status: post.status === "FAILED" ? "APPROVED" : post.status, lastError: null } });
  await prisma.socialPostRevision.create({ data: { postId: id, version: post.version, action: "EDITED", userId, note: "Nova tentativa de publicação solicitada" } });
  await enqueuePublish(id, post.version, null, Date.now());
}
