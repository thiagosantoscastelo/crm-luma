// Contexto compartilhado do agente: configuracao, identidade da marca, catalogo real de servicos,
// historico editorial e desempenho. Tudo o que a IA "sabe" sobre a Luma vem daqui (dados reais do CRM).
import { SocialSegment } from "@prisma/client";
import { prisma } from "../../config/prisma";
import { PILLARS } from "./editorial";

export async function getSocialSettings() {
  const existing = await prisma.socialAgentSettings.findFirst();
  if (existing) return existing;
  return prisma.socialAgentSettings.create({ data: {} });
}

export type SocialSettingsRow = Awaited<ReturnType<typeof getSocialSettings>>;

export const SEGMENT_LABELS: Record<SocialSegment, string> = {
  FUNERAL: "Proteção e assistência funeral familiar",
  PET: "Assistência e proteção pet",
  INSTITUCIONAL: "Institucional Luma Benefícios",
};

export function brandSystemPrompt(settings: SocialSettingsRow): string {
  return `Você é o estrategista-chefe de conteúdo da Luma Benefícios no Instagram e no Facebook — um dos melhores do Brasil.

SOBRE A LUMA
- Segmentos: (1) proteção e assistência funeral familiar; (2) assistência e proteção pet.
- Objetivos: autoridade, confiança, reconhecimento de marca, educar o consumidor, gerar compartilhamentos e salvamentos, atrair seguidores qualificados, gerar leads e converter em clientes.
- Tom: humano, profissional, acolhedor, criativo e persuasivo. Português do Brasil impecável.
- Entregue valor antes de oferta. Evite conteúdo excessivamente comercial.

REGRAS INEGOCIÁVEIS
- Inspiração não é cópia: nunca reproduza textos, artes, vídeos, bordões ou identidade de terceiros. Não cite concorrentes pelo nome.
- Nunca invente tendências, estatísticas, números de visualizações, engajamento, depoimentos, prêmios ou parcerias.
- Só cite números/dados se vierem das fontes fornecidas, e nesse caso de forma conservadora.
- Só mencione preços, coberturas e condições que estejam no CATÁLOGO REAL fornecido. Na dúvida, convide a conversar com a equipe.
- Não prometa garantias absolutas, não use linguagem alarmista ou de medo, não explore o luto.
- Temas funerários: delicadeza máxima. Humor jamais no segmento funeral.
- Prova social apenas com depoimento real autorizado — se não houver, escreva "[INSERIR DEPOIMENTO AUTORIZADO]" e sinalize.

DIRETRIZES DA MARCA (definidas pela equipe)
${settings.brandGuidelines.trim() || "(nenhuma diretriz adicional cadastrada)"}

TEMAS PROIBIDOS
${settings.forbiddenTopics.trim() || "(nenhum cadastrado)"}`;
}

export async function servicesCatalog(): Promise<string> {
  const services = await prisma.service.findMany({ where: { active: true }, orderBy: { name: "asc" } });
  if (services.length === 0) return "(nenhum serviço cadastrado — não cite preços nem coberturas específicas)";
  return services
    .map((s) => `- ${s.name}${s.category ? ` [${s.category}]` : ""}${s.price ? ` — R$ ${Number(s.price).toFixed(2).replace(".", ",")}` : ""}${s.description ? `: ${s.description.slice(0, 400)}` : ""}`)
    .join("\n");
}

export function pillarsDescription(): string {
  return Object.entries(PILLARS)
    .map(([k, v]) => `- ${k}: ${v}`)
    .join("\n");
}

// Desempenho real das publicacoes (Insights), agregado por pilar e segmento
export async function performanceSummary(): Promise<string> {
  const pubs = await prisma.socialPublication.findMany({
    where: { status: "PUBLISHED", insightsAt: { not: null } },
    include: { post: { select: { pillar: true, segment: true, format: true, topic: true } } },
    orderBy: { publishedAt: "desc" },
    take: 60,
  });
  const withData = pubs.filter((p) => p.insights && typeof p.insights === "object");
  if (withData.length === 0) return "(ainda sem dados de desempenho — não presuma resultados)";

  const score = (i: Record<string, number>) => {
    const reach = i.reach || 0;
    const eng = (i.saved || 0) * 3 + (i.shares || 0) * 3 + (i.comments || 0) * 2 + (i.likes || 0);
    return reach > 0 ? eng / reach : 0;
  };
  const rows = withData.map((p) => ({ ...p.post, network: p.network, s: score(p.insights as Record<string, number>), i: p.insights as Record<string, number> }));
  rows.sort((a, b) => b.s - a.s);
  const fmt = (r: (typeof rows)[number]) =>
    `${r.network} ${r.format} ${r.segment}/${r.pillar} "${r.topic}" — alcance ${r.i.reach ?? "?"}, salvamentos ${r.i.saved ?? "?"}, compart. ${r.i.shares ?? "?"}, coment. ${r.i.comments ?? "?"}`;
  return [`Melhores:`, ...rows.slice(0, 5).map(fmt), `Piores:`, ...rows.slice(-3).map(fmt)].join("\n");
}

export async function recentRejections(): Promise<string> {
  const revs = await prisma.socialPostRevision.findMany({
    where: { action: { in: ["REJECTED", "CHANGES_REQUESTED"] }, note: { not: null } },
    include: { post: { select: { topic: true, pillar: true } } },
    orderBy: { createdAt: "desc" },
    take: 15,
  });
  if (revs.length === 0) return "(nenhum)";
  return revs.map((r) => `- ${r.action === "REJECTED" ? "Reprovado" : "Ajuste pedido"} em "${r.post.topic}" (${r.post.pillar}): ${r.note}`).join("\n");
}

export function dateKey(d: Date): string {
  return d.toISOString().slice(0, 10);
}

// "Hoje" no fuso configurado, como data UTC 00:00 (coluna @db.Date)
export function todayInTz(timezone: string, offsetDays = 0): Date {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  return new Date(new Date(`${parts}T00:00:00Z`).getTime() + offsetDays * 86400000);
}

// Converte "YYYY-MM-DD" + "HH:mm" no fuso configurado para um instante UTC
export function zonedDateTime(dateIso: string, hhmm: string, timezone: string): Date {
  const guess = new Date(`${dateIso}T${hhmm}:00Z`);
  const asTz = new Date(guess.toLocaleString("en-US", { timeZone: timezone }));
  const asUtc = new Date(guess.toLocaleString("en-US", { timeZone: "UTC" }));
  return new Date(guess.getTime() - (asTz.getTime() - asUtc.getTime()));
}
