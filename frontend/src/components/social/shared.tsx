import { api } from "../../api/client";
import { Badge } from "../ui";

export type PostStatus =
  | "PLANNED"
  | "GENERATING"
  | "PENDING_APPROVAL"
  | "CHANGES_REQUESTED"
  | "APPROVED"
  | "PUBLISHING"
  | "PUBLISHED"
  | "PARTIALLY_PUBLISHED"
  | "FAILED"
  | "REJECTED"
  | "CANCELED";
export type Format = "FEED_4_5" | "FEED_1_1" | "CAROUSEL" | "REELS" | "STORY";
export type Network = "INSTAGRAM" | "FACEBOOK";
export type Segment = "FUNERAL" | "PET" | "INSTITUCIONAL";

export interface Media {
  id: string;
  kind: "IMAGE" | "VIDEO";
  url: string;
  position: number;
  source: string;
}

export interface Publication {
  id: string;
  network: Network;
  status: "PENDING" | "PUBLISHING" | "PUBLISHED" | "FAILED" | "SKIPPED";
  permalink: string | null;
  lastError: string | null;
  publishedAt: string | null;
  attempts: number;
  insights: Record<string, number> | null;
  account: { id: string; label: string; network: Network };
}

export interface ReviewNote {
  severity: "bloqueante" | "atencao" | "ok";
  message: string;
}

export const IMAGE_STYLES: Record<string, string> = {
  PROFESSIONAL: "Profissional (atual)",
  ANIMATION_3D: "Animação 3D (estilo Disney/Pixar)",
  REALISTIC: "Realista",
};

export interface SocialPost {
  id: string;
  plannedDate: string;
  scheduledAt: string | null;
  status: PostStatus;
  version: number;
  segment: Segment;
  pillar: string;
  format: Format;
  networks: Network[];
  topic: string;
  angle: string | null;
  title: string | null;
  caption: string | null;
  cta: string | null;
  hashtags: string[];
  overlayTexts: Array<{ headline: string; body?: string }>;
  videoScript: string | null;
  rationale: string | null;
  researchRefs: Array<{ title: string; url: string | null; source: string }>;
  reviewNotes: ReviewNote[];
  pendingFeedback: string | null;
  imageStyle: string | null;
  approvedAt: string | null;
  rejectedReason: string | null;
  lastError: string | null;
  notifiedAt: string | null;
  media: Media[];
  publications: Publication[];
  blockingNotes: number;
  revisions?: Array<{ id: string; version: number; action: string; note: string | null; userName: string | null; createdAt: string }>;
}

export const STATUS: Record<PostStatus, { label: string; color: string }> = {
  PLANNED: { label: "Pauta planejada", color: "#667085" },
  GENERATING: { label: "Criando...", color: "#2C8377" },
  PENDING_APPROVAL: { label: "Aguardando aprovação", color: "#C9A24B" },
  CHANGES_REQUESTED: { label: "Ajustando", color: "#A8822E" },
  APPROVED: { label: "Aprovado — agendado", color: "#1A5450" },
  PUBLISHING: { label: "Publicando...", color: "#2C8377" },
  PUBLISHED: { label: "Publicado", color: "#1B7A4C" },
  PARTIALLY_PUBLISHED: { label: "Publicado parcialmente", color: "#B54708" },
  FAILED: { label: "Falhou", color: "#B42318" },
  REJECTED: { label: "Reprovado", color: "#667085" },
  CANCELED: { label: "Cancelado", color: "#98A2B3" },
};

export const SEGMENTS: Record<Segment, string> = { FUNERAL: "Funeral familiar", PET: "Pet", INSTITUCIONAL: "Institucional" };
export const FORMATS: Record<Format, string> = { FEED_4_5: "Feed 4:5", FEED_1_1: "Feed 1:1", CAROUSEL: "Carrossel", REELS: "Reels 9:16", STORY: "Stories" };
export const NETWORKS: Record<Network, string> = { INSTAGRAM: "Instagram", FACEBOOK: "Facebook" };

export const mediaUrl = (url: string) => (url.startsWith("http") ? url : `${api.defaults.baseURL}${url}`);
export const fmtDateTime = (v: string | null) => (v ? new Date(v).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" }) : "—");
export const fmtDay = (v: string) => new Date(v).toLocaleDateString("pt-BR", { weekday: "short", day: "2-digit", month: "2-digit", timeZone: "UTC" });

export function StatusBadge({ status }: { status: PostStatus }) {
  return <Badge color={STATUS[status].color}>{STATUS[status].label}</Badge>;
}

export function PostThumb({ post, className = "" }: { post: SocialPost; className?: string }) {
  const cover = post.media.find((m) => m.kind === "IMAGE") ?? post.media[0];
  const ratio = post.format === "FEED_1_1" ? "aspect-square" : post.format === "REELS" || post.format === "STORY" ? "aspect-[9/16]" : "aspect-[4/5]";
  return (
    <div className={`${ratio} overflow-hidden rounded-lg bg-ink-100 ${className}`}>
      {cover ? (
        cover.kind === "VIDEO" ? (
          <video src={mediaUrl(cover.url)} className="h-full w-full object-cover" muted />
        ) : (
          <img src={mediaUrl(cover.url)} alt="" className="h-full w-full object-cover" loading="lazy" />
        )
      ) : (
        <div className="flex h-full items-center justify-center p-3 text-center text-xs text-ink-400">{post.status === "GENERATING" ? "Criando arte..." : "Sem arte ainda"}</div>
      )}
    </div>
  );
}
