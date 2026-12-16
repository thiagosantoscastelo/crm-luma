// Publicadores por rede (arquitetura expansivel: implemente SocialPublisher para uma nova rede e
// registre em PUBLISHERS). Usa somente APIs oficiais da Meta (Graph API / Instagram Content Publishing).
import axios from "axios";
import { SocialFormat, SocialNetwork } from "@prisma/client";
import { env } from "../../config/env";
import { parseGraphError } from "../metaAds";

const graph = (p: string) => `https://graph.facebook.com/${env.metaGraphApiVersion}/${p}`;

export async function graphGet<T = any>(path: string, token: string, params: Record<string, unknown> = {}): Promise<T> {
  const res = await axios.get(graph(path), { params: { ...params, access_token: token }, timeout: 30_000 });
  return res.data as T;
}

export async function graphPost<T = any>(path: string, token: string, body: Record<string, unknown>): Promise<T> {
  const res = await axios.post(graph(path), { ...body, access_token: token }, { timeout: 120_000 });
  return res.data as T;
}

export { parseGraphError };

export interface PublishMedia {
  kind: string; // IMAGE | VIDEO
  url: string; // URL publica (https) acessivel pela Meta
}

export interface PublishContext {
  externalId: string; // IG user id ou Page id
  token: string;
  format: SocialFormat;
  caption: string;
  media: PublishMedia[]; // ja ordenadas
  coverUrl?: string;
  containerId: string | null; // progresso de tentativa anterior
  saveContainer: (id: string) => Promise<void>;
}

export interface PublishResult {
  externalId: string;
  permalink: string | null;
}

export interface SocialPublisher {
  network: SocialNetwork;
  /** null = suportado; string = motivo de nao suportar */
  unsupportedReason(format: SocialFormat): string | null;
  publish(ctx: PublishContext): Promise<PublishResult>;
  /** Apos uma falha ambigua, verifica se a publicacao chegou a ser feita (evita duplicar). */
  findExisting(ctx: PublishContext, since: Date): Promise<PublishResult | null>;
  insights(externalId: string, token: string, format: SocialFormat): Promise<Record<string, number>>;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Story de Pagina do Facebook: somente a arte gerada pela IA (foto nao publicada + photo_stories).
async function publishFacebookStory(page: string, token: string, image?: PublishMedia): Promise<PublishResult> {
  if (!image) throw new Error("Story sem a imagem gerada pela IA");
  const photo = await graphPost<{ id: string }>(`${page}/photos`, token, { url: image.url, published: false });
  const story = await graphPost<{ success?: boolean; post_id?: string }>(`${page}/photo_stories`, token, { photo_id: photo.id });
  return { externalId: story.post_id ?? photo.id, permalink: null };
}
const normCaption = (c: string) => c.replace(/\s+/g, " ").trim().slice(0, 120);

// ------------------------------------------------------------
// Instagram (conta profissional vinculada a uma Pagina)
// ------------------------------------------------------------

async function waitContainer(id: string, token: string, maxMs: number): Promise<string> {
  const started = Date.now();
  for (;;) {
    const s = await graphGet<{ status_code?: string; status?: string }>(id, token, { fields: "status_code,status" });
    if (s.status_code === "FINISHED" || s.status_code === "PUBLISHED") return s.status_code;
    if (s.status_code === "ERROR" || s.status_code === "EXPIRED") throw new Error(`Container ${s.status_code}: ${s.status ?? ""}`);
    if (Date.now() - started > maxMs) throw new Error("Tempo esgotado aguardando o processamento da mídia pela Meta");
    await sleep(5000);
  }
}

export const instagramPublisher: SocialPublisher = {
  network: "INSTAGRAM",

  unsupportedReason() {
    return null; // feed, carrossel, Reels e Stories sao suportados pela Content Publishing API
  },

  async publish(ctx) {
    const ig = ctx.externalId;
    let creationId = ctx.containerId;

    if (creationId) {
      // Retentativa: se o container anterior ja foi publicado, recupera em vez de publicar de novo
      try {
        const status = await waitContainer(creationId, ctx.token, 60_000);
        if (status === "PUBLISHED") {
          const found = await this.findExisting(ctx, new Date(Date.now() - 48 * 3600_000));
          if (found) return found;
          throw new Error("Container já publicado, mas a mídia não foi localizada — verifique o perfil antes de tentar de novo");
        }
      } catch (err) {
        if ((err as Error).message.startsWith("Container já publicado")) throw err;
        creationId = null; // expirado/erro: cria outro
      }
    }

    if (!creationId) {
      const images = ctx.media.filter((m) => m.kind === "IMAGE");
      const video = ctx.media.find((m) => m.kind === "VIDEO");
      let body: Record<string, unknown>;

      if (ctx.format === "CAROUSEL") {
        const children: string[] = [];
        for (const img of images.slice(0, 10)) {
          const child = await graphPost<{ id: string }>(`${ig}/media`, ctx.token, { image_url: img.url, is_carousel_item: true });
          children.push(child.id);
        }
        for (const c of children) await waitContainer(c, ctx.token, 120_000);
        body = { media_type: "CAROUSEL", children: children.join(","), caption: ctx.caption };
      } else if (ctx.format === "REELS") {
        if (!video) throw new Error("Reels sem vídeo");
        body = { media_type: "REELS", video_url: video.url, caption: ctx.caption, share_to_feed: true, ...(ctx.coverUrl ? { cover_url: ctx.coverUrl } : {}) };
      } else if (ctx.format === "STORY") {
        // Story: somente a arte vertical gerada pela IA
        if (!images[0]) throw new Error("Story sem a imagem gerada pela IA");
        body = { media_type: "STORIES", image_url: images[0].url };
      } else {
        if (!images[0]) throw new Error("Sem imagem para publicar");
        body = { image_url: images[0].url, caption: ctx.caption };
      }

      const container = await graphPost<{ id: string }>(`${ig}/media`, ctx.token, body);
      creationId = container.id;
      await ctx.saveContainer(creationId);
      await waitContainer(creationId, ctx.token, ctx.format === "REELS" || (ctx.format !== "STORY" && ctx.media.some((m) => m.kind === "VIDEO")) ? 10 * 60_000 : 120_000);
    }

    const published = await graphPost<{ id: string }>(`${ig}/media_publish`, ctx.token, { creation_id: creationId });
    const info = await graphGet<{ permalink?: string }>(published.id, ctx.token, { fields: "permalink" }).catch(() => ({ permalink: undefined }));
    return { externalId: published.id, permalink: info.permalink ?? null };
  },

  async findExisting(ctx, since) {
    if (ctx.format === "STORY") return null; // stories nao tem legenda para comparar
    const list = await graphGet<{ data: Array<{ id: string; caption?: string; permalink?: string; timestamp: string }> }>(`${ctx.externalId}/media`, ctx.token, {
      fields: "id,caption,permalink,timestamp",
      limit: 10,
    });
    const target = normCaption(ctx.caption);
    const hit = list.data.find((m) => new Date(m.timestamp) >= since && normCaption(m.caption ?? "") === target);
    return hit ? { externalId: hit.id, permalink: hit.permalink ?? null } : null;
  },

  async insights(externalId, token, format): Promise<Record<string, number>> {
    const metrics =
      format === "REELS"
        ? ["reach", "likes", "comments", "saved", "shares", "views", "total_interactions"]
        : format === "STORY"
          ? ["reach", "replies", "shares", "total_interactions"]
          : ["reach", "likes", "comments", "saved", "shares", "total_interactions"];
    // Metricas disponiveis variam por tipo de midia e versao da API: tenta o conjunto e, se falhar, uma a uma
    const read = async (list: string[]) => {
      const res = await graphGet<{ data: Array<{ name: string; values?: Array<{ value: number }>; total_value?: { value: number } }> }>(`${externalId}/insights`, token, { metric: list.join(",") });
      return Object.fromEntries(res.data.map((d) => [d.name, d.total_value?.value ?? d.values?.[0]?.value ?? 0]));
    };
    try {
      return await read(metrics);
    } catch {
      const out: Record<string, number> = {};
      for (const m of metrics) {
        try {
          Object.assign(out, await read([m]));
        } catch {
          /* metrica indisponivel para esta midia */
        }
      }
      return out;
    }
  },
};

// ------------------------------------------------------------
// Facebook (Pagina)
// ------------------------------------------------------------

export const facebookPublisher: SocialPublisher = {
  network: "FACEBOOK",

  unsupportedReason() {
    return null; // feed, carrossel, video e Stories de Pagina
  },

  async publish(ctx) {
    const page = ctx.externalId;
    const images = ctx.media.filter((m) => m.kind === "IMAGE");
    const video = ctx.media.find((m) => m.kind === "VIDEO");
    await ctx.saveContainer(`attempt:${Date.now()}`); // marca tentativa iniciada (para recuperacao)

    if (ctx.format === "STORY") return publishFacebookStory(page, ctx.token, images[0]);
    if (video) {
      const res = await graphPost<{ id: string }>(`${page}/videos`, ctx.token, { file_url: video.url, description: ctx.caption });
      return { externalId: res.id, permalink: `https://www.facebook.com/${res.id}` };
    }
    if (images.length > 1) {
      const ids: string[] = [];
      for (const img of images.slice(0, 10)) {
        const photo = await graphPost<{ id: string }>(`${page}/photos`, ctx.token, { url: img.url, published: false });
        ids.push(photo.id);
      }
      const res = await graphPost<{ id: string }>(`${page}/feed`, ctx.token, { message: ctx.caption, attached_media: ids.map((id) => ({ media_fbid: id })) });
      const info = await graphGet<{ permalink_url?: string }>(res.id, ctx.token, { fields: "permalink_url" }).catch(() => ({ permalink_url: undefined }));
      return { externalId: res.id, permalink: info.permalink_url ?? null };
    }
    if (!images[0]) throw new Error("Sem imagem para publicar");
    const res = await graphPost<{ id: string; post_id?: string }>(`${page}/photos`, ctx.token, { url: images[0].url, caption: ctx.caption, published: true });
    const postId = res.post_id ?? res.id;
    const info = await graphGet<{ permalink_url?: string }>(postId, ctx.token, { fields: "permalink_url" }).catch(() => ({ permalink_url: undefined }));
    return { externalId: postId, permalink: info.permalink_url ?? null };
  },

  async findExisting(ctx, since) {
    if (ctx.format === "STORY") return null; // stories nao tem legenda para comparar
    const list = await graphGet<{ data: Array<{ id: string; message?: string; permalink_url?: string; created_time: string }> }>(`${ctx.externalId}/posts`, ctx.token, {
      fields: "id,message,permalink_url,created_time",
      limit: 10,
    });
    const target = normCaption(ctx.caption);
    const hit = list.data.find((p) => new Date(p.created_time) >= since && normCaption(p.message ?? "") === target);
    return hit ? { externalId: hit.id, permalink: hit.permalink_url ?? null } : null;
  },

  async insights(externalId, token, format): Promise<Record<string, number>> {
    if (format === "STORY") return {}; // Stories de Pagina nao expoem reacoes/comentarios por esta consulta
    const d = await graphGet<any>(externalId, token, { fields: "reactions.summary(true).limit(0),comments.summary(true).limit(0),shares" });
    return { likes: d.reactions?.summary?.total_count ?? 0, comments: d.comments?.summary?.total_count ?? 0, shares: d.shares?.count ?? 0 };
  },
};

export const PUBLISHERS: Record<SocialNetwork, SocialPublisher> = {
  INSTAGRAM: instagramPublisher,
  FACEBOOK: facebookPublisher,
};
