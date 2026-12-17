// Login com Facebook (OAuth) para conectar Pagina + Instagram sem copiar token.
// O token de usuario obtido e trocado por um de longa duracao; o token de Pagina derivado dele nao expira.
import crypto from "node:crypto";
import axios from "axios";
import jwt from "jsonwebtoken";
import { prisma } from "../../config/prisma";
import { env } from "../../config/env";
import { redisConnection } from "../../config/redis";
import { AppError } from "../../middlewares/errorHandler";
import { decryptSecret, encryptSecret } from "../crypto";
import { connectMetaAccounts } from "./accounts";
import { getSocialSettings } from "./context";
import { panelUrl } from "./notifier";
import { parseGraphError } from "./publishers";

export const META_OAUTH_SCOPES = [
  "pages_show_list",
  "pages_read_engagement",
  "pages_manage_posts",
  "instagram_basic",
  "instagram_content_publish",
  "instagram_manage_insights",
  "business_management",
];

const PENDING_TTL_SECONDS = 15 * 60;
const pendingKey = (nonce: string) => `social:meta-oauth:${nonce}`;

export function metaOAuthRedirectUri(): string {
  return `${env.appBaseUrl.replace(/\/$/, "")}/social-ai-oauth/callback`;
}

export async function getMetaApp(): Promise<{ appId: string; appSecret: string } | null> {
  const s = await getSocialSettings();
  if (!s.metaAppId || !s.metaAppSecretEncrypted) return null;
  return { appId: s.metaAppId, appSecret: decryptSecret(s.metaAppSecretEncrypted) };
}

/** Valida App ID + Chave secreta na Meta (token de app) e salva a chave criptografada. */
export async function saveMetaApp(appId: string, appSecret: string | undefined, loginConfigId?: string | null) {
  const settings = await getSocialSettings();
  const secret = appSecret || (settings.metaAppSecretEncrypted && settings.metaAppId === appId ? decryptSecret(settings.metaAppSecretEncrypted) : "");
  if (!secret) throw new AppError("Informe a Chave secreta do app", 422);
  try {
    await axios.get(`https://graph.facebook.com/${env.metaGraphApiVersion}/${appId}`, {
      params: { fields: "id,name", access_token: `${appId}|${secret}` },
      timeout: 30_000,
    });
  } catch (err) {
    throw new AppError(`App ID ou Chave secreta inválidos: ${parseGraphError(err).message}`, 422);
  }
  await prisma.socialAgentSettings.update({
    where: { id: settings.id },
    data: { metaAppId: appId, metaAppSecretEncrypted: encryptSecret(secret), ...(loginConfigId !== undefined ? { metaLoginConfigId: loginConfigId } : {}) },
  });
}

export async function buildMetaLoginUrl(userId: string): Promise<string> {
  const app = await getMetaApp();
  if (!app) throw new AppError("Salve antes o App ID e a Chave secreta do app da Meta", 422);
  const { metaLoginConfigId } = await getSocialSettings();
  if (!env.appBaseUrl) throw new AppError("APP_BASE_URL não configurado no servidor", 500);
  const state = jwt.sign({ sub: userId, purpose: "meta-oauth", n: crypto.randomBytes(8).toString("hex") }, env.jwtSecret, { expiresIn: "15m" });
  const url = new URL(`https://www.facebook.com/${env.metaGraphApiVersion}/dialog/oauth`);
  url.searchParams.set("client_id", app.appId);
  url.searchParams.set("redirect_uri", metaOAuthRedirectUri());
  url.searchParams.set("state", state);
  url.searchParams.set("response_type", "code");
  if (metaLoginConfigId) {
    // Login do Facebook para Empresas: as permissoes vem da configuracao criada no app
    url.searchParams.set("config_id", metaLoginConfigId);
    url.searchParams.set("override_default_response_type", "true");
  } else {
    url.searchParams.set("auth_type", "rerequest");
    url.searchParams.set("scope", META_OAUTH_SCOPES.join(","));
  }
  return url.toString();
}

function verifyState(state: string): string {
  try {
    const payload = jwt.verify(state, env.jwtSecret) as { sub: string; purpose?: string };
    if (payload.purpose !== "meta-oauth") throw new Error("purpose");
    return payload.sub;
  } catch {
    throw new AppError("Login expirado ou inválido. Clique de novo em Conectar com Facebook.", 400);
  }
}

const settingsUrl = (params: Record<string, string>) => {
  const url = new URL(panelUrl());
  url.searchParams.set("tab", "config");
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  return url.toString();
};

/**
 * Trata o retorno do Facebook. Sempre devolve a URL do painel para onde redirecionar,
 * com ?meta=ok | ?meta=erro&msg=... | ?metaPick=<nonce> (varias Paginas: o usuario escolhe no painel).
 */
export async function handleMetaCallback(query: Record<string, unknown>): Promise<{ redirect: string; userId?: string; accounts?: string[] }> {
  try {
    if (query.error) {
      const reason = String(query.error_reason ?? query.error);
      return { redirect: settingsUrl({ meta: "erro", msg: reason === "user_denied" ? "Login cancelado no Facebook" : String(query.error_description ?? reason) }) };
    }
    const userId = verifyState(String(query.state ?? ""));
    const code = String(query.code ?? "");
    if (!code) throw new AppError("O Facebook não devolveu o código de autorização", 400);
    const app = await getMetaApp();
    if (!app) throw new AppError("App da Meta não configurado", 422);

    const exchange = await axios.get(`https://graph.facebook.com/${env.metaGraphApiVersion}/oauth/access_token`, {
      params: { client_id: app.appId, client_secret: app.appSecret, redirect_uri: metaOAuthRedirectUri(), code },
      timeout: 30_000,
    });
    const userToken: string = exchange.data.access_token;

    try {
      const result = await connectMetaAccounts({ accessToken: userToken, appId: app.appId, appSecret: app.appSecret });
      return { redirect: settingsUrl({ meta: result.instagramLinked ? "ok" : "ok-sem-instagram" }), userId, accounts: result.accounts };
    } catch (err) {
      const details = err instanceof AppError ? (err.details as { pages?: unknown } | undefined) : undefined;
      if (err instanceof AppError && err.statusCode === 409 && details?.pages) {
        const nonce = crypto.randomBytes(16).toString("hex");
        await redisConnection.set(pendingKey(nonce), JSON.stringify({ token: encryptSecret(userToken), userId, pages: details.pages }), "EX", PENDING_TTL_SECONDS);
        return { redirect: settingsUrl({ metaPick: nonce }), userId };
      }
      throw err;
    }
  } catch (err) {
    const msg = err instanceof AppError ? err.message : parseGraphError(err).message;
    return { redirect: settingsUrl({ meta: "erro", msg: msg.slice(0, 300) }) };
  }
}

export async function pendingMetaPages(nonce: string, userId: string) {
  const raw = await redisConnection.get(pendingKey(nonce));
  if (!raw) throw new AppError("A escolha da Página expirou. Clique de novo em Conectar com Facebook.", 410);
  const data = JSON.parse(raw) as { token: string; userId: string; pages: unknown };
  if (data.userId !== userId) throw new AppError("Esta conexão foi iniciada por outro usuário", 403);
  return data;
}

export async function finishMetaPick(nonce: string, pageId: string, userId: string) {
  const data = await pendingMetaPages(nonce, userId);
  const app = await getMetaApp();
  if (!app) throw new AppError("App da Meta não configurado", 422);
  const result = await connectMetaAccounts({ accessToken: decryptSecret(data.token), appId: app.appId, appSecret: app.appSecret, pageId });
  await redisConnection.del(pendingKey(nonce));
  return result;
}
