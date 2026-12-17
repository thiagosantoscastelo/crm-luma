// ETAPA 3 — SOLICITACAO DE APROVACAO.
// Aviso por WhatsApp (Evolution API) com previa + painel do CRM. A decisao e tomada SOMENTE no painel,
// por um ADMIN autenticado: respostas pelo WhatsApp nao publicam nada.
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../../config/prisma";
import { env } from "../../config/env";
import { logger } from "../../config/logger";
import { UPLOADS_DIR } from "../mediaStorage";
import { sendMediaMessage, sendTextMessage } from "../evolution";
import { resolveInstanceByPurpose } from "../whatsappInstances";
import { getSocialSettings } from "./context";
import { FORMAT_SPECS, buildFinalCaption } from "./editorial";

export function panelUrl(postId?: string) {
  const base = (process.env.PANEL_URL || env.corsOrigin[0] || "").replace(/\/$/, "");
  return `${base}/social-ai${postId ? `?post=${postId}` : ""}`;
}

export async function notifyApprovalRequest(postId: string): Promise<void> {
  const settings = await getSocialSettings();
  const post = await prisma.socialPost.findUniqueOrThrow({
    where: { id: postId },
    include: { media: true },
  });

  if (settings.notifyWhatsApp && settings.approverPhone) {
    const instance = await resolveInstanceByPurpose("ATENDIMENTO");
    if (!instance) {
      logger.warn("LUMA SOCIAL AI: nenhuma instância de WhatsApp para avisar o aprovador");
    } else {
      const when = post.scheduledAt ? post.scheduledAt.toLocaleString("pt-BR", { timeZone: settings.timezone }) : "a definir";
      const blocking = ((post.reviewNotes as Array<{ severity: string; message: string }>) ?? []).filter((n) => n.severity === "bloqueante");
      const caption = buildFinalCaption(post.caption ?? "", post.cta, post.hashtags);
      const text = [
        `*LUMA SOCIAL AI — publicação aguardando sua aprovação* (v${post.version})`,
        ``,
        `*Rede:* ${post.networks.join(" + ")} · *Formato:* ${FORMAT_SPECS[post.format].label}`,
        `*Data/horário sugeridos:* ${when}`,
        `*Assunto:* ${post.topic}`,
        `*Por quê:* ${post.rationale ?? "-"}`,
        blocking.length ? `\n⚠️ *Pendências:* ${blocking.map((b) => b.message).join(" | ")}` : "",
        ``,
        `*Legenda:*`,
        caption.slice(0, 2500),
        ``,
        `Para *APROVAR E PUBLICAR*, *SOLICITAR ALTERAÇÕES* ou *REPROVAR*, acesse:`,
        panelUrl(post.id),
        ``,
        `_Nada será publicado sem a sua aprovação no painel. Respostas por aqui não publicam._`,
      ]
        .filter((l) => l !== "")
        .join("\n");

      const cover = post.media.filter((m) => m.version === post.version && m.kind === "IMAGE").sort((a, b) => a.position - b.position)[0];
      const file = cover ? path.join(UPLOADS_DIR, path.basename(cover.url)) : null;
      const result =
        file && fs.existsSync(file)
          ? await sendMediaMessage(instance, settings.approverPhone, fs.readFileSync(file).toString("base64"), "image", "previa.jpg", text, "image/jpeg")
          : await sendTextMessage(instance, settings.approverPhone, text);
      if (!result.success) logger.warn({ error: result.errorMessage }, "LUMA SOCIAL AI: aviso de aprovação não enviado");
    }
  }

  await prisma.socialPost.update({ where: { id: postId }, data: { notifiedAt: new Date() } });
  await prisma.socialPostRevision.create({ data: { postId, version: post.version, action: "NOTIFIED", note: settings.approverPhone ? "Aviso enviado" : "Disponível no painel" } });
}

export async function notifyText(text: string): Promise<void> {
  const settings = await getSocialSettings();
  if (!settings.notifyWhatsApp || !settings.approverPhone) return;
  const instance = await resolveInstanceByPurpose("ATENDIMENTO");
  if (instance) await sendTextMessage(instance, settings.approverPhone, text);
}
