// Regras editoriais puras do LUMA SOCIAL AI (sem I/O — cobertas por testes).
import { SocialFormat, SocialSegment } from "@prisma/client";

export const PILLARS = {
  educativo: "Conteúdo educativo",
  curiosidade: "Curiosidade",
  dica_pratica: "Dica prática",
  emocional: "Conteúdo emocional",
  cotidiano: "História / situação do cotidiano",
  identificacao: "Conteúdo de identificação",
  humor: "Humor leve",
  mitos_verdades: "Mitos e verdades",
  pergunta: "Pergunta para comentários",
  autoridade: "Autoridade",
  prova_social: "Prova social (somente autorizada)",
  beneficios: "Apresentação dos benefícios",
  oferta: "Oferta / campanha comercial",
} as const;

export type Pillar = keyof typeof PILLARS;
export const PILLAR_KEYS = Object.keys(PILLARS) as Pillar[];

// Pilares que vendem diretamente — limitados por semana (valor antes da oferta)
export const COMMERCIAL_PILLARS: Pillar[] = ["oferta"];
// Pilares que exigem insumo humano real (ex.: depoimento autorizado) — o agente nunca inventa
export const HUMAN_INPUT_PILLARS: Pillar[] = ["prova_social"];

export const FORMAT_SPECS: Record<SocialFormat, { width: number; height: number; label: string }> = {
  FEED_4_5: { width: 1080, height: 1350, label: "Feed 4:5" },
  FEED_1_1: { width: 1080, height: 1080, label: "Feed 1:1" },
  CAROUSEL: { width: 1080, height: 1350, label: "Carrossel 4:5" },
  REELS: { width: 1080, height: 1920, label: "Reels 9:16" },
  STORY: { width: 1080, height: 1920, label: "Stories 9:16" },
};

// ------------------------------------------------------------
// Datas comemorativas (fonte interna fixa — nao depende de IA)
// ------------------------------------------------------------

export interface SeasonalDate {
  date: string; // YYYY-MM-DD
  name: string;
  segment: SocialSegment;
  note: string;
}

function nthWeekdayOfMonth(year: number, month: number, weekday: number, nth: number): Date {
  const first = new Date(Date.UTC(year, month, 1));
  const offset = (weekday - first.getUTCDay() + 7) % 7;
  return new Date(Date.UTC(year, month, 1 + offset + (nth - 1) * 7));
}

function fixed(year: number, month: number, day: number) {
  return new Date(Date.UTC(year, month - 1, day));
}

const iso = (d: Date) => d.toISOString().slice(0, 10);

export function seasonalDatesForYear(year: number): SeasonalDate[] {
  // Black Friday: dia seguinte a 4a quinta-feira de novembro
  const thanksgiving = nthWeekdayOfMonth(year, 10, 4, 4);
  const blackFriday = new Date(thanksgiving.getTime() + 86400000);

  const list: Array<[Date, string, SocialSegment, string]> = [
    [fixed(year, 1, 1), "Ano Novo", "INSTITUCIONAL", "Planejamento e cuidado com a família no novo ano"],
    [fixed(year, 3, 8), "Dia Internacional da Mulher", "INSTITUCIONAL", "Homenagem respeitosa, sem apelo comercial"],
    [fixed(year, 3, 14), "Dia Nacional dos Animais", "PET", "Cuidado e bem-estar animal"],
    [fixed(year, 3, 15), "Dia do Consumidor", "INSTITUCIONAL", "Direitos e transparência na contratação"],
    [fixed(year, 4, 4), "Dia Mundial dos Animais de Rua", "PET", "Adoção responsável"],
    [fixed(year, 4, 7), "Dia Mundial da Saúde", "INSTITUCIONAL", "Prevenção e cuidado"],
    [nthWeekdayOfMonth(year, 4, 0, 2), "Dia das Mães", "FUNERAL", "Afeto, legado e proteção da família (tom delicado)"],
    [fixed(year, 5, 15), "Dia Internacional da Família", "FUNERAL", "Proteção familiar e planejamento"],
    [fixed(year, 6, 12), "Dia dos Namorados", "PET", "Pets como parte da família / amor incondicional"],
    [fixed(year, 7, 26), "Dia dos Avós", "FUNERAL", "Memória, histórias de família (tom acolhedor)"],
    [fixed(year, 8, 8), "Dia Internacional do Gato", "PET", "Curiosidades e cuidados com gatos"],
    [nthWeekdayOfMonth(year, 7, 0, 2), "Dia dos Pais", "FUNERAL", "Cuidado com quem cuida (tom delicado)"],
    [fixed(year, 8, 26), "Dia Internacional do Cachorro", "PET", "Curiosidades e cuidados com cães"],
    [fixed(year, 9, 9), "Dia do Médico Veterinário", "PET", "Valorização do veterinário, prevenção"],
    [fixed(year, 10, 1), "Dia Nacional da Pessoa Idosa", "FUNERAL", "Respeito, cuidado e planejamento"],
    [fixed(year, 10, 4), "Dia Mundial dos Animais", "PET", "Bem-estar animal"],
    [fixed(year, 10, 12), "Dia das Crianças", "PET", "Crianças e pets / responsabilidade"],
    [fixed(year, 11, 2), "Finados", "FUNERAL", "Memória e homenagem — tom extremamente respeitoso, sem oferta"],
    [blackFriday, "Black Friday", "INSTITUCIONAL", "Somente se houver campanha real aprovada"],
    [fixed(year, 12, 25), "Natal", "INSTITUCIONAL", "Família, gratidão e união"],
    [fixed(year, 12, 31), "Véspera de Ano Novo", "INSTITUCIONAL", "Retrospectiva e gratidão"],
  ];
  return list.map(([d, name, segment, note]) => ({ date: iso(d), name, segment, note }));
}

export function seasonalDatesBetween(from: Date, days: number): SeasonalDate[] {
  const start = iso(from);
  const end = iso(new Date(from.getTime() + days * 86400000));
  const years = new Set([from.getUTCFullYear(), new Date(from.getTime() + days * 86400000).getUTCFullYear()]);
  return [...years]
    .flatMap((y) => seasonalDatesForYear(y))
    .filter((d) => d.date >= start && d.date <= end)
    .sort((a, b) => a.date.localeCompare(b.date));
}

// ------------------------------------------------------------
// Validacao do calendario (mix, repeticao, adequacao)
// ------------------------------------------------------------

export interface PlanSlot {
  date: string; // YYYY-MM-DD
  segment: SocialSegment;
  pillar: string;
  format: SocialFormat;
  topic: string;
}

export interface PlanIssue {
  date: string;
  message: string;
}

const STOPWORDS = new Set(["de", "da", "do", "das", "dos", "e", "a", "o", "as", "os", "um", "uma", "para", "pra", "com", "no", "na", "em", "que", "seu", "sua", "como", "por", "ao"]);

export function topicTokens(topic: string): Set<string> {
  return new Set(
    topic
      .toLowerCase()
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .replace(/[^a-z0-9\s]/g, " ")
      .split(/\s+/)
      .filter((t) => t.length > 2 && !STOPWORDS.has(t))
  );
}

export function topicSimilarity(a: string, b: string): number {
  const ta = topicTokens(a);
  const tb = topicTokens(b);
  if (ta.size === 0 || tb.size === 0) return 0;
  let inter = 0;
  ta.forEach((t) => tb.has(t) && inter++);
  return inter / (ta.size + tb.size - inter);
}

export const SIMILARITY_THRESHOLD = 0.5;

/**
 * Valida a sequencia (historico recente + novos slots, em ordem de data).
 * Retorna problemas apenas dos novos slots.
 */
export function validatePlan(
  history: PlanSlot[],
  slots: PlanSlot[],
  opts: { maxOffersPerWeek: number; enabledFormats: SocialFormat[] }
): PlanIssue[] {
  const issues: PlanIssue[] = [];
  const all = [...history, ...slots].sort((a, b) => a.date.localeCompare(b.date));
  const newDates = new Set(slots.map((s) => s.date));

  all.forEach((slot, i) => {
    if (!newDates.has(slot.date)) return;
    const prev = all[i - 1];
    const prev2 = all[i - 2];

    if (!(slot.pillar in PILLARS)) issues.push({ date: slot.date, message: `Pilar desconhecido: ${slot.pillar}` });
    if (!opts.enabledFormats.includes(slot.format)) issues.push({ date: slot.date, message: `Formato ${slot.format} não está habilitado` });
    if (slot.pillar === "humor" && slot.segment === "FUNERAL") {
      issues.push({ date: slot.date, message: "Humor não é adequado ao segmento funeral" });
    }
    if (prev && prev.pillar === slot.pillar) {
      issues.push({ date: slot.date, message: `Pilar "${slot.pillar}" repetido em dias seguidos` });
    }
    if (prev && prev2 && prev.segment === slot.segment && prev2.segment === slot.segment) {
      issues.push({ date: slot.date, message: `Três dias seguidos do segmento ${slot.segment}` });
    }

    // Ofertas: no maximo N por janela de 7 dias terminando neste slot
    if (COMMERCIAL_PILLARS.includes(slot.pillar as Pillar)) {
      const windowStart = new Date(new Date(slot.date).getTime() - 6 * 86400000).toISOString().slice(0, 10);
      const offers = all.filter((s) => s.date >= windowStart && s.date <= slot.date && COMMERCIAL_PILLARS.includes(s.pillar as Pillar));
      if (offers.length > opts.maxOffersPerWeek) {
        issues.push({ date: slot.date, message: `Mais de ${opts.maxOffersPerWeek} oferta(s) em 7 dias — entregue valor antes de vender` });
      }
    }

    // Assunto repetido em relacao a qualquer outro slot (historico ou novo)
    const dup = all.find((other) => other !== slot && topicSimilarity(other.topic, slot.topic) >= SIMILARITY_THRESHOLD);
    if (dup) issues.push({ date: slot.date, message: `Assunto muito parecido com o de ${dup.date}: "${dup.topic}"` });
  });

  return issues;
}

// Hashtags: normaliza, remove duplicadas e limita (o Instagram aceita ate 30; usamos poucas e relevantes)
export function normalizeHashtags(tags: string[], max = 8): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of tags) {
    const clean = raw
      .trim()
      .replace(/^#+/, "")
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .replace(/[^A-Za-z0-9_]/g, "");
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(`#${clean}`);
    if (out.length >= max) break;
  }
  return out;
}

export function buildFinalCaption(caption: string, cta: string | null, hashtags: string[]): string {
  const parts = [caption.trim()];
  if (cta && !caption.includes(cta.trim())) parts.push(cta.trim());
  if (hashtags.length) parts.push(hashtags.join(" "));
  return parts.filter(Boolean).join("\n\n").slice(0, 2200); // limite de legenda do Instagram
}
