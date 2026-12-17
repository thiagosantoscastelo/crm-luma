// Contas oficiais (Meta): conexao, gestao de token (criptografado) e verificacao.
import axios from "axios";
import { SocialNetwork } from "@prisma/client";
import { prisma } from "../../config/prisma";
import { env } from "../../config/env";
import { AppError } from "../../middlewares/errorHandler";
import { decryptSecret, encryptSecret } from "../crypto";
import { graphGet, parseGraphError } from "./publishers";

interface PageInfo {
  id: string;
  name: string;
  access_token: string;
  instagram_business_account?: { id: string; username?: string };
}

export interface ConnectInput {
  accessToken: string; // token de usuario (curto ou longo) ou token de Pagina
  appId?: string;
  appSecret?: string; // usado apenas na troca/inspecao; NAO e armazenado
  pageId?: string;
}

export async function connectMetaAccounts(input: ConnectInput) {
  let token = input.accessToken.trim();
  try {
    // Token curto -> token longo de usuario (os tokens de Pagina derivados dele nao expiram)
    if (input.appId && input.appSecret) {
      const res = await axios.get(`https://graph.facebook.com/${env.metaGraphApiVersion}/oauth/access_token`, {
        params: { grant_type: "fb_exchange_token", client_id: input.appId, client_secret: input.appSecret, fb_exchange_token: token },
        timeout: 30_000,
      });
      token = res.data.access_token;
    }

    let pages: PageInfo[];
    try {
      const res = await graphGet<{ data: PageInfo[] }>("me/accounts", token, { fields: "id,name,access_token,instagram_business_account{id,username}", limit: 100 });
      pages = res.data;
    } catch {
      // Ja e um token de Pagina
      const me = await graphGet<Omit<PageInfo, "access_token">>("me", token, { fields: "id,name,instagram_business_account{id,username}" });
      pages = [{ ...me, access_token: token }];
    }

    if (pages.length === 0) throw new AppError("Nenhuma Página encontrada para este token (confira as permissões pages_show_list / pages_manage_posts).", 422);
    const page = input.pageId ? pages.find((p) => p.id === input.pageId) : pages.length === 1 ? pages[0] : undefined;
    if (!page) {
      throw new AppError("Escolha a Página a conectar", 409, { pages: pages.map((p) => ({ id: p.id, name: p.name, instagram: p.instagram_business_account?.username ?? null })) });
    }

    let expiresAt: Date | null = null;
    let scopes: string[] = [];
    if (input.appId && input.appSecret) {
      const dbg = await graphGet<{ data: { expires_at?: number; scopes?: string[]; is_valid?: boolean } }>("debug_token", `${input.appId}|${input.appSecret}`, { input_token: page.access_token });
      if (dbg.data.expires_at && dbg.data.expires_at > 0) expiresAt = new Date(dbg.data.expires_at * 1000);
      scopes = dbg.data.scopes ?? [];
    } else {
      // Sem App ID/Secret nao ha troca por token longo: recusa tokens que vao expirar em vez de falhar dias depois
      const dbg = await graphGet<{ data: { expires_at?: number; scopes?: string[] } }>("debug_token", page.access_token, { input_token: page.access_token }).catch(() => null);
      if (dbg?.data.expires_at && dbg.data.expires_at > 0) {
        throw new AppError(
          "Este token expira em poucas horas e a publicação pararia de funcionar. Preencha o App ID e a Chave secreta do app (developers.facebook.com → seu app → Configurações → Básico) para o CRM gerar um token permanente.",
          422
        );
      }
      scopes = dbg?.data.scopes ?? [];
    }

    const encrypted = encryptSecret(page.access_token);
    const upsert = (network: SocialNetwork, externalId: string, label: string, username: string | null) =>
      prisma.socialAccount.upsert({
        where: { network_externalId: { network, externalId } },
        create: { network, externalId, pageId: page.id, label, username, accessTokenEncrypted: encrypted, tokenExpiresAt: expiresAt, scopes },
        update: { pageId: page.id, label, username, accessTokenEncrypted: encrypted, tokenExpiresAt: expiresAt, scopes, active: true },
      });

    const accounts = [await upsert("FACEBOOK", page.id, page.name, null)];
    if (page.instagram_business_account?.id) {
      const ig = page.instagram_business_account;
      accounts.push(await upsert("INSTAGRAM", ig.id, `@${ig.username ?? ig.id}`, ig.username ?? null));
    }
    for (const a of accounts) await checkAccount(a.id);
    return { accounts: accounts.map((a) => a.id), instagramLinked: Boolean(page.instagram_business_account?.id) };
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw new AppError(`Falha ao conectar com a Meta: ${parseGraphError(err).message}`, 422);
  }
}

export function accountToken(account: { accessTokenEncrypted: string }): string {
  return decryptSecret(account.accessTokenEncrypted);
}

export async function checkAccount(id: string) {
  const account = await prisma.socialAccount.findUniqueOrThrow({ where: { id } });
  const token = accountToken(account);
  let ok = true;
  let message: string;
  const capabilities: Record<string, unknown> = {};
  try {
    if (account.network === "INSTAGRAM") {
      const info = await graphGet<{ username?: string }>(account.externalId, token, { fields: "id,username" });
      const quota = await graphGet<{ data: Array<{ quota_usage?: number; config?: { quota_total?: number } }> }>(`${account.externalId}/content_publishing_limit`, token, {
        fields: "quota_usage,config",
      }).catch(() => null);
      const q = quota?.data?.[0];
      capabilities.quotaUsage = q?.quota_usage ?? null;
      capabilities.quotaTotal = q?.config?.quota_total ?? null;
      message = `Conectado como @${info.username ?? account.externalId}${q ? ` — ${q.quota_usage ?? 0}/${q.config?.quota_total ?? "?"} publicações nas últimas 24h` : ""}`;
    } else {
      const info = await graphGet<{ name?: string }>(account.externalId, token, { fields: "id,name" });
      message = `Conectado à Página ${info.name ?? account.externalId}`;
    }
    if (account.tokenExpiresAt && account.tokenExpiresAt.getTime() - Date.now() < 7 * 86400000) {
      message += ` — ATENÇÃO: token expira em ${account.tokenExpiresAt.toLocaleDateString("pt-BR")}`;
    }
  } catch (err) {
    ok = false;
    message = parseGraphError(err).message;
  }
  return prisma.socialAccount.update({ where: { id }, data: { lastCheckAt: new Date(), lastCheckOk: ok, lastCheckMessage: message, capabilities: capabilities as object } });
}
