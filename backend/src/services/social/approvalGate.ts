// Portao de seguranca da publicacao. Chamado imediatamente antes de qualquer chamada de publicacao
// a uma rede social. E puro (sem I/O) para ser testado isoladamente.
//
// Regra: so publica se um ADMIN aprovou EXPRESSAMENTE exatamente esta versao do conteudo.
// Silencio, timeout, ausencia de resposta ou qualquer outro estado => NAO publica.
import { SocialFormat, SocialPostStatus } from "@prisma/client";

export interface GatePost {
  status: SocialPostStatus;
  version: number;
  format: SocialFormat;
  approvedById: string | null;
  approvedAt: Date | null;
  approvedVersion: number | null;
  caption: string | null;
}

export interface GateMedia {
  version: number;
  kind: string; // IMAGE | VIDEO | BASE
}

export type GateResult = { ok: true } | { ok: false; reason: string };

export function checkPublishable(post: GatePost, media: GateMedia[]): GateResult {
  if (post.status !== "APPROVED" && post.status !== "PUBLISHING" && post.status !== "PARTIALLY_PUBLISHED") {
    return { ok: false, reason: `Status ${post.status} não permite publicação` };
  }
  if (!post.approvedById || !post.approvedAt) {
    return { ok: false, reason: "Sem aprovação expressa registrada" };
  }
  if (post.approvedVersion === null || post.approvedVersion !== post.version) {
    return { ok: false, reason: "O conteúdo mudou depois da aprovação — é preciso aprovar a nova versão" };
  }
  if (!post.caption?.trim()) {
    return { ok: false, reason: "Legenda vazia" };
  }

  const current = media.filter((m) => m.version === post.version && m.kind !== "BASE");
  if (post.format === "REELS") {
    if (!current.some((m) => m.kind === "VIDEO")) return { ok: false, reason: "Reels sem vídeo anexado" };
  } else if (post.format === "CAROUSEL") {
    const images = current.filter((m) => m.kind === "IMAGE").length;
    if (images < 2 || images > 10) return { ok: false, reason: "Carrossel precisa de 2 a 10 imagens" };
  } else if (current.length === 0) {
    return { ok: false, reason: "Nenhuma mídia na versão aprovada" };
  }
  return { ok: true };
}

// Pode receber uma decisao humana (aprovar / pedir ajuste / reprovar)?
export function canDecide(status: SocialPostStatus): boolean {
  return status === "PENDING_APPROVAL";
}
