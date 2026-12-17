import fs from "node:fs";
import path from "node:path";
import { prisma } from "../config/prisma";
import { logger } from "../config/logger";
import { sendTextMessage, sendMediaMessage, mediaTypeFromMimetype, SendTextResult } from "./evolution";
import { resolveInstanceById } from "./whatsappInstances";
import { generateAIReply, resolveActiveAISettings, ChatMessage, ContentPart, KnowledgeCandidate, SendableFileCandidate } from "./aiProvider";
import { searchRelevantChunks } from "./knowledgeBase";
import { UPLOADS_DIR, fixUploadedFileName } from "./mediaStorage";
import { publishEvent } from "./eventBus";
import { trackFunnelStageChanged } from "./metaAds";
import { reconcileAttachments } from "./fileMatching";
import { env } from "../config/env";
import { getFupsStageId } from "./funnelStages";
import { loadPlanContext, applyLeadPlanChoice } from "./leadPlanInterestStore";

const IMAGE_MIME_BY_EXT: Record<string, string> = { png: "image/png", webp: "image/webp", gif: "image/gif", jpg: "image/jpeg", jpeg: "image/jpeg" };

function buildMessageContent(
  m: { type: string; content: string; mediaUrl: string | null; direction: string },
  sentFileNames: Map<string, string>
): string | ContentPart[] {
  // Arquivo que a equipe/IA enviou: a IA so precisa saber o que foi enviado (a API nao aceita imagem na fala do assistente).
  if (m.direction === "OUTBOUND" && m.mediaUrl) {
    const name = sentFileNames.get(m.mediaUrl) ?? m.type.toLowerCase();
    return [m.content, `[Arquivo enviado ao cliente: ${name}]`].filter(Boolean).join("\n");
  }
  if (m.type === "IMAGE" && m.mediaUrl) {
    try {
      const filePath = path.join(UPLOADS_DIR, path.basename(m.mediaUrl));
      const buffer = fs.readFileSync(filePath);
      const ext = path.extname(filePath).slice(1).toLowerCase();
      const parts: ContentPart[] = [{ type: "image", base64: buffer.toString("base64"), mimeType: IMAGE_MIME_BY_EXT[ext] ?? "image/jpeg" }];
      if (m.content) parts.push({ type: "text", text: m.content });
      return parts;
    } catch (err) {
      logger.warn({ err, mediaUrl: m.mediaUrl }, "Falha ao ler imagem para enviar a IA — usando so o texto");
      return m.content || "[imagem]";
    }
  }
  return m.content;
}

export type AutomationTrigger =
  | "new_conversation"
  | "message_received"
  | "funnel_stage_changed"
  | "tag_applied";

export interface AutomationEvent {
  trigger: AutomationTrigger;
  clientId: string;
  conversationId?: string;
  messageContent?: string;
  funnelStageId?: string;
  tagId?: string;
}

export interface Condition {
  field: string;
  operator: "equals" | "not_equals" | "contains" | "not_contains";
  value: string;
}

interface ActionSendMessage {
  type: "send_message";
  content: string;
}
interface ActionApplyTag {
  type: "apply_tag";
  tagId: string;
}
interface ActionMoveFunnelStage {
  type: "move_funnel_stage";
  funnelStageId: string;
}
interface ActionAssignUser {
  type: "assign_user";
  userId: string;
}
interface ActionTriggerAI {
  type: "trigger_ai";
}
interface ActionNotifyInternal {
  type: "notify_internal";
  message: string;
}
interface ActionRemoveTag {
  type: "remove_tag";
  tagId: string;
}
interface ActionPauseAI {
  type: "pause_ai";
}
interface ActionResumeAI {
  type: "resume_ai";
}
interface ActionPauseFollowups {
  type: "pause_followups";
}
interface ActionResumeFollowups {
  type: "resume_followups";
}
interface ActionStartFollowup {
  type: "start_followup";
  followUpId: string;
}

type Action =
  | ActionSendMessage
  | ActionApplyTag
  | ActionMoveFunnelStage
  | ActionAssignUser
  | ActionTriggerAI
  | ActionNotifyInternal
  | ActionRemoveTag
  | ActionPauseAI
  | ActionResumeAI
  | ActionPauseFollowups
  | ActionResumeFollowups
  | ActionStartFollowup;

function getFieldValue(field: string, event: AutomationEvent, client: { name: string; phone: string; funnelStageId: string | null }): string {
  switch (field) {
    case "message.content":
      return event.messageContent ?? "";
    case "client.name":
      return client.name;
    case "client.phone":
      return client.phone;
    case "client.funnelStageId":
      return client.funnelStageId ?? "";
    case "tag.id":
      return event.tagId ?? "";
    default:
      return "";
  }
}

export function evaluateConditions(conditions: Condition[], event: AutomationEvent, client: { name: string; phone: string; funnelStageId: string | null }): boolean {
  return conditions.every((condition) => {
    const value = getFieldValue(condition.field, event, client).toLowerCase();
    const target = condition.value.toLowerCase();
    switch (condition.operator) {
      case "equals":
        return value === target;
      case "not_equals":
        return value !== target;
      case "contains":
        return value.includes(target);
      case "not_contains":
        return !value.includes(target);
      default:
        return false;
    }
  });
}

async function executeAction(action: Action, event: AutomationEvent) {
  switch (action.type) {
    case "send_message": {
      const client = await prisma.client.findUnique({ where: { id: event.clientId } });
      if (!client) return;
      const conversationForInstance = event.conversationId
        ? await prisma.conversation.findUnique({ where: { id: event.conversationId }, select: { instanceId: true } })
        : null;
      const instance = await resolveInstanceById(conversationForInstance?.instanceId ?? null);
      const result: SendTextResult = instance
        ? await sendTextMessage(instance, client.phone, action.content)
        : { success: false, errorMessage: "Evolution API nao configurada" };
      if (event.conversationId) {
        const sentMessage = await prisma.message.create({
          data: {
            conversationId: event.conversationId,
            direction: "OUTBOUND",
            type: "TEXT",
            content: action.content,
            status: result.success ? "SENT" : "FAILED",
            sender: "AUTOMATION",
            evolutionMessageId: result.evolutionMessageId,
            errorMessage: result.errorMessage,
            instanceId: instance?.instanceId ?? undefined,
          },
        });
        await prisma.conversation.update({ where: { id: event.conversationId }, data: { lastMessageAt: new Date() } });
        await publishEvent({ type: "message", conversationId: event.conversationId, message: sentMessage });
      }
      break;
    }
    case "apply_tag":
      await prisma.clientTag.upsert({
        where: { clientId_tagId: { clientId: event.clientId, tagId: action.tagId } },
        create: { clientId: event.clientId, tagId: action.tagId },
        update: {},
      });
      break;
    case "remove_tag":
      await prisma.clientTag.deleteMany({ where: { clientId: event.clientId, tagId: action.tagId } });
      break;
    case "move_funnel_stage":
      await prisma.client.update({ where: { id: event.clientId }, data: { funnelStageId: action.funnelStageId } });
      trackFunnelStageChanged([event.clientId], action.funnelStageId);
      break;
    case "assign_user":
      await prisma.client.update({ where: { id: event.clientId }, data: { assignedUserId: action.userId } });
      if (event.conversationId) {
        await prisma.conversation.update({ where: { id: event.conversationId }, data: { assignedUserId: action.userId } });
      }
      break;
    case "pause_ai":
      if (event.conversationId) await prisma.conversation.update({ where: { id: event.conversationId }, data: { aiEnabled: false } });
      break;
    case "resume_ai":
      if (event.conversationId) await prisma.conversation.update({ where: { id: event.conversationId }, data: { aiEnabled: true } });
      break;
    case "pause_followups":
      await prisma.followUpRun.updateMany({ where: { clientId: event.clientId, status: "RUNNING" }, data: { status: "PAUSED" } });
      break;
    case "resume_followups":
      await prisma.followUpRun.updateMany({ where: { clientId: event.clientId, status: "PAUSED" }, data: { status: "RUNNING" } });
      break;
    case "start_followup": {
      const followUp = await prisma.followUp.findUnique({ where: { id: action.followUpId } });
      if (!followUp) return;
      const lead = await prisma.client.findUnique({ where: { id: event.clientId }, select: { createdAt: true, funnelStageId: true } });
      if (!lead || lead.createdAt < env.followUpLeadsSince) return; // lead antigo: nao recebe follow-up
      if (lead.funnelStageId !== (await getFupsStageId())) return; // follow-up so roda na etapa FUPs
      const existing = await prisma.followUpRun.findFirst({
        where: { followUpId: action.followUpId, clientId: event.clientId, status: { in: ["RUNNING", "PAUSED"] } },
      });
      if (existing) return; // ja tem uma rodando/pausada pra esse cliente, nao duplica
      await prisma.followUpRun.create({
        data: {
          followUpId: action.followUpId,
          clientId: event.clientId,
          conversationId: event.conversationId,
          currentStep: 0,
          status: "RUNNING",
          nextRunAt: new Date(),
        },
      });
      break;
    }
    case "trigger_ai": {
      if (!event.conversationId) return;
      const conversation = await prisma.conversation.findUnique({ where: { id: event.conversationId } });
      if (!conversation?.aiEnabled) return;

      const settings = await resolveActiveAISettings(conversation.instanceId);
      if (!settings) {
        logger.warn({ conversationId: event.conversationId, instanceId: conversation.instanceId }, "trigger_ai sem IA ativa para a instancia");
        return;
      }

      // Busca por clientId (nao por conversationId) para o contexto sobreviver a reaberturas de conversa
      // (ex: apos uma conversa RESOLVIDA, um follow-up ou nova mensagem cria uma Conversation nova).
      const history = await prisma.message.findMany({
        where: { conversation: { clientId: event.clientId } },
        orderBy: { createdAt: "asc" },
        take: 60,
      });
      const sentMediaUrls = history.filter((m) => m.direction === "OUTBOUND" && m.mediaUrl).map((m) => m.mediaUrl!);
      const sentFiles = sentMediaUrls.length
        ? await prisma.aISendableFile.findMany({ where: { fileUrl: { in: sentMediaUrls } }, select: { fileUrl: true, fileName: true } })
        : [];
      const sentFileNames = new Map(sentFiles.map((f) => [f.fileUrl, f.fileName]));
      const chatHistory: ChatMessage[] = history.map((m) => ({
        role: (m.direction === "INBOUND" ? "user" : "assistant") as "user" | "assistant",
        content: buildMessageContent(m, sentFileNames),
      }));

      const lastInbound = [...history].reverse().find((m) => m.direction === "INBOUND");
      const { knowledgeContext, sendableFiles } = await buildAIContext(settings.id, lastInbound?.content);

      const planContext = await loadPlanContext(event.clientId);
      const reply = await generateAIReply(settings, chatHistory, knowledgeContext, sendableFiles, planContext);
      if (!reply) return;
      // Lead disse qual plano quer (ou trocou): marca no cadastro antes de enviar a resposta.
      await applyLeadPlanChoice(event.clientId, event.conversationId, reply.chosenPlanId, planContext);
      reply.attachDocumentIds = reconcileAttachments(reply.attachDocumentIds, lastInbound?.content, sendableFiles);
      const client = await prisma.client.findUnique({ where: { id: event.clientId } });
      if (!client) return;
      const instance = await resolveInstanceById(conversation.instanceId);

      const docs = reply.attachDocumentIds.length
        ? (await prisma.aISendableFile.findMany({ where: { id: { in: reply.attachDocumentIds }, active: true } })).sort(
            (a, b) => reply.attachDocumentIds.indexOf(a.id) - reply.attachDocumentIds.indexOf(b.id)
          )
        : [];

      // O texto vai como legenda do primeiro arquivo (audio nao tem legenda: ai o texto vai antes, separado).
      const captionOnFirst = docs.length > 0 && mediaTypeFromMimetype(docs[0].mimeType) !== "audio";
      const outgoing: Array<{ doc?: (typeof docs)[number]; text: string }> = [];
      if (!captionOnFirst) outgoing.push({ text: reply.text });
      docs.forEach((doc, i) => outgoing.push({ doc, text: i === 0 && captionOnFirst ? reply.text : "" }));

      for (const item of outgoing) {
        let result: SendTextResult;
        let messageType: "TEXT" | "IMAGE" | "AUDIO" | "DOCUMENT" | "VIDEO" = "TEXT";
        let mediaUrl: string | undefined;

        if (!instance) {
          result = { success: false, errorMessage: "Evolution API nao configurada" };
        } else if (item.doc) {
          const mediatype = mediaTypeFromMimetype(item.doc.mimeType);
          try {
            const buffer = fs.readFileSync(path.join(UPLOADS_DIR, path.basename(item.doc.fileUrl)));
            result = await sendMediaMessage(
              instance,
              client.phone,
              buffer.toString("base64"),
              mediatype,
              fixUploadedFileName(item.doc.fileName),
              item.text || undefined,
              item.doc.mimeType
            );
          } catch (err) {
            logger.error({ err, fileUrl: item.doc.fileUrl }, "Arquivo da IA nao encontrado para envio");
            result = { success: false, errorMessage: "Arquivo nao encontrado no servidor" };
          }
          messageType = mediatype === "image" ? "IMAGE" : mediatype === "audio" ? "AUDIO" : mediatype === "video" ? "VIDEO" : "DOCUMENT";
          mediaUrl = item.doc.fileUrl;
        } else {
          result = await sendTextMessage(instance, client.phone, item.text);
        }

        const aiMessage = await prisma.message.create({
          data: {
            conversationId: event.conversationId,
            direction: "OUTBOUND",
            type: messageType,
            content: item.text,
            mediaUrl,
            status: result.success ? "SENT" : "FAILED",
            sender: "AI",
            evolutionMessageId: result.evolutionMessageId,
            errorMessage: result.errorMessage,
            instanceId: instance?.instanceId ?? undefined,
          },
        });
        await prisma.conversation.update({ where: { id: event.conversationId }, data: { lastMessageAt: new Date() } });
        await publishEvent({ type: "message", conversationId: event.conversationId, message: aiMessage });
      }
      break;
    }
    case "notify_internal":
      logger.info({ event }, `[Notificacao interna] ${action.message}`);
      break;
  }
}

/**
 * Contexto que acompanha a IA: trechos da base de conhecimento relevantes para a ultima mensagem do
 * cliente e o catalogo de arquivos enviaveis (sem vinculo = disponivel para todas as IAs).
 * Usado pelo atendimento e pelo ambiente de teste, para os dois responderem igual.
 */
export async function buildAIContext(
  aiSettingsId: string,
  lastUserText: string | null | undefined
): Promise<{ knowledgeContext: KnowledgeCandidate[]; sendableFiles: SendableFileCandidate[] }> {
  const matches = lastUserText ? await searchRelevantChunks(lastUserText, 5, aiSettingsId) : [];
  const knowledgeContext: KnowledgeCandidate[] = Array.from(
    new Map(matches.map((m) => [m.documentId, { id: m.documentId, fileName: m.fileName, content: m.content }])).values()
  );
  const sendableFilesList = await prisma.aISendableFile.findMany({
    where: { active: true, OR: [{ aiLinks: { none: {} } }, { aiLinks: { some: { aiSettingsId } } }] },
  });
  const sendableFiles: SendableFileCandidate[] = sendableFilesList.map((f) => ({ id: f.id, fileName: fixUploadedFileName(f.fileName), description: f.description }));
  return { knowledgeContext, sendableFiles };
}

export async function runAutomationsForEvent(event: AutomationEvent): Promise<void> {
  const automations = await prisma.automation.findMany({ where: { trigger: event.trigger, active: true } });
  if (automations.length === 0) return;

  const client = await prisma.client.findUnique({ where: { id: event.clientId } });
  if (!client) return;

  for (const automation of automations) {
    try {
      const conditions = (automation.conditions as unknown as Condition[]) ?? [];
      if (!evaluateConditions(conditions, event, client)) continue;

      const actions = (automation.actions as unknown as Action[]) ?? [];
      for (const action of actions) {
        await executeAction(action, event);
      }
    } catch (err) {
      logger.error({ err, automationId: automation.id }, "Falha ao executar automacao");
    }
  }
}

export async function cancelPendingFollowUpsForClient(clientId: string): Promise<void> {
  await prisma.followUpRun.updateMany({
    where: { clientId, status: "RUNNING" },
    data: { status: "STOPPED" },
  });
}
