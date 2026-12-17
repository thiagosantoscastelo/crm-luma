import { Router } from "express";
import { prisma } from "../../config/prisma";
import { logger } from "../../config/logger";
import { runAutomationsForEvent } from "../../services/automationEngine";
import { returnFromFupsOnAgentReply, handOverToAIOnLeadReply } from "../../services/fupsFlow";
import { getBase64FromMediaMessage } from "../../services/evolution";
import { resolveInstanceByName, InstanceCredentials } from "../../services/whatsappInstances";
import { saveBase64ToUploads } from "../../services/mediaStorage";
import { transcribeAudio } from "../../services/transcription";
import { findOrCreateOpenConversation } from "../../services/conversationHelper";
import { publishEvent } from "../../services/eventBus";
import { MessageType } from "@prisma/client";
import { trackLeadCreated } from "../../services/metaAds";

export const evolutionWebhookRouter = Router();

interface EvolutionMessageData {
  key?: { remoteJid?: string; fromMe?: boolean; id?: string };
  message?: {
    conversation?: string;
    extendedTextMessage?: { text?: string };
    imageMessage?: { caption?: string };
    audioMessage?: Record<string, unknown>;
    documentMessage?: { caption?: string; fileName?: string };
    videoMessage?: { caption?: string };
  };
  pushName?: string;
  messageType?: string;
}

const MEDIA_FIELD_TO_TYPE: { field: keyof NonNullable<EvolutionMessageData["message"]>; type: MessageType }[] = [
  { field: "imageMessage", type: "IMAGE" },
  { field: "audioMessage", type: "AUDIO" },
  { field: "documentMessage", type: "DOCUMENT" },
  { field: "videoMessage", type: "VIDEO" },
];

function extractText(data: EvolutionMessageData): string {
  return (
    data.message?.conversation ??
    data.message?.extendedTextMessage?.text ??
    data.message?.imageMessage?.caption ??
    data.message?.documentMessage?.caption ??
    data.message?.videoMessage?.caption ??
    ""
  );
}

function detectMediaType(data: EvolutionMessageData): MessageType | null {
  for (const { field, type } of MEDIA_FIELD_TO_TYPE) {
    if (data.message?.[field]) return type;
  }
  return null;
}

function extractPhone(remoteJid: string | undefined): string | null {
  if (!remoteJid) return null;
  const [id] = remoteJid.split("@");
  if (!id || remoteJid.includes("@g.us")) return null; // ignora grupos
  return id;
}

async function resolveInboundMedia(
  instance: InstanceCredentials | null,
  data: EvolutionMessageData
): Promise<{ type: MessageType; mediaUrl: string | null; transcript?: string } | null> {
  const mediaType = detectMediaType(data);
  if (!mediaType || !data.key?.id || !data.key?.remoteJid || !instance) return mediaType ? { type: mediaType, mediaUrl: null } : null;

  const media = await getBase64FromMediaMessage(instance, data.key.id, data.key.remoteJid);
  if (!media) {
    // Nao foi possivel obter a midia (API antiga, midia expirada, etc) - registra a mensagem mesmo assim, sem anexo.
    return { type: mediaType, mediaUrl: null };
  }

  const fileName = data.message?.documentMessage?.fileName;
  const saved = saveBase64ToUploads(media.base64, media.mimetype, fileName);

  let transcript: string | undefined;
  if (mediaType === "AUDIO") {
    transcript = (await transcribeAudio(Buffer.from(media.base64, "base64"), media.mimetype, saved.fileName)) ?? undefined;
  }

  return { type: mediaType, mediaUrl: saved.relativeUrl, transcript };
}

const OWN_MESSAGE_SETTLE_MS = 4000; // tempo para o CRM gravar o id das mensagens que ele mesmo enviou
const OWN_MESSAGE_MATCH_WINDOW_MS = 2 * 60_000;

/**
 * Mensagem enviada pelo proprio numero (fromMe): respostas digitadas no app do WhatsApp.
 * As que o CRM envia tambem voltam por aqui, entao so registra o que ainda nao existe.
 */
async function handleOwnMessage(instanceName: string | undefined, data: EvolutionMessageData, phone: string) {
  const evolutionId = data.key?.id;
  await new Promise((r) => setTimeout(r, OWN_MESSAGE_SETTLE_MS));
  if (evolutionId && (await prisma.message.findFirst({ where: { evolutionMessageId: evolutionId }, select: { id: true } }))) return;

  const client = await prisma.client.findUnique({ where: { phone } });
  const text = extractText(data);
  if (client) {
    // Enviada pelo CRM sem o id ter sido gravado: casa pelo conteudo recente e anota o id
    const recent = await prisma.message.findFirst({
      where: {
        direction: "OUTBOUND",
        evolutionMessageId: null,
        createdAt: { gte: new Date(Date.now() - OWN_MESSAGE_MATCH_WINDOW_MS) },
        conversation: { clientId: client.id },
        ...(text ? { content: text } : {}),
      },
      orderBy: { createdAt: "desc" },
      select: { id: true },
    });
    if (recent) {
      if (evolutionId) await prisma.message.update({ where: { id: recent.id }, data: { evolutionMessageId: evolutionId } });
      return;
    }
  }

  const instance = instanceName ? await resolveInstanceByName(instanceName) : null;
  const media = await resolveInboundMedia(instance, data);
  if (!text && !media) return; // reacoes, protocolos e afins

  const owner = client ?? (await prisma.client.create({ data: { name: phone, phone } }));
  const { conversation } = await findOrCreateOpenConversation(owner.id, phone, instance?.instanceId ?? null);

  const message = await prisma.message.create({
    data: {
      conversationId: conversation.id,
      direction: "OUTBOUND",
      type: media?.type ?? "TEXT",
      content: text || media?.transcript || "",
      mediaUrl: media?.mediaUrl,
      status: "SENT",
      sender: "HUMAN",
      evolutionMessageId: evolutionId,
      instanceId: instance?.instanceId ?? undefined,
    },
  });

  await prisma.conversation.update({ where: { id: conversation.id }, data: { lastMessageAt: new Date() } });
  await publishEvent({ type: "message", conversationId: conversation.id, message });

  // Atendente respondeu pelo app do WhatsApp: card sai de FUPs e volta para "Novo Lead".
  await returnFromFupsOnAgentReply(owner.id);
}

async function handleInboundMessage(instanceName: string | undefined, data: EvolutionMessageData) {
  const phone = extractPhone(data.key?.remoteJid);
  if (!phone) return;
  if (data.key?.fromMe) {
    // Em segundo plano: a espera para deduplicar nao pode segurar a resposta do webhook
    handleOwnMessage(instanceName, data, phone).catch((err) => logger.error({ err }, "Erro ao registrar mensagem enviada pelo app do WhatsApp"));
    return;
  }

  const instance = instanceName ? await resolveInstanceByName(instanceName) : null;
  const text = extractText(data);
  const media = await resolveInboundMedia(instance, data);

  let client = await prisma.client.findUnique({ where: { phone } });
  if (!client) {
    client = await prisma.client.create({
      data: { name: data.pushName || phone, phone },
    });
    trackLeadCreated(client.id, client.createdAt);
  }

  const { conversation, wasCreated: isNewConversation } = await findOrCreateOpenConversation(
    client.id,
    phone,
    instance?.instanceId ?? null
  );

  const message = await prisma.message.create({
    data: {
      conversationId: conversation.id,
      direction: "INBOUND",
      type: media?.type ?? "TEXT",
      content: text || media?.transcript || "",
      mediaUrl: media?.mediaUrl,
      status: "DELIVERED",
      sender: "HUMAN",
      evolutionMessageId: data.key?.id,
      instanceId: instance?.instanceId ?? undefined,
    },
  });

  await prisma.conversation.update({
    where: { id: conversation.id },
    data: { lastMessageAt: new Date(), unreadCount: { increment: 1 }, status: "ABERTA" },
  });

  await publishEvent({ type: "message", conversationId: conversation.id, message });

  // Respondeu um follow-up: o fluxo para e a IA assume (antes das automacoes, que disparam a IA)
  await handOverToAIOnLeadReply(client.id, conversation.id);

  if (isNewConversation) {
    await runAutomationsForEvent({ trigger: "new_conversation", clientId: client.id, conversationId: conversation.id });
  }

  await runAutomationsForEvent({
    trigger: "message_received",
    clientId: client.id,
    conversationId: conversation.id,
    messageContent: text,
  });
}

async function handleMessageStatusUpdate(data: { key?: { id?: string }; status?: string }) {
  if (!data.key?.id) return;
  const statusMap: Record<string, string> = {
    DELIVERY_ACK: "DELIVERED",
    READ: "READ",
    SERVER_ACK: "SENT",
  };
  const status = statusMap[data.status ?? ""] ?? undefined;
  if (!status) return;

  await prisma.message.updateMany({
    where: { evolutionMessageId: data.key.id },
    data: { status: status as any },
  });
}

evolutionWebhookRouter.post("/", async (req, res) => {
  const body = req.body ?? {};
  const event = String(body.event ?? "").toLowerCase();

  try {
    const instanceName: string | undefined = typeof body.instance === "string" ? body.instance : undefined;

    if (event.includes("messages.upsert") || event.includes("messages_upsert")) {
      const dataList = Array.isArray(body.data) ? body.data : [body.data];
      for (const item of dataList) {
        if (item) await handleInboundMessage(instanceName, item);
      }
    } else if (event.includes("messages.update") || event.includes("messages_update")) {
      const dataList = Array.isArray(body.data) ? body.data : [body.data];
      for (const item of dataList) {
        if (item) await handleMessageStatusUpdate(item);
      }
    } else if (event.includes("connection.update") || event.includes("connection_update")) {
      logger.info({ data: body.data }, "Evolution API: atualizacao de conexao");
    } else {
      logger.debug({ event }, "Evolution API: evento nao tratado");
    }

    res.status(200).json({ received: true });
  } catch (err) {
    logger.error({ err, body }, "Erro ao processar webhook da Evolution API");
    res.status(200).json({ received: true, error: "processing_failed" });
  }
});
