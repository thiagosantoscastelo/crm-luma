// Ferramentas que o conector do Claude (MCP) oferece. Escopo de "closer de vendas":
// ler conversas e funil, mover leads de etapa, colocar leads em follow-up e ver adesoes.
// Nenhuma ferramenta envia mensagem livre, apaga dados ou mexe em configuracoes.
import { z } from "zod";
import { prisma } from "../../config/prisma";
import { logAudit } from "../../services/auditLog";
import { runAutomationsForEvent } from "../../services/automationEngine";
import { trackFunnelStageChanged } from "../../services/metaAds";

export interface ToolContext {
  userId: string;
}

export interface McpTool {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: { readOnlyHint: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint?: boolean };
  run: (args: unknown, ctx: ToolContext) => Promise<unknown>;
}

const truncate = (text: string | null | undefined, max: number) =>
  !text ? text ?? null : text.length > max ? `${text.slice(0, max)}…` : text;

const limitSchema = (max: number, fallback: number) => z.number().int().min(1).max(max).optional().default(fallback);
const isoDate = z.string().datetime({ offset: true }).optional();

const listStagesArgs = z.object({});
const searchClientsArgs = z.object({ busca: z.string().min(1).optional(), etapaId: z.string().optional(), limite: limitSchema(50, 20) });
const listConversationsArgs = z.object({
  desde: isoDate,
  status: z.enum(["ABERTA", "PENDENTE", "RESOLVIDA"]).optional(),
  limite: limitSchema(50, 20),
});
const readConversationArgs = z.object({ conversaId: z.string().min(1), limite: limitSchema(200, 60) });
const noReplyArgs = z.object({ horas: z.number().min(1).max(24 * 60).optional().default(24), limite: limitSchema(100, 50) });
const listFollowUpsArgs = z.object({});
const moveStageArgs = z.object({ clienteId: z.string().min(1), etapaId: z.string().min(1), motivo: z.string().max(500).optional() });
const startFollowUpArgs = z.object({
  clienteId: z.string().min(1),
  followupId: z.string().min(1),
  conversaId: z.string().optional(),
  motivo: z.string().max(500).optional(),
});
const signupsArgs = z.object({ desde: isoDate, limite: limitSchema(100, 50) });

function stageOf(client: { funnelStage: { id: string; name: string } | null }) {
  return client.funnelStage ? { id: client.funnelStage.id, nome: client.funnelStage.name } : null;
}

export const mcpTools: McpTool[] = [
  {
    name: "listar_etapas_funil",
    title: "Listar etapas do funil",
    description: "Lista as etapas do funil de vendas, na ordem, com quantos clientes estao em cada uma.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true },
    run: async (args) => {
      listStagesArgs.parse(args ?? {});
      const stages = await prisma.funnelStage.findMany({ orderBy: { order: "asc" }, include: { _count: { select: { clients: true } } } });
      return stages.map((s) => ({ id: s.id, nome: s.name, ordem: s.order, clientes: s._count.clients }));
    },
  },
  {
    name: "buscar_clientes",
    title: "Buscar clientes e leads",
    description: "Busca clientes/leads por nome, telefone ou e-mail, ou por etapa do funil. Mostra etapa, etiquetas e planos ativos.",
    inputSchema: {
      type: "object",
      properties: {
        busca: { type: "string", description: "Parte do nome, telefone ou e-mail" },
        etapaId: { type: "string", description: "Filtrar por uma etapa do funil (id de listar_etapas_funil)" },
        limite: { type: "integer", minimum: 1, maximum: 50, default: 20 },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
    run: async (args) => {
      const { busca, etapaId, limite } = searchClientsArgs.parse(args ?? {});
      const clients = await prisma.client.findMany({
        where: {
          ...(etapaId ? { funnelStageId: etapaId } : {}),
          ...(busca
            ? {
                OR: [
                  { name: { contains: busca, mode: "insensitive" as const } },
                  { phone: { contains: busca } },
                  { email: { contains: busca, mode: "insensitive" as const } },
                ],
              }
            : {}),
        },
        include: {
          funnelStage: true,
          tags: { include: { tag: true } },
          clientServices: { where: { status: "ATIVO" }, include: { service: true } },
        },
        orderBy: { updatedAt: "desc" },
        take: limite,
      });
      return clients.map((c) => ({
        id: c.id,
        nome: c.name,
        telefone: c.phone,
        email: c.email,
        etapa: stageOf(c),
        etiquetas: c.tags.map((t) => t.tag.name),
        planosAtivos: c.clientServices.map((s) => ({ plano: s.service.name, valor: Number(s.value) })),
        atualizadoEm: c.updatedAt,
      }));
    },
  },
  {
    name: "listar_conversas",
    title: "Listar conversas do WhatsApp",
    description:
      "Lista as conversas mais recentes do WhatsApp com o cliente, a etapa do funil, se a IA esta atendendo e a ultima mensagem.",
    inputSchema: {
      type: "object",
      properties: {
        desde: { type: "string", format: "date-time", description: "So conversas com mensagem a partir desta data/hora (ISO 8601)" },
        status: { type: "string", enum: ["ABERTA", "PENDENTE", "RESOLVIDA"] },
        limite: { type: "integer", minimum: 1, maximum: 50, default: 20 },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
    run: async (args) => {
      const { desde, status, limite } = listConversationsArgs.parse(args ?? {});
      const conversations = await prisma.conversation.findMany({
        where: { ...(status ? { status } : {}), ...(desde ? { lastMessageAt: { gte: new Date(desde) } } : {}) },
        include: {
          client: { include: { funnelStage: true, interestService: { select: { name: true } } } },
          messages: { orderBy: { createdAt: "desc" }, take: 1 },
        },
        orderBy: { lastMessageAt: { sort: "desc", nulls: "last" } },
        take: limite,
      });
      return conversations.map((c) => {
        const last = c.messages[0];
        return {
          conversaId: c.id,
          status: c.status,
          iaAtiva: c.aiEnabled,
          naoLidas: c.unreadCount,
          ultimaMensagemEm: c.lastMessageAt,
          cliente: {
            id: c.client.id,
            nome: c.client.name,
            telefone: c.client.phone,
            etapa: stageOf(c.client),
            planoDeInteresse: c.client.interestService?.name ?? null,
          },
          ultimaMensagem: last
            ? { de: last.direction === "INBOUND" ? "cliente" : last.sender.toLowerCase(), texto: truncate(last.content, 300), em: last.createdAt }
            : null,
        };
      });
    },
  },
  {
    name: "ler_conversa",
    title: "Ler uma conversa",
    description: "Le as mensagens de uma conversa em ordem, mostrando quem falou (cliente, IA, humano, automacao).",
    inputSchema: {
      type: "object",
      properties: {
        conversaId: { type: "string" },
        limite: { type: "integer", minimum: 1, maximum: 200, default: 60, description: "Quantas mensagens mais recentes" },
      },
      required: ["conversaId"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
    run: async (args) => {
      const { conversaId, limite } = readConversationArgs.parse(args ?? {});
      const conversation = await prisma.conversation.findUnique({
        where: { id: conversaId },
        include: { client: { include: { funnelStage: true, interestService: { select: { name: true } } } } },
      });
      if (!conversation) throw new Error("Conversa nao encontrada");
      const messages = await prisma.message.findMany({
        where: { conversationId: conversaId },
        orderBy: { createdAt: "desc" },
        take: limite,
      });
      return {
        conversaId,
        status: conversation.status,
        iaAtiva: conversation.aiEnabled,
        cliente: {
          id: conversation.client.id,
          nome: conversation.client.name,
          etapa: stageOf(conversation.client),
          planoDeInteresse: conversation.client.interestService?.name ?? null,
        },
        mensagens: messages.reverse().map((m) => ({
          de: m.direction === "INBOUND" ? "cliente" : m.sender.toLowerCase(),
          tipo: m.type,
          texto: truncate(m.content, 2000),
          status: m.status,
          em: m.createdAt,
        })),
      };
    },
  },
  {
    name: "leads_sem_resposta",
    title: "Leads que pararam de responder",
    description:
      "Conversas abertas ou pendentes em que a ultima mensagem foi nossa (IA, humano ou automacao) e o cliente nao respondeu ha mais de N horas. Mostra se ja ha follow-up rodando.",
    inputSchema: {
      type: "object",
      properties: {
        horas: { type: "number", minimum: 1, default: 24 },
        limite: { type: "integer", minimum: 1, maximum: 100, default: 50 },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
    run: async (args) => {
      const { horas, limite } = noReplyArgs.parse(args ?? {});
      const threshold = new Date(Date.now() - horas * 60 * 60 * 1000);
      const conversations = await prisma.conversation.findMany({
        where: { status: { in: ["ABERTA", "PENDENTE"] }, lastMessageAt: { lte: threshold } },
        include: {
          client: {
            include: {
              funnelStage: true,
              followUpRuns: { where: { status: { in: ["RUNNING", "PAUSED"] } }, include: { followUp: true } },
            },
          },
          messages: { orderBy: { createdAt: "desc" }, take: 1 },
        },
        orderBy: { lastMessageAt: "asc" },
        take: 500,
      });
      return conversations
        .filter((c) => c.messages[0]?.direction === "OUTBOUND")
        .slice(0, limite)
        .map((c) => ({
          conversaId: c.id,
          cliente: { id: c.client.id, nome: c.client.name, telefone: c.client.phone, etapa: stageOf(c.client) },
          horasSemResposta: c.lastMessageAt ? Math.floor((Date.now() - c.lastMessageAt.getTime()) / 3_600_000) : null,
          ultimaMensagemNossa: truncate(c.messages[0]?.content, 300),
          followUpsAtivos: c.client.followUpRuns.map((r) => ({ followup: r.followUp.name, status: r.status, passo: r.currentStep })),
        }));
    },
  },
  {
    name: "listar_followups",
    title: "Listar follow-ups",
    description: "Lista as sequencias de follow-up cadastradas, com o gatilho, quantos passos tem e quantos leads estao em cada uma.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true },
    run: async (args) => {
      listFollowUpsArgs.parse(args ?? {});
      const followUps = await prisma.followUp.findMany({ orderBy: { createdAt: "asc" } });
      const running = await prisma.followUpRun.groupBy({ by: ["followUpId"], where: { status: "RUNNING" }, _count: true });
      return followUps.map((f) => ({
        id: f.id,
        nome: f.name,
        ativo: f.active,
        gatilho: f.triggerType,
        passos: Array.isArray(f.steps) ? f.steps.length : 0,
        primeiraMensagem: Array.isArray(f.steps) ? truncate((f.steps[0] as unknown as { message?: string } | null)?.message, 300) : null,
        leadsRodando: running.find((r) => r.followUpId === f.id)?._count ?? 0,
      }));
    },
  },
  {
    name: "mover_lead_etapa",
    title: "Mover lead de etapa no funil",
    description:
      "Move um cliente/lead para outra etapa do funil, com o mesmo efeito do painel (automacoes da etapa e eventos da Meta). Fica registrado no historico com o motivo.",
    inputSchema: {
      type: "object",
      properties: {
        clienteId: { type: "string" },
        etapaId: { type: "string", description: "id de listar_etapas_funil" },
        motivo: { type: "string", description: "Por que o lead mudou de etapa (vai para o historico)" },
      },
      required: ["clienteId", "etapaId"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    run: async (args, ctx) => {
      const { clienteId, etapaId, motivo } = moveStageArgs.parse(args ?? {});
      const [client, stage] = await Promise.all([
        prisma.client.findUnique({ where: { id: clienteId }, include: { funnelStage: true } }),
        prisma.funnelStage.findUnique({ where: { id: etapaId } }),
      ]);
      if (!client) throw new Error("Cliente nao encontrado");
      if (!stage) throw new Error("Etapa nao encontrada");
      if (client.funnelStageId === etapaId) return { cliente: client.name, etapa: stage.name, mudou: false };

      await prisma.client.update({ where: { id: clienteId }, data: { funnelStageId: etapaId } });
      await logAudit(ctx.userId, "funnel_stage_changed", "Client", clienteId, { funnelStageId: etapaId, via: "claude_mcp", motivo });
      await runAutomationsForEvent({ trigger: "funnel_stage_changed", clientId: clienteId, funnelStageId: etapaId });
      trackFunnelStageChanged([clienteId], etapaId);
      return { cliente: client.name, de: client.funnelStage?.name ?? null, para: stage.name, mudou: true };
    },
  },
  {
    name: "colocar_em_followup",
    title: "Colocar lead em follow-up",
    description:
      "Inicia uma sequencia de follow-up para um lead. ATENCAO: o primeiro passo da sequencia e enviado pelo WhatsApp em seguida. Nao duplica se o lead ja estiver nessa sequencia.",
    inputSchema: {
      type: "object",
      properties: {
        clienteId: { type: "string" },
        followupId: { type: "string", description: "id de listar_followups" },
        conversaId: { type: "string", description: "Conversa onde as mensagens devem aparecer (opcional)" },
        motivo: { type: "string" },
      },
      required: ["clienteId", "followupId"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    run: async (args, ctx) => {
      const { clienteId, followupId, conversaId, motivo } = startFollowUpArgs.parse(args ?? {});
      const [client, followUp] = await Promise.all([
        prisma.client.findUnique({ where: { id: clienteId } }),
        prisma.followUp.findUnique({ where: { id: followupId } }),
      ]);
      if (!client) throw new Error("Cliente nao encontrado");
      if (!followUp) throw new Error("Follow-up nao encontrado");
      if (!followUp.active) throw new Error("Este follow-up esta desativado no painel");
      if (conversaId) {
        const conversation = await prisma.conversation.findUnique({ where: { id: conversaId } });
        if (!conversation || conversation.clientId !== clienteId) throw new Error("Conversa nao pertence a este cliente");
      }

      const existing = await prisma.followUpRun.findFirst({
        where: { followUpId: followupId, clientId: clienteId, status: { in: ["RUNNING", "PAUSED"] } },
      });
      if (existing) return { cliente: client.name, followup: followUp.name, iniciado: false, motivo: "Lead ja esta nesta sequencia" };

      await prisma.followUpRun.create({
        data: { followUpId: followupId, clientId: clienteId, conversationId: conversaId, currentStep: 0, status: "RUNNING", nextRunAt: new Date() },
      });
      await logAudit(ctx.userId, "followup_started", "Client", clienteId, { followUpId: followupId, via: "claude_mcp", motivo });
      return { cliente: client.name, followup: followUp.name, iniciado: true };
    },
  },
  {
    name: "adesoes_recentes",
    title: "Adesoes recentes a planos",
    description: "Lista clientes que aderiram a um plano (vinculo ATIVO criado ou iniciado) a partir de uma data. Padrao: ultimos 7 dias.",
    inputSchema: {
      type: "object",
      properties: {
        desde: { type: "string", format: "date-time" },
        limite: { type: "integer", minimum: 1, maximum: 100, default: 50 },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
    run: async (args) => {
      const { desde, limite } = signupsArgs.parse(args ?? {});
      const since = desde ? new Date(desde) : new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
      const subscriptions = await prisma.clientService.findMany({
        where: { status: "ATIVO", OR: [{ createdAt: { gte: since } }, { startDate: { gte: since } }] },
        include: { client: { select: { id: true, name: true, phone: true } }, service: { select: { name: true } } },
        orderBy: { createdAt: "desc" },
        take: limite,
      });
      return subscriptions.map((s) => ({
        cliente: { id: s.client.id, nome: s.client.name, telefone: s.client.phone },
        plano: s.service.name,
        valor: Number(s.value),
        inicio: s.startDate,
        cadastradoEm: s.createdAt,
      }));
    },
  },
];
