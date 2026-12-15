import crypto from "node:crypto";

// Funcoes puras da integracao Meta Ads: normalizacao, hash SHA-256 e montagem do payload.
// Regras conforme a documentacao oficial da Conversions API (customer information parameters):
// em/ph/fn/ln/country devem ir em SHA-256; external_id tem hash recomendado.

export type MetaEventKindName = "LEAD" | "QUALIFIED_LEAD" | "PLAN_CONTRACTED" | "PAYMENT_CONFIRMED" | "PLAN_CANCELED";

// Lead/Subscribe/Purchase sao eventos padrao da Meta. Qualificacao e cancelamento nao tem evento
// padrao equivalente, entao usam nomes personalizados (servem para historico/otimizacao customizada).
export const META_EVENT_NAMES: Record<MetaEventKindName, string> = {
  LEAD: "Lead",
  QUALIFIED_LEAD: "LeadQualificado",
  PLAN_CONTRACTED: "Subscribe",
  PAYMENT_CONFIRMED: "Purchase",
  PLAN_CANCELED: "CancelamentoPlano",
};

export const META_EVENT_KINDS = Object.keys(META_EVENT_NAMES) as MetaEventKindName[];

// A Meta rejeita o lote inteiro se algum event_time tiver mais de 7 dias.
export const META_MAX_EVENT_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export function sha256(value: string): string {
  return crypto.createHash("sha256").update(value, "utf8").digest("hex");
}

export function normalizeEmail(email: string | null | undefined): string | null {
  if (!email) return null;
  const normalized = email.trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized) ? normalized : null;
}

// Telefone com codigo do pais, so digitos, sem zeros a esquerda. Numeros brasileiros sem DDI recebem 55.
export function normalizePhone(phone: string | null | undefined): string | null {
  if (!phone) return null;
  let digits = phone.replace(/\D/g, "").replace(/^0+/, "");
  if (digits.length === 10 || digits.length === 11) digits = `55${digits}`;
  return digits.length >= 12 && digits.length <= 15 ? digits : null;
}

// Minusculas, sem pontuacao (acentos sao mantidos em UTF-8, como a Meta aceita).
export function normalizeNamePart(part: string | null | undefined): string | null {
  if (!part) return null;
  const normalized = part
    .normalize("NFC")
    .toLowerCase()
    .replace(/[^\p{L}]/gu, "")
    .trim();
  return normalized.length > 0 ? normalized : null;
}

// Separa nome e sobrenome. Ignora "nomes" que na verdade sao telefones (pushName ausente no WhatsApp).
export function splitName(fullName: string | null | undefined): { fn: string | null; ln: string | null } {
  if (!fullName || /\d{6,}/.test(fullName)) return { fn: null, ln: null };
  const parts = fullName.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return { fn: null, ln: null };
  return {
    fn: normalizeNamePart(parts[0]),
    ln: parts.length > 1 ? normalizeNamePart(parts[parts.length - 1]) : null,
  };
}

// event_id deterministico: o mesmo fato de negocio sempre gera o mesmo id (deduplicacao no CRM e na Meta).
export function buildMetaEventId(kind: MetaEventKindName, clientId: string, reference: string): string {
  return sha256(`luma-crm:${kind}:${clientId}:${reference}`).slice(0, 40);
}

export interface MetaClientData {
  id: string;
  name: string;
  phone: string;
  email: string | null;
}

export interface MetaUserData {
  em?: string[];
  ph?: string[];
  fn?: string[];
  ln?: string[];
  country?: string[];
  external_id?: string[];
}

export function buildUserData(client: MetaClientData): MetaUserData {
  const userData: MetaUserData = {};
  const email = normalizeEmail(client.email);
  const phone = normalizePhone(client.phone);
  const { fn, ln } = splitName(client.name);

  if (email) userData.em = [sha256(email)];
  if (phone) userData.ph = [sha256(phone)];
  if (fn) userData.fn = [sha256(fn)];
  if (ln) userData.ln = [sha256(ln)];
  if (phone?.startsWith("55")) userData.country = [sha256("br")];
  userData.external_id = [sha256(client.id)];
  return userData;
}

export function hasMatchKey(userData: MetaUserData): boolean {
  return Boolean(userData.em?.length || userData.ph?.length);
}

export interface MetaEventInput {
  kind: MetaEventKindName;
  eventId: string;
  eventName: string;
  occurredAt: Date;
  client: MetaClientData;
  value?: number | null;
  service?: { id: string; name: string; category: string | null } | null;
  orderId?: string | null;
  leadSource?: string | null;
}

// Evento no formato da Conversions API (action_source "system_generated" = evento gerado pelo CRM).
export function buildServerEvent(input: MetaEventInput) {
  const customData: Record<string, unknown> = {
    event_source: "crm",
    lead_event_source: "CRM Luma",
  };
  if (input.value !== undefined && input.value !== null) {
    customData.value = Number(input.value);
    customData.currency = "BRL";
  }
  if (input.service) {
    customData.content_ids = [input.service.id];
    customData.content_name = input.service.name;
    customData.content_type = "product";
    if (input.service.category) customData.content_category = input.service.category;
  }
  if (input.orderId) customData.order_id = input.orderId;
  if (input.leadSource) customData.lead_source = input.leadSource;

  return {
    event_name: input.eventName,
    event_time: Math.floor(input.occurredAt.getTime() / 1000),
    event_id: input.eventId,
    action_source: "system_generated",
    user_data: buildUserData(input.client),
    custom_data: customData,
  };
}

// Linha para publico personalizado (lista de clientes). Schema: EMAIL, PHONE, FN, LN, COUNTRY, EXTERN_ID.
export const AUDIENCE_SCHEMA = ["EMAIL", "PHONE", "FN", "LN", "COUNTRY", "EXTERN_ID"] as const;

export function buildAudienceRow(client: MetaClientData): string[] | null {
  const email = normalizeEmail(client.email);
  const phone = normalizePhone(client.phone);
  if (!email && !phone) return null;
  const { fn, ln } = splitName(client.name);
  return [
    email ? sha256(email) : "",
    phone ? sha256(phone) : "",
    fn ? sha256(fn) : "",
    ln ? sha256(ln) : "",
    phone?.startsWith("55") ? sha256("br") : "",
    client.id,
  ];
}

export function chunk<T>(items: T[], size: number): T[][] {
  const result: T[][] = [];
  for (let i = 0; i < items.length; i += size) result.push(items.slice(i, i + size));
  return result;
}
