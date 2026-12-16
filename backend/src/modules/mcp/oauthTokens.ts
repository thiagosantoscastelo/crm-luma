// Tokens assinados (HMAC-SHA256) usados pelo login OAuth do conector do Claude.
// Sem estado no banco: cada token carrega o proprio conteudo e a assinatura.
// A chave e derivada do JWT_SECRET com um rotulo proprio, entao estes tokens NAO valem
// nas rotas normais da API (que usam o JWT do painel) e vice-versa.
// Modulo puro (so node:crypto) para poder ser testado sem banco.
import crypto from "node:crypto";

export type OAuthTokenKind = "client" | "authreq" | "code" | "access" | "refresh";

export interface TokenClaims {
  k: OAuthTokenKind;
  iat: number;
  exp?: number;
  n: string;
}

function deriveKey(secret: string): Buffer {
  return crypto.createHmac("sha256", secret).update("crm-luma-mcp-oauth-v1").digest();
}

function hmac(secret: string, data: string): string {
  return crypto.createHmac("sha256", deriveKey(secret)).update(data).digest("base64url");
}

export function signOAuthToken(
  secret: string,
  kind: OAuthTokenKind,
  payload: Record<string, unknown>,
  ttlSeconds: number | null,
  now = Date.now()
): string {
  const iat = Math.floor(now / 1000);
  const body = {
    ...payload,
    k: kind,
    iat,
    ...(ttlSeconds ? { exp: iat + ttlSeconds } : {}),
    n: crypto.randomBytes(9).toString("base64url"),
  };
  const data = Buffer.from(JSON.stringify(body)).toString("base64url");
  return `${data}.${hmac(secret, `${kind}.${data}`)}`;
}

export function verifyOAuthToken<T extends Record<string, unknown>>(
  secret: string,
  kind: OAuthTokenKind,
  token: unknown,
  now = Date.now()
): (T & TokenClaims) | null {
  if (typeof token !== "string" || token.length > 8192) return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [data, signature] = parts;

  const expected = Buffer.from(hmac(secret, `${kind}.${data}`));
  const given = Buffer.from(signature);
  if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) return null;

  let body: (T & TokenClaims) | null = null;
  try {
    body = JSON.parse(Buffer.from(data, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (!body || typeof body !== "object" || body.k !== kind) return null;
  if (typeof body.exp === "number" && body.exp * 1000 <= now) return null;
  return body;
}

// Segredo de um cliente confidencial: derivado do proprio client_id, nada guardado no banco.
export function clientSecretFor(secret: string, clientId: string): string {
  return hmac(secret, `client-secret.${clientId}`);
}

export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

// PKCE (RFC 7636), so o metodo S256.
export function verifyPkceS256(verifier: unknown, challenge: unknown): boolean {
  if (typeof verifier !== "string" || typeof challenge !== "string") return false;
  if (!/^[A-Za-z0-9\-._~]{43,128}$/.test(verifier)) return false;
  const computed = crypto.createHash("sha256").update(verifier).digest("base64url");
  return safeEqual(computed, challenge);
}

// Aceita https em qualquer host e http so em localhost (ferramentas locais). Nunca com fragmento.
export function isAllowedRedirectUri(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 2048) return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.hash) return false;
  if (url.protocol === "https:") return true;
  return url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
}

// "Impressao digital" da senha do usuario: trocar a senha derruba todos os acessos do conector.
export function passwordFingerprint(passwordHash: string): string {
  return crypto.createHash("sha256").update(passwordHash).digest("base64url").slice(0, 16);
}
