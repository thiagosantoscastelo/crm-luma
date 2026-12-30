import https from "node:https";
import { prisma } from "../../config/prisma";
import { decryptSecret } from "../crypto";

// Cliente da API Banking do Banco Inter (PJ). Autenticacao OAuth2 client_credentials com mTLS
// (certificado .crt + chave .key baixados na tela de Aplicacoes do Internet Banking).
// Docs: https://developers.inter.co/references/token e /references/banking (tag Pagamento).

export const INTER_PROVIDER = "INTER";
const SCOPES = "pagamento-boleto.write pagamento-boleto.read";
const BASE_URL = {
  PRODUCTION: "https://cdpj.partners.bancointer.com.br",
  SANDBOX: "https://cdpj-sandbox.partners.uatinter.co",
} as const;
const TIMEOUT_MS = 30_000;

export class BankApiError extends Error {
  /** uncertain = sem resposta confirmada do banco (rede/timeout/5xx): o pagamento PODE ter sido feito. */
  constructor(message: string, public status: number | null, public uncertain: boolean, public body?: unknown) {
    super(message);
  }
}

type InterCredentials = {
  baseUrl: string;
  clientId: string;
  clientSecret: string;
  cert: string;
  key: string;
  accountNumber: string | null;
  cacheKey: string;
};

export async function loadInterCredentials(): Promise<InterCredentials> {
  const integration = await prisma.bankIntegration.findUnique({ where: { provider: INTER_PROVIDER } });
  if (
    !integration ||
    !integration.clientId ||
    !integration.clientSecretEncrypted ||
    !integration.certificateEncrypted ||
    !integration.privateKeyEncrypted
  ) {
    throw new BankApiError("Integração com o Banco Inter não configurada. Preencha Client ID, Client Secret, certificado e chave.", null, false);
  }
  const environment = integration.environment === "PRODUCTION" ? "PRODUCTION" : "SANDBOX";
  return {
    baseUrl: BASE_URL[environment],
    clientId: integration.clientId,
    clientSecret: decryptSecret(integration.clientSecretEncrypted),
    cert: decryptSecret(integration.certificateEncrypted),
    key: decryptSecret(integration.privateKeyEncrypted),
    accountNumber: integration.accountNumber,
    cacheKey: `${integration.id}:${integration.updatedAt.getTime()}`,
  };
}

function interRequest(
  creds: InterCredentials,
  method: "GET" | "POST",
  path: string,
  options: { headers?: Record<string, string>; body?: string } = {}
): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const url = new URL(path, creds.baseUrl);
    const req = https.request(
      url,
      {
        method,
        cert: creds.cert,
        key: creds.key,
        headers: {
          Accept: "application/json",
          ...(options.body ? { "Content-Length": Buffer.byteLength(options.body).toString() } : {}),
          ...options.headers,
        },
        timeout: TIMEOUT_MS,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let body: any = text;
          try {
            body = text ? JSON.parse(text) : null;
          } catch {
            /* resposta nao-JSON: mantem o texto */
          }
          resolve({ status: res.statusCode ?? 0, body });
        });
      }
    );
    req.on("timeout", () => req.destroy(new Error("Tempo esgotado esperando o Banco Inter")));
    req.on("error", reject);
    if (options.body) req.write(options.body);
    req.end();
  });
}

function errorText(body: any): string {
  if (!body) return "";
  if (typeof body === "string") return body.slice(0, 300);
  const parts = [body.title, body.detail, body.message, body.error_description, body.error]
    .filter((p) => typeof p === "string" && p.trim());
  const violations = Array.isArray(body.violacoes)
    ? body.violacoes.map((v: any) => [v.propriedade, v.razao].filter(Boolean).join(": ")).filter(Boolean)
    : [];
  return [...parts, ...violations].join(" — ").slice(0, 500) || JSON.stringify(body).slice(0, 300);
}

const tokenCache = new Map<string, { token: string; expiresAt: number }>();

async function getAccessToken(creds: InterCredentials): Promise<string> {
  const cached = tokenCache.get(creds.cacheKey);
  if (cached && cached.expiresAt > Date.now()) return cached.token;

  const form = new URLSearchParams({
    client_id: creds.clientId,
    client_secret: creds.clientSecret,
    grant_type: "client_credentials",
    scope: SCOPES,
  }).toString();

  let res: { status: number; body: any };
  try {
    res = await interRequest(creds, "POST", "/oauth/v2/token", {
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: form,
    });
  } catch (err) {
    const message = (err as Error).message;
    if (/unknown ca/i.test(message)) {
      // O servidor do Inter nao reconhece quem emitiu o certificado: quase sempre e ambiente trocado.
      throw new BankApiError(
        creds.baseUrl === BASE_URL.SANDBOX
          ? "O Sandbox do Inter não reconhece este certificado. Certificado gerado no Internet Banking é de Produção: troque o ambiente para Produção (ou use as credenciais criadas no portal Sandbox)."
          : "O Inter (Produção) não reconhece este certificado. Se ele foi criado no portal Sandbox, troque o ambiente para Sandbox; senão, baixe de novo o .crt e o .key da aplicação.",
        null,
        false
      );
    }
    throw new BankApiError(`Não foi possível conectar ao Banco Inter: ${message}. Confira o certificado e a chave.`, null, false);
  }
  if (res.status !== 200 || !res.body?.access_token) {
    throw new BankApiError(`O Banco Inter recusou a autenticação (HTTP ${res.status}). ${errorText(res.body)}`, res.status, false, res.body);
  }
  const ttlSeconds = Number(res.body.expires_in) || 3600;
  tokenCache.clear();
  tokenCache.set(creds.cacheKey, { token: res.body.access_token, expiresAt: Date.now() + (ttlSeconds - 120) * 1000 });
  return res.body.access_token;
}

async function authHeaders(creds: InterCredentials): Promise<Record<string, string>> {
  const token = await getAccessToken(creds);
  return {
    Authorization: `Bearer ${token}`,
    ...(creds.accountNumber ? { "x-conta-corrente": creds.accountNumber } : {}),
  };
}

export type InterPaymentResult = {
  quantidadeAprovadores?: number;
  dataAgendamento?: string;
  statusPagamento?: string;
  codigoTransacao?: string;
};

export async function payBoletoInter(input: {
  barcode: string;
  amount: number;
  dueDate: string; // YYYY-MM-DD
  paymentDate?: string | null; // YYYY-MM-DD; vazio = hoje
  beneficiaryDocument?: string | null;
}): Promise<InterPaymentResult> {
  const creds = await loadInterCredentials();
  const headers = await authHeaders(creds);
  const payload: Record<string, string> = {
    codBarraLinhaDigitavel: input.barcode,
    valorPagar: input.amount.toFixed(2),
    dataVencimento: input.dueDate,
  };
  if (input.paymentDate) payload.dataPagamento = input.paymentDate;
  const document = input.beneficiaryDocument?.replace(/\D/g, "");
  if (document && (document.length === 11 || document.length === 14)) payload.cpfCnpjBeneficiario = document;

  let res: { status: number; body: any };
  try {
    res = await interRequest(creds, "POST", "/banking/v2/pagamento", {
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
  } catch (err) {
    throw new BankApiError(`Sem resposta do Banco Inter: ${(err as Error).message}`, null, true);
  }
  if (res.status >= 500) {
    throw new BankApiError(`O Banco Inter respondeu com erro (HTTP ${res.status}). ${errorText(res.body)}`, res.status, true, res.body);
  }
  if (res.status < 200 || res.status >= 300) {
    throw new BankApiError(`O Banco Inter recusou o pagamento (HTTP ${res.status}). ${errorText(res.body)}`, res.status, false, res.body);
  }
  return (res.body ?? {}) as InterPaymentResult;
}

export type InterPaymentInfo = {
  codigoTransacao?: string;
  statusPagamento?: string;
  dataPagamento?: string;
  valorPago?: number;
  nomeBeneficiario?: string;
  cpfCnpjBeneficiario?: string;
  aprovacoesNecessarias?: number;
  aprovacoesRealizadas?: number;
};

/** Busca pagamentos de boleto (por transacao ou por codigo). Sem filtros, o Inter devolve os ultimos 30 dias. */
export async function findInterPayments(filter: { codigoTransacao?: string; barcode?: string } = {}): Promise<InterPaymentInfo[]> {
  const creds = await loadInterCredentials();
  const headers = await authHeaders(creds);
  const params = new URLSearchParams();
  if (filter.codigoTransacao) params.set("codigoTransacao", filter.codigoTransacao);
  if (filter.barcode) params.set("codBarraLinhaDigitavel", filter.barcode);
  const query = params.toString();
  let res: { status: number; body: any };
  try {
    res = await interRequest(creds, "GET", `/banking/v2/pagamento${query ? `?${query}` : ""}`, { headers });
  } catch (err) {
    throw new BankApiError(`Sem resposta do Banco Inter: ${(err as Error).message}`, null, false);
  }
  if (res.status !== 200) {
    throw new BankApiError(`Erro ao consultar pagamentos no Banco Inter (HTTP ${res.status}). ${errorText(res.body)}`, res.status, false, res.body);
  }
  return Array.isArray(res.body) ? res.body : Array.isArray(res.body?.content) ? res.body.content : [];
}

/** Testa credenciais e certificado: gera o token e faz uma consulta (somente leitura). */
export async function testInterConnection(): Promise<string> {
  const payments = await findInterPayments();
  return `Conexão OK. ${payments.length} pagamento(s) de boleto nos últimos 30 dias.`;
}

/** Traduz o status do Inter para o status do CRM. */
export function mapInterStatus(bankStatus: string | undefined | null, pendingApprovals = 0): string {
  const s = (bankStatus ?? "").toUpperCase();
  if (/PAGO|REALIZADO|EFETIVADO|LIQUIDADO|CONCLUIDO/.test(s)) return "PAGO";
  if (/CANCEL/.test(s)) return "CANCELADO";
  if (/REJEIT|RECUS|FALH|ERRO|EXPIRAD|NEGAD|DEVOLVID/.test(s)) return "FALHOU";
  if (/(AGUARDANDO|PENDENTE).?APROVA/.test(s) || (pendingApprovals > 0 && !/AGENDAD/.test(s))) return "AGUARDANDO_APROVACAO";
  if (/AGENDAD/.test(s)) return "AGENDADO";
  return "ENVIADO";
}
