import crypto from "node:crypto";
import axios from "axios";
import { Prisma, MetaEventKind } from "@prisma/client";
import { UnrecoverableError } from "bullmq";
import { prisma } from "../config/prisma";
import { env } from "../config/env";
import { logger } from "../config/logger";
import { decryptSecret } from "./crypto";
import {
  AUDIENCE_SCHEMA,
  META_EVENT_NAMES,
  META_MAX_EVENT_AGE_MS,
  buildAudienceRow,
  buildMetaEventId,
  buildServerEvent,
  buildUserData,
  chunk,
  hasMatchKey,
} from "./metaPayload";
import { metaAdsQueue } from "../workers/queues";

const GRAPH_BASE = "https://graph.facebook.com";
const graphUrl = (path: string) => `${GRAPH_BASE}/${env.metaGraphApiVersion}/${path}`;
const AUDIENCE_BATCH_SIZE = 10000;

// ------------------------------------------------------------
// Configuracao
// ------------------------------------------------------------

export async function getMetaIntegration() {
  const existing = await prisma.metaIntegration.findFirst();
  if (existing) return existing;
  return prisma.metaIntegration.create({ data: {} });
}

type MetaIntegrationRow = Awaited<ReturnType<typeof getMetaIntegration>>;

function readToken(integration: MetaIntegrationRow): string | null {
  if (!integration.accessTokenEncrypted) return null;
  try {
    return decryptSecret(integration.accessTokenEncrypted);
  } catch (err) {
    logger.error({ err }, "Meta Ads: falha ao descriptografar o token");
    return null;
  }
}

function normalizeAdAccountId(id: string): string {
  return id.trim().replace(/^act_/, "");
}

// ------------------------------------------------------------
// Erros da Graph API
// ------------------------------------------------------------

interface GraphError {
  message: string;
  retryable: boolean;
  fbtraceId?: string;
}

// Codigos de limite/instabilidade temporaria da Graph API: vale tentar de novo.
const RETRYABLE_CODES = new Set([1, 2, 4, 17, 32, 341, 613]);

export function parseGraphError(err: unknown): GraphError {
  if (axios.isAxiosError(err)) {
    const apiError = err.response?.data?.error;
    if (apiError) {
      const detail = apiError.error_user_msg || apiError.message || "Erro da Meta";
      return {
        message: `${detail} (codigo ${apiError.code}${apiError.error_subcode ? `/${apiError.error_subcode}` : ""})`,
        retryable: RETRYABLE_CODES.has(Number(apiError.code)) || (err.response?.status ?? 0) >= 500,
        fbtraceId: apiError.fbtrace_id,
      };
    }
    return { message: err.message, retryable: true };
  }
  return { message: String(err), retryable: true };
}

// ------------------------------------------------------------
// Enfileiramento de eventos (chamado pelos fluxos do CRM)
// ------------------------------------------------------------

interface EnqueueInput {
  kind: MetaEventKind;
  clientId: string;
  reference: string;
  occurredAt?: Date;
  clientServiceId?: string | null;
  serviceId?: string | null;
  value?: Prisma.Decimal | number | null;
}

async function enqueueMetaEvent(input: EnqueueInput, integration?: MetaIntegrationRow): Promise<void> {
  const config = integration ?? (await getMetaIntegration());
  if (!config.enabled || !config.enabledEvents.includes(input.kind)) return;

  const client = await prisma.client.findUnique({ where: { id: input.clientId }, select: { metaOptOut: true } });
  if (!client || client.metaOptOut) return;

  try {
    const row = await prisma.metaConversionEvent.create({
      data: {
        eventId: buildMetaEventId(input.kind, input.clientId, input.reference),
        kind: input.kind,
        eventName: META_EVENT_NAMES[input.kind],
        clientId: input.clientId,
        clientServiceId: input.clientServiceId ?? null,
        serviceId: input.serviceId ?? null,
        value: input.value ?? null,
        occurredAt: input.occurredAt ?? new Date(),
      },
    });
    await addDeliveryJob(row.id);
  } catch (err) {
    // event_id unico: o mesmo fato de negocio ja foi registrado (ex.: cliente apenas editado). Nao reenvia.
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") return;
    throw err;
  }
}

export async function addDeliveryJob(eventRowId: string, delay = 0) {
  await metaAdsQueue.add(
    "deliver",
    { eventRowId },
    {
      jobId: `meta-event-${eventRowId}-${Date.now()}`,
      delay,
      attempts: 6,
      backoff: { type: "exponential", delay: 60_000 },
      removeOnComplete: 1000,
      removeOnFail: 5000,
    }
  );
}

// Os gatilhos nunca devem quebrar o fluxo do CRM: qualquer erro vira log.
function safely(label: string, fn: () => Promise<void>) {
  fn().catch((err) => logger.error({ err }, `Meta Ads: falha ao registrar evento (${label})`));
}

export function trackLeadCreated(clientId: string, createdAt: Date = new Date()) {
  safely("lead", () => enqueueMetaEvent({ kind: "LEAD", clientId, reference: "lead", occurredAt: createdAt }));
}

// Etapas do funil: "lead qualificado" e "plano contratado" (ex.: Cliente Ativo) sao configuraveis.
// A contratacao leva valor e plano do vinculo ATIVO mais recente do cliente, quando existir.
export function trackFunnelStageChanged(clientIds: string[], funnelStageId: string | null | undefined) {
  if (!funnelStageId || clientIds.length === 0) return;
  safely("etapa do funil", async () => {
    const integration = await getMetaIntegration();
    if (!integration.enabled) return;
    for (const clientId of clientIds) {
      if (integration.qualifiedStageId === funnelStageId) {
        await enqueueMetaEvent({ kind: "QUALIFIED_LEAD", clientId, reference: `stage:${funnelStageId}` }, integration);
      }
      if (integration.contractedStageId === funnelStageId) {
        const subscription = await prisma.clientService.findFirst({
          where: { clientId, status: "ATIVO" },
          orderBy: { createdAt: "desc" },
          select: { id: true, serviceId: true, value: true },
        });
        await enqueueMetaEvent(
          {
            kind: "PLAN_CONTRACTED",
            clientId,
            reference: `stage:${funnelStageId}`,
            clientServiceId: subscription?.id ?? null,
            serviceId: subscription?.serviceId ?? null,
            value: subscription?.value ?? null,
          },
          integration
        );
      }
    }
  });
}

interface SubscriptionSnapshot {
  id: string;
  clientId: string;
  serviceId: string;
  status: string;
  value: Prisma.Decimal | number;
  paymentDate: Date | null;
}

// Compara o vinculo de plano antes/depois e registra contratacao, pagamento e cancelamento.
export function trackSubscriptionChange(before: SubscriptionSnapshot | null, after: SubscriptionSnapshot) {
  safely("plano", async () => {
    const integration = await getMetaIntegration();
    if (!integration.enabled) return;
    const base = { clientId: after.clientId, clientServiceId: after.id, serviceId: after.serviceId, value: after.value };

    // Com uma etapa de contratacao configurada (ex.: Cliente Ativo), a conversao sai so pela etapa do funil.
    if (!integration.contractedStageId && after.status === "ATIVO" && before?.status !== "ATIVO") {
      await enqueueMetaEvent({ ...base, kind: "PLAN_CONTRACTED", reference: `contract:${after.id}` }, integration);
    }

    const paymentChanged = after.paymentDate && before?.paymentDate?.getTime() !== after.paymentDate.getTime();
    if (after.paymentDate && paymentChanged) {
      const occurredAt = after.paymentDate.getTime() > Date.now() ? new Date() : after.paymentDate;
      await enqueueMetaEvent(
        { ...base, kind: "PAYMENT_CONFIRMED", reference: `payment:${after.id}:${after.paymentDate.toISOString().slice(0, 10)}`, occurredAt },
        integration
      );
    }

    if (after.status === "CANCELADO" && before?.status !== "CANCELADO") {
      await enqueueMetaEvent({ ...base, kind: "PLAN_CANCELED", reference: `cancel:${after.id}` }, integration);
    }
  });
}

// LGPD: ao registrar oposicao, nada pendente desse cliente e enviado.
export async function applyClientOptOut(clientId: string) {
  await prisma.metaConversionEvent.updateMany({
    where: { clientId, status: { in: ["PENDING", "FAILED"] } },
    data: { status: "SKIPPED", lastError: "Cliente se opos ao compartilhamento com a Meta (LGPD)" },
  });
}

// ------------------------------------------------------------
// Envio (executado pelo worker)
// ------------------------------------------------------------

function leadSourceOf(customFields: unknown): string | null {
  if (!customFields || typeof customFields !== "object") return null;
  const fields = customFields as Record<string, unknown>;
  const value = fields.origem ?? fields.origem_lead ?? fields.leadSource ?? fields.utm_source;
  return typeof value === "string" && value.trim() ? value.trim().slice(0, 100) : null;
}

async function markSkipped(id: string, reason: string) {
  await prisma.metaConversionEvent.update({ where: { id }, data: { status: "SKIPPED", lastError: reason } });
}

export async function deliverMetaEvent(eventRowId: string): Promise<void> {
  const row = await prisma.metaConversionEvent.findUnique({
    where: { id: eventRowId },
    include: { client: true, service: true },
  });
  if (!row || row.status === "SENT" || row.status === "SKIPPED") return;

  const integration = await getMetaIntegration();
  const token = readToken(integration);
  if (!integration.enabled) return markSkipped(row.id, "Integracao desativada no momento do envio");
  if (!integration.pixelId || !token) return markSkipped(row.id, "Pixel/Dataset ou token nao configurado");
  if (!row.client) return markSkipped(row.id, "Cliente excluido do CRM");
  if (row.client.metaOptOut) return markSkipped(row.id, "Cliente se opos ao compartilhamento com a Meta (LGPD)");
  if (Date.now() - row.occurredAt.getTime() > META_MAX_EVENT_AGE_MS) {
    return markSkipped(row.id, "Evento com mais de 7 dias: a Meta nao aceita (use os publicos personalizados)");
  }

  const clientData = { id: row.client.id, name: row.client.name, phone: row.client.phone, email: row.client.email };
  if (!hasMatchKey(buildUserData(clientData))) return markSkipped(row.id, "Cliente sem telefone ou e-mail valido");

  const event = buildServerEvent({
    kind: row.kind,
    eventId: row.eventId,
    eventName: row.eventName,
    occurredAt: row.occurredAt,
    client: clientData,
    value: row.value !== null ? Number(row.value) : null,
    service: row.service ? { id: row.service.id, name: row.service.name, category: row.service.category } : null,
    orderId: row.clientServiceId,
    leadSource: leadSourceOf(row.client.customFields),
  });
  const testEventCode = integration.testMode && integration.testEventCode ? integration.testEventCode : null;

  try {
    const response = await axios.post(
      graphUrl(`${integration.pixelId}/events`),
      { data: [event], ...(testEventCode ? { test_event_code: testEventCode } : {}) },
      { params: { access_token: token }, timeout: 20000 }
    );
    await prisma.metaConversionEvent.update({
      where: { id: row.id },
      data: {
        status: "SENT",
        sentAt: new Date(),
        attempts: { increment: 1 },
        lastError: null,
        fbtraceId: response.data?.fbtrace_id ?? null,
        testEventCode,
      },
    });
    logger.info({ eventRowId: row.id, eventName: row.eventName, test: Boolean(testEventCode) }, "Meta Ads: evento enviado");
  } catch (err) {
    const graphError = parseGraphError(err);
    await prisma.metaConversionEvent.update({
      where: { id: row.id },
      data: { status: "FAILED", attempts: { increment: 1 }, lastError: graphError.message, fbtraceId: graphError.fbtraceId ?? null },
    });
    logger.error({ eventRowId: row.id, error: graphError.message }, "Meta Ads: falha ao enviar evento");
    if (!graphError.retryable) throw new UnrecoverableError(graphError.message);
    throw new Error(graphError.message);
  }
}

// Reprocessa eventos FAILED (manual) ou PENDING perdidos (ex.: Redis reiniciado).
export async function requeueEvents(where: Prisma.MetaConversionEventWhereInput): Promise<number> {
  const rows = await prisma.metaConversionEvent.findMany({ where, select: { id: true }, take: 500 });
  if (rows.length === 0) return 0;
  await prisma.metaConversionEvent.updateMany({
    where: { id: { in: rows.map((r) => r.id) } },
    data: { status: "PENDING" },
  });
  for (const [index, row] of rows.entries()) await addDeliveryJob(row.id, index * 200);
  return rows.length;
}

// ------------------------------------------------------------
// Teste de conexao
// ------------------------------------------------------------

export async function testMetaConnection() {
  const integration = await getMetaIntegration();
  const token = readToken(integration);
  const checks: string[] = [];
  let ok = true;

  if (!integration.pixelId || !token) {
    ok = false;
    checks.push("Informe o ID do Pixel/Dataset e o token de acesso.");
  } else {
    // O token gerado no Gerenciador de Eventos so pode ENVIAR eventos (ler o pixel da "Missing Permission"),
    // entao a validacao e feita enviando um evento com o codigo de teste, que nao afeta as campanhas.
    if (!integration.testEventCode) {
      ok = false;
      checks.push("Informe o codigo de evento de teste (Gerenciador de Eventos > Testar eventos) para validar a conexao sem afetar as campanhas.");
    } else try {
      const event = buildServerEvent({
        kind: "LEAD",
        eventId: `teste-${crypto.randomUUID()}`,
        eventName: "Lead",
        occurredAt: new Date(),
        client: { id: "teste-integracao", name: "Teste Integracao", phone: "5500000000000", email: "teste@lumabeneficios.com.br" },
      });
      const response = await axios.post(
        graphUrl(`${integration.pixelId}/events`),
        { data: [event], test_event_code: integration.testEventCode },
        { params: { access_token: token }, timeout: 20000 }
      );
      checks.push(
        `Conversions API conectada: a Meta aceitou ${response.data?.events_received ?? 1} evento de teste "Lead" (codigo ${integration.testEventCode}). Confira em Gerenciador de Eventos > Testar eventos.`
      );
    } catch (err) {
      ok = false;
      checks.push(`Conversions API: ${parseGraphError(err).message}`);
    }

    if (integration.audiencesEnabled) {
      if (!integration.adAccountId) {
        ok = false;
        checks.push("Publicos ativados, mas falta o ID da conta de anuncios.");
      } else {
        try {
          const account = await axios.get(graphUrl(`act_${normalizeAdAccountId(integration.adAccountId)}`), {
            params: { fields: "name,account_status", access_token: token },
            timeout: 15000,
          });
          checks.push(`Conta de anuncios acessivel: ${account.data?.name ?? integration.adAccountId}.`);
        } catch (err) {
          ok = false;
          checks.push(`Conta de anuncios: ${parseGraphError(err).message}`);
        }
      }
    }
  }

  const message = checks.join("\n");
  await prisma.metaIntegration.update({
    where: { id: integration.id },
    data: { lastTestAt: new Date(), lastTestOk: ok, lastTestMessage: message },
  });
  return { ok, message };
}

// ------------------------------------------------------------
// Publicos personalizados por plano (base para Lookalike)
// ------------------------------------------------------------

async function ensureAudience(service: { id: string; name: string }, adAccountId: string, token: string) {
  const existing = await prisma.metaAudience.findUnique({ where: { serviceId: service.id } });
  if (existing) return existing;

  const name = `Luma CRM | Compradores | ${service.name}`;
  const response = await axios.post(graphUrl(`act_${adAccountId}/customaudiences`), null, {
    params: {
      name,
      subtype: "CUSTOM",
      description: `Clientes com o plano ${service.name} ativo no CRM Luma (sincronizado automaticamente)`,
      customer_file_source: "USER_PROVIDED_ONLY",
      access_token: token,
    },
    timeout: 20000,
  });
  return prisma.metaAudience.create({ data: { serviceId: service.id, audienceId: String(response.data.id), name } });
}

// Substitui o conteudo do publico pela lista atual de clientes ativos do plano (quem cancelou ou se opos sai).
async function replaceAudienceUsers(audienceId: string, rows: string[][], token: string) {
  const sessionId = crypto.randomInt(1, 2 ** 31 - 1);
  const batches = chunk(rows, AUDIENCE_BATCH_SIZE);
  for (const [index, data] of batches.entries()) {
    await axios.post(graphUrl(`${audienceId}/usersreplace`), null, {
      params: {
        session: JSON.stringify({
          session_id: sessionId,
          batch_seq: index + 1,
          last_batch_flag: index === batches.length - 1,
          estimated_num_total: rows.length,
        }),
        payload: JSON.stringify({ schema: AUDIENCE_SCHEMA, data }),
        access_token: token,
      },
      timeout: 60000,
    });
  }
}

export async function syncMetaAudiences(serviceId?: string) {
  const integration = await getMetaIntegration();
  const token = readToken(integration);
  if (!integration.enabled || !integration.audiencesEnabled) throw new Error("Publicos personalizados desativados");
  if (!integration.adAccountId || !token) throw new Error("Conta de anuncios ou token nao configurado");
  const adAccountId = normalizeAdAccountId(integration.adAccountId);

  const services = await prisma.service.findMany({
    where: serviceId ? { id: serviceId } : { subscriptions: { some: { status: "ATIVO" } } },
    select: { id: true, name: true },
  });

  const results: { service: string; count: number; status: string }[] = [];
  for (const service of services) {
    try {
      const audience = await ensureAudience(service, adAccountId, token);
      const subscriptions = await prisma.clientService.findMany({
        where: { serviceId: service.id, status: "ATIVO", client: { metaOptOut: false } },
        select: { client: { select: { id: true, name: true, phone: true, email: true } } },
      });
      const unique = new Map(subscriptions.map((s) => [s.client.id, s.client]));
      const rows = [...unique.values()].map(buildAudienceRow).filter((r): r is string[] => r !== null);

      if (rows.length > 0) await replaceAudienceUsers(audience.audienceId, rows, token);
      const status = rows.length > 0 ? "OK" : "SEM_CLIENTES";
      await prisma.metaAudience.update({
        where: { id: audience.id },
        data: { lastSyncedAt: new Date(), lastSyncCount: rows.length, lastSyncStatus: status, lastSyncError: null },
      });
      results.push({ service: service.name, count: rows.length, status });
    } catch (err) {
      const message = parseGraphError(err).message;
      await prisma.metaAudience
        .update({ where: { serviceId: service.id }, data: { lastSyncStatus: "ERRO", lastSyncError: message, lastSyncedAt: new Date() } })
        .catch(() => undefined);
      logger.error({ serviceId: service.id, error: message }, "Meta Ads: falha ao sincronizar publico");
      results.push({ service: service.name, count: 0, status: `ERRO: ${message}` });
    }
  }
  return results;
}
