import { Router } from "express";
import { prisma } from "../../config/prisma";
import { authenticate } from "../../middlewares/auth";
import { daysUntilNextDueDate } from "../../services/billingSchedule";
import { summarizeInterestByPlan } from "../../services/leadPlanInterest";
import { AppError } from "../../middlewares/errorHandler";
import { buildXlsx } from "../../services/xlsx";
import { toSafeFileName } from "../../services/mediaStorage";
import { getMetricDetail } from "./dashboardDetails";

export const dashboardRouter = Router();
dashboardRouter.use(authenticate);

dashboardRouter.get("/metrics", async (_req, res) => {
  const now = new Date();
  const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);

  const [
    openConversations,
    pendingConversations,
    totalClients,
    newClientsThisMonth,
    stages,
    billingRemindersFailedThisMonth,
    billingRemindersSentThisMonth,
    totalConversationsThisMonth,
    respondedConversationsThisMonth,
    activeSubscriptions,
    overdueSubscriptions,
    pendingFollowUps,
    pendingScheduledMessages,
    servicesWithCounts,
    interestGroups,
    allServices,
  ] = await Promise.all([
    prisma.conversation.count({ where: { status: "ABERTA" } }),
    prisma.conversation.count({ where: { status: "PENDENTE" } }),
    prisma.client.count(),
    prisma.client.count({ where: { createdAt: { gte: startOfMonth } } }),
    prisma.funnelStage.findMany({
      orderBy: { order: "asc" },
      include: { _count: { select: { clients: true } } },
    }),
    prisma.billingReminderLog.count({ where: { status: "FAILED", sentAt: { gte: startOfMonth } } }),
    prisma.billingReminderLog.count({ where: { status: "SENT", sentAt: { gte: startOfMonth } } }),
    prisma.conversation.count({ where: { createdAt: { gte: startOfMonth } } }),
    prisma.conversation.count({
      where: {
        createdAt: { gte: startOfMonth },
        messages: { some: { direction: "OUTBOUND" } },
      },
    }),
    prisma.clientService.findMany({ where: { status: "ATIVO" }, select: { value: true, dueDay: true } }),
    prisma.clientService.count({ where: { status: { in: ["VENCIDO", "INADIMPLENTE"] } } }),
    prisma.followUpRun.count({ where: { status: "RUNNING" } }),
    prisma.scheduledMessage.count({ where: { status: "PENDING" } }),
    prisma.service.findMany({
      where: { active: true },
      include: { _count: { select: { subscriptions: true } } },
      orderBy: { subscriptions: { _count: "desc" } },
      take: 5,
    }),
    // Leads em negociacao: tem plano de interesse marcado e ainda nao tem nenhum servico ATIVO.
    prisma.client.groupBy({
      by: ["interestServiceId"],
      where: { interestServiceId: { not: null }, clientServices: { none: { status: "ATIVO" } } },
      _count: { _all: true },
    }),
    prisma.service.findMany({ select: { id: true, name: true } }),
  ]);

  const responseRate = totalConversationsThisMonth > 0 ? respondedConversationsThisMonth / totalConversationsThisMonth : 0;

  const monthlyRecurringRevenue = activeSubscriptions.reduce((sum, s) => sum + Number(s.value), 0);
  const upcomingDuesNext7Days = activeSubscriptions.filter((s) => {
    const days = daysUntilNextDueDate(s.dueDay, now);
    return days >= 0 && days <= 7;
  }).length;

  res.json({
    openConversations,
    pendingConversations,
    totalClients,
    newClientsThisMonth,
    clientsByStage: stages.map((s) => ({ id: s.id, name: s.name, color: s.color, count: s._count.clients })),
    responseRate,
    billingRemindersFailedThisMonth,
    billingRemindersSentThisMonth,
    monthlyRecurringRevenue,
    activeSubscriptions: activeSubscriptions.length,
    overdueSubscriptions,
    upcomingDuesNext7Days,
    pendingFollowUps,
    pendingScheduledMessages,
    topServices: servicesWithCounts.map((s) => ({ id: s.id, name: s.name, count: s._count.subscriptions })),
    leadsByInterestPlan: summarizeInterestByPlan(
      interestGroups.map((g) => ({ interestServiceId: g.interestServiceId, count: g._count._all })),
      allServices
    ),
  });
});

// Lista que forma cada marcador. Com ?format=xlsx devolve a planilha para download.
dashboardRouter.get("/metrics/:metric/details", async (req, res) => {
  const detail = await getMetricDetail(req.params.metric);
  if (!detail) throw new AppError("Marcador nao encontrado", 404);

  if (req.query.format === "xlsx") {
    const date = new Date().toLocaleDateString("sv-SE", { timeZone: "America/Sao_Paulo" });
    const fileName = `${toSafeFileName(detail.title).replace(/[ .]+/g, "-")}-${date}.xlsx`;
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.setHeader("Content-Disposition", `attachment; filename="${fileName}"`);
    res.send(buildXlsx(detail.title, detail.columns, detail.rows));
    return;
  }

  res.json(detail);
});
