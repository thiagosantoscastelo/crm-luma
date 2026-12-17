export type UserRole = "ADMIN" | "ATENDENTE";

export interface User {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  active: boolean;
  createdAt: string;
}

export interface Tag {
  id: string;
  name: string;
  color: string;
  _count?: { clients: number };
}

export interface FunnelStage {
  id: string;
  name: string;
  order: number;
  color: string;
  _count?: { clients: number };
}

export interface Service {
  id: string;
  name: string;
  description: string | null;
  category: string | null;
  price: string | null;
  active: boolean;
  createdAt: string;
  _count?: { subscriptions: number };
}

export type ClientServiceStatus = "ATIVO" | "CANCELADO" | "INADIMPLENTE" | "VENCIDO";

export interface ClientService {
  id: string;
  clientId: string;
  client: { id: string; name: string; phone: string };
  serviceId: string;
  service: Service;
  value: string;
  dueDay: number;
  paymentDate: string | null;
  status: ClientServiceStatus;
  startDate: string | null;
  notes: string | null;
  createdAt: string;
}

export interface Client {
  id: string;
  name: string;
  phone: string;
  email: string | null;
  document: string | null;
  address: Record<string, unknown> | null;
  customFields: Record<string, unknown>;
  funnelStageId: string | null;
  funnelStage?: FunnelStage | null;
  assignedUserId: string | null;
  assignedUser?: { id: string; name: string } | null;
  tags: Tag[];
  metaOptOut?: boolean;
  /** Plano/serviço que o lead disse que quer (marcado pela IA na conversa ou pela equipe) */
  interestServiceId?: string | null;
  interestService?: { id: string; name: string } | null;
  interestServiceAt?: string | null;
  interestServiceSource?: "AI" | "USER" | null;
  createdAt: string;
}

export type ConversationStatus = "ABERTA" | "PENDENTE" | "RESOLVIDA";

export interface Conversation {
  id: string;
  clientId: string;
  client: Client;
  whatsappNumber: string;
  status: ConversationStatus;
  assignedUserId: string | null;
  assignedUser?: { id: string; name: string } | null;
  lastMessageAt: string | null;
  unreadCount: number;
  aiEnabled: boolean;
  instanceId: string | null;
  instance?: { id: string; label: string } | null;
  createdAt: string;
  lastMessagePreview: {
    content: string;
    type: string;
    direction: "INBOUND" | "OUTBOUND";
    sender: MessageSender;
  } | null;
}

export type MessageSender = "HUMAN" | "AI" | "AUTOMATION" | "SYSTEM";

export interface Message {
  id: string;
  conversationId: string;
  direction: "INBOUND" | "OUTBOUND";
  type: "TEXT" | "IMAGE" | "AUDIO" | "DOCUMENT" | "TEMPLATE" | "VIDEO";
  content: string;
  mediaUrl: string | null;
  status: "PENDING" | "SENT" | "DELIVERED" | "READ" | "FAILED";
  sender: MessageSender;
  errorMessage: string | null;
  createdAt: string;
}

export type AutomationTrigger = "new_conversation" | "message_received" | "funnel_stage_changed" | "tag_applied";

export interface AutomationCondition {
  field: "message.content" | "client.name" | "client.phone" | "client.funnelStageId" | "tag.id";
  operator: "equals" | "not_equals" | "contains" | "not_contains";
  value: string;
}

export type AutomationAction =
  | { type: "send_message"; content: string }
  | { type: "apply_tag"; tagId: string }
  | { type: "remove_tag"; tagId: string }
  | { type: "move_funnel_stage"; funnelStageId: string }
  | { type: "assign_user"; userId: string }
  | { type: "trigger_ai" }
  | { type: "notify_internal"; message: string }
  | { type: "pause_ai" }
  | { type: "resume_ai" }
  | { type: "pause_followups" }
  | { type: "resume_followups" }
  | { type: "start_followup"; followUpId: string };

export interface Automation {
  id: string;
  name: string;
  trigger: AutomationTrigger;
  conditions: AutomationCondition[];
  actions: AutomationAction[];
  active: boolean;
  createdAt: string;
}

export interface FollowUpStep {
  message: string;
  /** Atraso em minutos (o que o worker usa) */
  delayMinutes: number;
  /** Unidade em que o atraso foi digitado na tela */
  delayUnit?: FollowUpTimeUnit;
}

export type FollowUpTimeUnit = "minutes" | "hours" | "days";

export type FollowUpTriggerConfig =
  | { type: "NO_RESPONSE"; amount: number; unit: FollowUpTimeUnit }
  | { type: "STUCK_IN_STAGE"; funnelStageId: string; days: number }
  | { type: "AFTER_TAG"; tagId: string };

export interface FollowUp {
  id: string;
  name: string;
  triggerType: "NO_RESPONSE" | "STUCK_IN_STAGE" | "AFTER_TAG";
  triggerConfig: FollowUpTriggerConfig;
  steps: FollowUpStep[];
  stopCondition: { onReply?: boolean; onFunnelStageChange?: boolean };
  active: boolean;
  createdAt?: string;
  _count?: { runs: number };
}

export interface ScheduledMessage {
  id: string;
  name: string;
  content: string;
  targetType: "SINGLE" | "TAG" | "FUNNEL_STAGE" | "ALL";
  targetConfig: Record<string, string>;
  scheduledFor: string;
  status: "PENDING" | "SENDING" | "SENT" | "FAILED" | "PARTIAL";
  _count?: { recipients: number };
}

export interface BillingReminder {
  id: string;
  name: string;
  serviceId: string | null;
  clientServiceId: string | null;
  clientId: string | null;
  service?: { id: string; name: string } | null;
  clientService?: { id: string; service: { id: string; name: string }; client: { id: string; name: string } } | null;
  client?: { id: string; name: string } | null;
  dueDay: number | null;
  daysOffset: number;
  messageTemplate: string;
  channel: string;
  active: boolean;
  _count?: { history: number };
}

export interface AISettings {
  id: string;
  name: string;
  provider: "OPENAI" | "ANTHROPIC" | "CUSTOM";
  model: string;
  baseUrl: string | null;
  systemPrompt: string;
  temperature: string;
  maxTokens: number;
  active: boolean;
  whatsAppInstanceId: string | null;
  whatsAppInstance?: { id: string; label: string } | null;
  apiKeyMasked: string;
}

export interface KnowledgeDocument {
  id: string;
  fileName: string;
  mimeType: string;
  fileUrl: string;
  sizeBytes: number;
  description: string | null;
  status: "PROCESSING" | "READY" | "FAILED";
  errorMessage: string | null;
  active: boolean;
  createdAt: string;
  updatedAt: string;
  _count?: { chunks: number };
  aiLinks?: { aiSettingsId: string }[];
}

export interface AISendableFile {
  id: string;
  fileName: string;
  mimeType: string;
  fileUrl: string;
  sizeBytes: number;
  description: string;
  active: boolean;
  createdAt: string;
  updatedAt: string;
  aiLinks?: { aiSettingsId: string }[];
}

export interface WhatsAppInstance {
  id: string;
  label: string;
  instanceName: string;
  apiUrl: string | null;
  apiKeyMasked: string | null;
  purpose: "ATENDIMENTO" | "FOLLOWUP" | "COBRANCA";
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface FollowUpRun {
  id: string;
  followUpId: string;
  clientId: string;
  client: { id: string; name: string; phone: string };
  currentStep: number;
  status: "RUNNING" | "PAUSED" | "COMPLETED" | "STOPPED" | "FAILED";
  nextRunAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Paginated<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

export interface DashboardMetrics {
  openConversations: number;
  pendingConversations: number;
  totalClients: number;
  newClientsThisMonth: number;
  clientsByStage: { id: string; name: string; color: string; count: number }[];
  responseRate: number;
  billingRemindersFailedThisMonth: number;
  billingRemindersSentThisMonth: number;
  monthlyRecurringRevenue: number;
  activeSubscriptions: number;
  overdueSubscriptions: number;
  upcomingDuesNext7Days: number;
  pendingFollowUps: number;
  pendingScheduledMessages: number;
  topServices: { id: string; name: string; count: number }[];
  leadsByInterestPlan: { id: string; name: string; count: number }[];
}
