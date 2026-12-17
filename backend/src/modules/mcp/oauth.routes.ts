// Login OAuth 2.1 do conector do Claude (MCP): descoberta, registro dinamico de cliente,
// tela de login com usuario e senha do proprio CRM, e emissao de tokens.
// O Claude nunca ve a senha: ela e digitada nesta tela, no endereco do CRM.
import express, { Request, Response, Router } from "express";
import bcrypt from "bcryptjs";
import rateLimit from "express-rate-limit";
import { prisma } from "../../config/prisma";
import { env } from "../../config/env";
import { logAudit } from "../../services/auditLog";
import { isLegacyDefaultPassword } from "../auth/passwordPolicy";
import {
  clientSecretFor,
  isAllowedRedirectUri,
  passwordFingerprint,
  safeEqual,
  signOAuthToken,
  verifyOAuthToken,
  verifyPkceS256,
} from "./oauthTokens";

export const MCP_SCOPE = "crm";
const ACCESS_TTL = 60 * 60; // 1 hora
const REFRESH_TTL = 60 * 24 * 60 * 60; // 60 dias
const CODE_TTL = 2 * 60;
const AUTH_REQUEST_TTL = 15 * 60;

export function publicBaseUrl(req: Request): string {
  const configured = env.appBaseUrl.trim().replace(/\/+$/, "");
  if (configured) return configured;
  return `${req.protocol}://${req.get("host")}`;
}

export function protectedResourceMetadataUrl(req: Request): string {
  return `${publicBaseUrl(req)}/.well-known/oauth-protected-resource/mcp`;
}

interface ClientPayload extends Record<string, unknown> {
  ru: string[];
  name: string;
  auth: "none" | "client_secret_post" | "client_secret_basic";
}

interface AuthRequestPayload extends Record<string, unknown> {
  cid: string;
  ru: string;
  cc: string;
  st?: string;
}

interface CodePayload extends Record<string, unknown> {
  cid: string;
  ru: string;
  cc: string;
  sub: string;
  pf: string;
}

export interface McpTokenPayload extends Record<string, unknown> {
  cid: string;
  sub: string;
  pf: string;
}

// Codigos de autorizacao sao de uso unico: guardamos os ja usados ate expirarem.
const usedCodes = new Map<string, number>();
function markCodeUsed(nonce: string, expSeconds: number): boolean {
  const now = Date.now();
  for (const [key, exp] of usedCodes) if (exp * 1000 < now) usedCodes.delete(key);
  if (usedCodes.has(nonce)) return false;
  usedCodes.set(nonce, expSeconds);
  return true;
}

function oauthError(res: Response, status: number, error: string, description: string) {
  res.status(status).set("Cache-Control", "no-store").json({ error, error_description: description });
}

const HTML_ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (c) => HTML_ESCAPES[c] ?? c);

function renderPage(res: Response, status: number, body: string, redirectUri?: string) {
  // form-action precisa incluir a origem de retorno: o navegador aplica essa regra ao redirecionamento apos o login.
  const formAction = ["'self'"];
  if (redirectUri) formAction.push(new URL(redirectUri).origin);
  res
    .status(status)
    .set("Cache-Control", "no-store")
    .set(
      "Content-Security-Policy",
      `default-src 'none'; style-src 'unsafe-inline'; form-action ${formAction.join(" ")}; frame-ancestors 'none'; base-uri 'none'`
    )
    .type("html")
    .send(`<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>CRM Luma - Conectar ao Claude</title>
<style>body{font-family:system-ui,sans-serif;background:#f4f7f7;margin:0;display:flex;min-height:100vh;align-items:center;justify-content:center}
main{background:#fff;padding:32px;border-radius:12px;box-shadow:0 2px 12px rgba(0,0,0,.08);width:100%;max-width:380px}
h1{font-size:20px;color:#0B5D5B;margin:0 0 8px}p{color:#444;font-size:14px;line-height:1.5}
label{display:block;font-size:13px;color:#333;margin:14px 0 4px}input{width:100%;box-sizing:border-box;padding:10px;border:1px solid #ccc;border-radius:8px;font-size:15px}
button{margin-top:20px;width:100%;padding:12px;border:0;border-radius:8px;background:#0B5D5B;color:#fff;font-size:15px;cursor:pointer}
.erro{color:#b00020;font-size:14px}</style></head><body><main>${body}</main></body></html>`);
}

function loginForm(authRequest: string, clientName: string, redirectUri: string, error?: string) {
  return `<h1>Conectar o CRM Luma ao Claude</h1>
<p><strong>${escapeHtml(clientName)}</strong> quer acessar o CRM com o seu usuário: ler conversas, mover leads no funil e colocar leads em follow-up.</p>
<p>Entre com um usuário do CRM. O ideal é um usuário só para o Claude, com papel Atendente.</p>
${error ? `<p class="erro">${escapeHtml(error)}</p>` : ""}
<form method="post" action="/oauth/authorize">
<input type="hidden" name="req" value="${escapeHtml(authRequest)}">
<label for="email">E-mail</label><input id="email" name="email" type="email" autocomplete="username" required>
<label for="password">Senha</label><input id="password" name="password" type="password" autocomplete="current-password" required>
<button type="submit">Entrar e permitir acesso</button>
</form>
<p style="font-size:12px;color:#777">Retorno para: ${escapeHtml(new URL(redirectUri).origin)}</p>`;
}

function readClient(clientId: unknown): (ClientPayload & { id: string }) | null {
  if (typeof clientId !== "string") return null;
  const client = verifyOAuthToken<ClientPayload>(env.jwtSecret, "client", clientId);
  return client ? { ...client, id: clientId } : null;
}

// Autenticacao do cliente no endpoint de token (publico com PKCE, ou com segredo).
function authenticateClient(req: Request): (ClientPayload & { id: string }) | null {
  let clientId: unknown = req.body?.client_id;
  let clientSecret: unknown = req.body?.client_secret;
  const header = req.headers.authorization;
  if (header?.startsWith("Basic ")) {
    const decoded = Buffer.from(header.slice(6), "base64").toString("utf8");
    const sep = decoded.indexOf(":");
    if (sep > 0) {
      clientId = decodeURIComponent(decoded.slice(0, sep));
      clientSecret = decodeURIComponent(decoded.slice(sep + 1));
    }
  }
  const client = readClient(clientId);
  if (!client) return null;
  if (client.auth === "none") return client;
  if (typeof clientSecret !== "string") return null;
  return safeEqual(clientSecret, clientSecretFor(env.jwtSecret, client.id)) ? client : null;
}

const loginRateLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
});

const form = express.urlencoded({ extended: false, limit: "20kb" });

export const oauthRouter = Router();

// ---------- Descoberta ----------

oauthRouter.get(["/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp"], (req, res) => {
  const base = publicBaseUrl(req);
  res.json({
    resource: `${base}/mcp`,
    authorization_servers: [base],
    scopes_supported: [MCP_SCOPE],
    bearer_methods_supported: ["header"],
    resource_name: "CRM Luma",
  });
});

oauthRouter.get("/.well-known/oauth-authorization-server", (req, res) => {
  const base = publicBaseUrl(req);
  res.json({
    issuer: base,
    authorization_endpoint: `${base}/oauth/authorize`,
    token_endpoint: `${base}/oauth/token`,
    registration_endpoint: `${base}/oauth/register`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"],
    scopes_supported: [MCP_SCOPE],
  });
});

// ---------- Registro dinamico de cliente (RFC 7591) ----------

oauthRouter.post("/oauth/register", form, rateLimit({ windowMs: 60 * 60 * 1000, limit: 30 }), (req, res) => {
  const redirectUris: unknown = req.body?.redirect_uris;
  if (!Array.isArray(redirectUris) || redirectUris.length === 0 || redirectUris.length > 5 || !redirectUris.every(isAllowedRedirectUri)) {
    return oauthError(res, 400, "invalid_redirect_uri", "redirect_uris deve ter de 1 a 5 enderecos https (ou http em localhost)");
  }
  const requested = req.body?.token_endpoint_auth_method;
  const auth: ClientPayload["auth"] =
    requested === "client_secret_post" || requested === "client_secret_basic" ? requested : "none";
  const name = typeof req.body?.client_name === "string" ? req.body.client_name.slice(0, 80) : "Cliente MCP";

  const clientId = signOAuthToken(env.jwtSecret, "client", { ru: redirectUris, name, auth } satisfies ClientPayload, null);
  res.status(201).set("Cache-Control", "no-store").json({
    client_id: clientId,
    client_id_issued_at: Math.floor(Date.now() / 1000),
    ...(auth !== "none" ? { client_secret: clientSecretFor(env.jwtSecret, clientId), client_secret_expires_at: 0 } : {}),
    client_name: name,
    redirect_uris: redirectUris,
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: auth,
    scope: MCP_SCOPE,
  });
});

// ---------- Autorizacao (tela de login) ----------

oauthRouter.get("/oauth/authorize", (req, res) => {
  const q = req.query as Record<string, string | undefined>;
  const client = readClient(q.client_id);
  if (!client) return renderPage(res, 400, `<h1>Conexão inválida</h1><p>O aplicativo que pediu acesso não foi reconhecido. Tente conectar de novo pelo Claude.</p>`);
  if (!q.redirect_uri || !client.ru.includes(q.redirect_uri)) {
    return renderPage(res, 400, `<h1>Conexão inválida</h1><p>O endereço de retorno não confere com o cadastro do aplicativo.</p>`);
  }
  const back = new URL(q.redirect_uri);
  const fail = (error: string, description: string) => {
    back.searchParams.set("error", error);
    back.searchParams.set("error_description", description);
    if (q.state) back.searchParams.set("state", q.state);
    res.redirect(302, back.toString());
  };
  if (q.response_type !== "code") return fail("unsupported_response_type", "Use response_type=code");
  if (!q.code_challenge || q.code_challenge_method !== "S256") return fail("invalid_request", "PKCE com S256 e obrigatorio");

  const authRequest = signOAuthToken(
    env.jwtSecret,
    "authreq",
    { cid: client.id, ru: q.redirect_uri, cc: q.code_challenge, ...(q.state ? { st: q.state } : {}) } satisfies AuthRequestPayload,
    AUTH_REQUEST_TTL
  );
  renderPage(res, 200, loginForm(authRequest, client.name, q.redirect_uri), q.redirect_uri);
});

oauthRouter.post("/oauth/authorize", form, loginRateLimit, async (req, res) => {
  const authRequest = verifyOAuthToken<AuthRequestPayload>(env.jwtSecret, "authreq", req.body?.req);
  const client = authRequest ? readClient(authRequest.cid) : null;
  if (!authRequest || !client || !client.ru.includes(authRequest.ru)) {
    return renderPage(res, 400, `<h1>Sessão expirada</h1><p>Volte ao Claude e tente conectar de novo.</p>`);
  }

  const email = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
  const password = typeof req.body?.password === "string" ? req.body.password : "";
  const user = email ? await prisma.user.findUnique({ where: { email } }) : null;
  const valid = !!user && user.active && password.length > 0 && (await bcrypt.compare(password, user.passwordHash));
  if (!valid || !user) {
    return renderPage(res, 401, loginForm(req.body.req, client.name, authRequest.ru, "E-mail ou senha incorretos."), authRequest.ru);
  }
  if (isLegacyDefaultPassword(password)) {
    return renderPage(
      res,
      403,
      loginForm(req.body.req, client.name, authRequest.ru, "Esta conta ainda usa a senha padrão. Troque a senha no painel do CRM antes de conectar."),
      authRequest.ru
    );
  }

  const code = signOAuthToken(
    env.jwtSecret,
    "code",
    { cid: client.id, ru: authRequest.ru, cc: authRequest.cc, sub: user.id, pf: passwordFingerprint(user.passwordHash) } satisfies CodePayload,
    CODE_TTL
  );
  await logAudit(user.id, "mcp_connect", "User", user.id, { client: client.name });

  const back = new URL(authRequest.ru);
  back.searchParams.set("code", code);
  if (authRequest.st) back.searchParams.set("state", authRequest.st);
  res.redirect(302, back.toString());
});

// ---------- Token ----------

async function issueTokens(res: Response, clientId: string, user: { id: string; passwordHash: string }) {
  const payload: McpTokenPayload = { cid: clientId, sub: user.id, pf: passwordFingerprint(user.passwordHash) };
  res.set("Cache-Control", "no-store").json({
    access_token: signOAuthToken(env.jwtSecret, "access", payload, ACCESS_TTL),
    token_type: "Bearer",
    expires_in: ACCESS_TTL,
    refresh_token: signOAuthToken(env.jwtSecret, "refresh", payload, REFRESH_TTL),
    scope: MCP_SCOPE,
  });
}

oauthRouter.post("/oauth/token", form, async (req, res) => {
  const client = authenticateClient(req);
  if (!client) return oauthError(res, 401, "invalid_client", "Cliente nao reconhecido");

  const grantType = req.body?.grant_type;

  if (grantType === "authorization_code") {
    const code = verifyOAuthToken<CodePayload>(env.jwtSecret, "code", req.body?.code);
    if (!code || code.cid !== client.id || code.ru !== req.body?.redirect_uri) {
      return oauthError(res, 400, "invalid_grant", "Codigo invalido ou expirado");
    }
    if (!verifyPkceS256(req.body?.code_verifier, code.cc)) {
      return oauthError(res, 400, "invalid_grant", "code_verifier nao confere");
    }
    if (!markCodeUsed(code.n, code.exp ?? 0)) return oauthError(res, 400, "invalid_grant", "Codigo ja utilizado");
    const user = await prisma.user.findUnique({ where: { id: code.sub } });
    if (!user || !user.active || passwordFingerprint(user.passwordHash) !== code.pf) {
      return oauthError(res, 400, "invalid_grant", "Usuario inativo ou senha alterada");
    }
    return issueTokens(res, client.id, user);
  }

  if (grantType === "refresh_token") {
    const refresh = verifyOAuthToken<McpTokenPayload>(env.jwtSecret, "refresh", req.body?.refresh_token);
    if (!refresh || refresh.cid !== client.id) return oauthError(res, 400, "invalid_grant", "Refresh token invalido ou expirado");
    const user = await prisma.user.findUnique({ where: { id: refresh.sub } });
    if (!user || !user.active || passwordFingerprint(user.passwordHash) !== refresh.pf) {
      return oauthError(res, 400, "invalid_grant", "Usuario inativo ou senha alterada");
    }
    return issueTokens(res, client.id, user);
  }

  return oauthError(res, 400, "unsupported_grant_type", "Use authorization_code ou refresh_token");
});
