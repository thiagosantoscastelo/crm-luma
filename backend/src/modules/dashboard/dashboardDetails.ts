import { Prisma } from "@prisma/client";
import { prisma } from "../../config/prisma";
import { daysUntilNextDueDate } from "../../services/billingSchedule";
import { XlsxCell } from "../../services/xlsx";

// Detalhe de cada marcador do dashboard: os mesmos filtros de /dashboard/metrics,
// devolvendo a lista que forma o numero (nome, telefone, CPF e colunas do marcador).

export type MetricDetail = { title: string; columns: string[]; rows: XlsxCell[][] };

const MAX_ROWS = 5000;
const CLIENT_COLUMNS = ["Cliente", "Telefone", "CPF"];
const clientSelect = { name: true, phone: true, document: true } as const;

type ClientInfo = { name: string; phone: string; document: string | null } | null | undefined;

function clientCells(client: ClientInfo): XlsxCell[] {
  return [client?.name ?? "", client?.phone ?? "", client?.document ?? ""];
}

function formatDate(date: Date | null | undefined, withTime = true): string {
  if (!date) return "";
  return withTime
    ? date.toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", dateStyle: "short", timeStyle: "short" })
    : date.toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" });
}

const CONVERSATION_STATUS_LABEL: Record<string, string> = { ABERTA: "Aberta", PENDENTE: "Pendente", RESOLVIDA: "Resolvida" };
const SUBSCRIPTION_STATUS_LABEL: Record<string, string> = {
  ATIVO: "Ativo",
  VENCIDO: "Vencido",
  INADIMPLENTE: "Inadimplente",
  CANCELADO: "Cancelado",
};

async function conversationsDetail(title: string, where: Prisma.ConversationWhereInput): Promise<MetricDetail> {
  const conversations = await prisma.conversation.findMany({
    where,
    orderBy: { lastMessageAt: { sort: "desc", nulls: "last" } },
    take: MAX_ROWS,
    include: { client: { select: clientSelect }, assignedUser: { select: { name: true } } },
  });
  return {
    title,
    columns: [...CLIENT_COLUMNS, "Status", "Responsável", "Última mensagem"],
    rows: conversations.map((c) => [
      ...clientCells(c.client),
      CONVERSATION_STATUS_LABEL[c.status] ?? c.status,
      c.assignedUser?.name ?? "",
      formatDate(c.lastMessageAt),
    ]),
  };
}

async function clientsDetail(title: string, where: Prisma.ClientWhereInput): Promise<MetricDetail> {
  const clients = await prisma.client.findMany({
    where,
    orderBy: { createdAt: "desc" },
    take: MAX_ROWS,
    include: { funnelStage: { select: { name: true } }, interestService: { select: { name: true } } },
  });
  return {
    title,
    columns: [...CLIENT_COLUMNS, "E-mail", "Etapa do funil", "Plano de interesse", "Cadastrado em"],
    rows: clients.map((c) => [
      ...clientCells(c),
      c.email ?? "",
      c.funnelStage?.name ?? "",
      c.interestService?.name ?? "",
      formatDate(c.createdAt),
    ]),
  };
}

async function subscriptionsDetail(
  title: string,
  where: Prisma.ClientServiceWhereInput,
  filter?: (daysUntilDue: number) => boolean
): Promise<MetricDetail> {
  const now = new Date();
  const subscriptions = await prisma.clientService.findMany({
    where,
    orderBy: { client: { name: "asc" } },
    take: MAX_ROWS,
    include: { client: { select: clientSelect }, service: { select: { name: true } } },
  });
  const rows = subscriptions
    .map((s) => ({ s, days: daysUntilNextDueDate(s.dueDay, now) }))
    .filter(({ days }) => (filter ? filter(days) : true));
  return {
    title,
    columns: [...CLIENT_COLUMNS, "Serviço", "Status", "Valor (R$)", "Dia do vencimento", "Dias até o vencimento"],
    rows: rows.map(({ s, days }) => [
      ...clientCells(s.client),
      s.service.name,
      SUBSCRIPTION_STATUS_LABEL[s.status] ?? s.status,
      Number(s.value),
      s.dueDay,
      days,
    ]),
  };
}

async function billingLogsDetail(title: string, status: "SENT" | "FAILED", since: Date): Promise<MetricDetail> {
  const logs = await prisma.billingReminderLog.findMany({
    where: { status, sentAt: { gte: since } },
    orderBy: { sentAt: "desc" },
    take: MAX_ROWS,
    include: { client: { select: clientSelect } },
  });
  return {
    title,
    columns: [...CLIENT_COLUMNS, "Status", "Erro", "Data"],
    rows: logs.map((l) => [...clientCells(l.client), status === "SENT" ? "Enviado" : "Falhou", l.errorMessage ?? "", formatDate(l.sentAt)]),
  };
}

export async function getMetricDetail(metric: string): Promise<MetricDetail | null> {
  const now = new Date();
  const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
  const [kind, id] = metric.split(":");

  switch (kind) {
    case "openConversations":
      return conversationsDetail("Conversas abertas", { status: "ABERTA" });
    case "pendingConversations":
      return conversationsDetail("Conversas pendentes", { status: "PENDENTE" });
    case "newClientsThisMonth":
      return clientsDetail("Novos clientes no mês", { createdAt: { gte: startOfMonth } });
    case "totalClients":
      return clientsDetail("Clientes cadastrados", {});
    case "responseRate": {
      const conversations = await prisma.conversation.findMany({
        where: { createdAt: { gte: startOfMonth } },
        orderBy: { createdAt: "desc" },
        take: MAX_ROWS,
        include: {
          client: { select: clientSelect },
          _count: { select: { messages: { where: { direction: "OUTBOUND" } } } },
        },
      });
      return {
        title: "Conversas do mês (taxa de resposta)",
        columns: [...CLIENT_COLUMNS, "Respondida", "Iniciada em"],
        rows: conversations.map((c) => [...clientCells(c.client), c._count.messages > 0 ? "Sim" : "Não", formatDate(c.createdAt)]),
      };
    }
    case "monthlyRecurringRevenue":
      return subscriptionsDetail("Receita mensal recorrente", { status: "ATIVO" });
    case "activeSubscriptions":
      return subscriptionsDetail("Assinaturas ativas", { status: "ATIVO" });
    case "upcomingDuesNext7Days":
      return subscriptionsDetail("Vencendo em 7 dias", { status: "ATIVO" }, (days) => days >= 0 && days <= 7);
    case "overdueSubscriptions":
      return subscriptionsDetail("Inadimplentes / vencidos", { status: { in: ["VENCIDO", "INADIMPLENTE"] } });
    case "billingRemindersSent":
      return billingLogsDetail("Lembretes de cobrança enviados no mês", "SENT", startOfMonth);
    case "billingRemindersFailed":
      return billingLogsDetail("Lembretes de cobrança que falharam no mês", "FAILED", startOfMonth);
    case "stage": {
      if (!id) return null;
      const stage = await prisma.funnelStage.findUnique({ where: { id }, select: { name: true } });
      if (!stage) return null;
      return clientsDetail(`Etapa do funil: ${stage.name}`, { funnelStageId: id });
    }
    case "service": {
      if (!id) return null;
      const service = await prisma.service.findUnique({ where: { id }, select: { name: true } });
      if (!service) return null;
      return subscriptionsDetail(`Serviço: ${service.name}`, { serviceId: id });
    }
    case "interest": {
      if (!id) return null;
      const service = await prisma.service.findUnique({ where: { id }, select: { name: true } });
      return clientsDetail(`Leads interessados: ${service?.name ?? "Plano removido"}`, {
        interestServiceId: id,
        clientServices: { none: { status: "ATIVO" } },
      });
    }
    case "pendingFollowUps": {
      const runs = await prisma.followUpRun.findMany({
        where: { status: "RUNNING" },
        orderBy: { nextRunAt: { sort: "asc", nulls: "last" } },
        take: MAX_ROWS,
        include: { client: { select: clientSelect }, followUp: { select: { name: true } } },
      });
      return {
        title: "Follow-ups em andamento",
        columns: [...CLIENT_COLUMNS, "Follow-up", "Próximo passo", "Próximo envio"],
        rows: runs.map((r) => [...clientCells(r.client), r.followUp.name, r.currentStep + 1, formatDate(r.nextRunAt)]),
      };
    }
    case "pendingScheduledMessages": {
      const messages = await prisma.scheduledMessage.findMany({
        where: { status: "PENDING" },
        orderBy: { scheduledFor: "asc" },
        take: MAX_ROWS,
        include: { recipients: { include: { client: { select: clientSelect } } } },
      });
      const rows: XlsxCell[][] = [];
      for (const m of messages) {
        if (m.recipients.length === 0) {
          rows.push(["", "", "", m.name, formatDate(m.scheduledFor), m.targetType]);
          continue;
        }
        for (const r of m.recipients) rows.push([...clientCells(r.client), m.name, formatDate(m.scheduledFor), m.targetType]);
      }
      return {
        title: "Mensagens agendadas pendentes",
        columns: [...CLIENT_COLUMNS, "Mensagem", "Agendada para", "Destino"],
        rows: rows.slice(0, MAX_ROWS),
      };
    }
    default:
      return null;
  }
}
