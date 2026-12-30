import "express-async-errors";
import express from "express";
import cors from "cors";
import helmet from "helmet";
import morgan from "morgan";
import { env } from "./config/env";
import { errorHandler, notFoundHandler } from "./middlewares/errorHandler";
import { UPLOADS_DIR } from "./services/mediaStorage";

import { authRouter } from "./modules/auth/auth.routes";
import { usersRouter } from "./modules/users/users.routes";
import { clientsRouter } from "./modules/clients/clients.routes";
import { tagsRouter } from "./modules/tags/tags.routes";
import { funnelStagesRouter } from "./modules/funnel-stages/funnel-stages.routes";
import { conversationsRouter } from "./modules/conversations/conversations.routes";
import { evolutionWebhookRouter } from "./modules/webhooks/evolution.webhook";
import { automationsRouter } from "./modules/automations/automations.routes";
import { followUpsRouter } from "./modules/followups/followups.routes";
import { scheduledMessagesRouter } from "./modules/scheduled-messages/scheduled-messages.routes";
import { billingRemindersRouter } from "./modules/billing-reminders/billing-reminders.routes";
import { aiSettingsRouter } from "./modules/ai-settings/ai-settings.routes";
import { settingsRouter } from "./modules/settings/settings.routes";
import { dashboardRouter } from "./modules/dashboard/dashboard.routes";
import { billPaymentsRouter } from "./modules/bill-payments/billPayments.routes";
import { eventsRouter } from "./modules/events/events.routes";
import { servicesRouter } from "./modules/services/services.routes";
import { knowledgeRouter } from "./modules/knowledge/knowledge.routes";
import { aiFilesRouter } from "./modules/ai-files/aiFiles.routes";
import { metaAdsRouter } from "./modules/meta-ads/metaAds.routes";
import { socialAiOAuthRouter, socialAiRouter } from "./modules/social-ai/socialAi.routes";
import { oauthRouter } from "./modules/mcp/oauth.routes";
import { mcpRouter } from "./modules/mcp/mcp.routes";

export const app = express();

app.use(helmet({ crossOriginResourcePolicy: { policy: "cross-origin" } }));
app.use(cors({ origin: env.corsOrigin, credentials: true }));
app.use(express.json({ limit: "5mb" }));
app.use(morgan(env.nodeEnv === "production" ? "combined" : "dev"));
app.use("/uploads", express.static(UPLOADS_DIR));

app.get("/health", (_req, res) => res.json({ status: "ok" }));

app.use("/auth", authRouter);
app.use("/users", usersRouter);
app.use("/clients", clientsRouter);
app.use("/tags", tagsRouter);
app.use("/funnel-stages", funnelStagesRouter);
app.use("/conversations", conversationsRouter);
app.use("/webhooks/evolution", evolutionWebhookRouter);
app.use("/automations", automationsRouter);
app.use("/followups", followUpsRouter);
app.use("/scheduled-messages", scheduledMessagesRouter);
app.use("/billing-reminders", billingRemindersRouter);
app.use("/ai-settings", aiSettingsRouter);
app.use("/settings", settingsRouter);
app.use("/dashboard", dashboardRouter);
app.use("/bill-payments", billPaymentsRouter);
app.use("/events", eventsRouter);
app.use("/services", servicesRouter);
app.use("/knowledge", knowledgeRouter);
app.use("/ai-files", aiFilesRouter);
app.use("/meta-ads", metaAdsRouter);
app.use("/social-ai-oauth", socialAiOAuthRouter);
app.use("/social-ai", socialAiRouter);

// Conector do Claude (MCP) com login OAuth pelo usuario do CRM
app.use(oauthRouter);
app.use("/mcp", mcpRouter);

app.use(notFoundHandler);
app.use(errorHandler);
