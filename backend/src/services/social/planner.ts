// Calendario editorial: mantem os proximos N dias planejados (1 publicacao/dia), revisando a cada
// rodada as pautas ainda nao produzidas e nao tocadas por humanos, conforme pesquisa e resultados.
import { Prisma, SocialFormat, SocialNetwork, SocialSegment } from "@prisma/client";
import { prisma } from "../../config/prisma";
import { logger } from "../../config/logger";
import {
  brandSystemPrompt,
  dateKey,
  getSocialSettings,
  performanceSummary,
  pillarsDescription,
  recentRejections,
  servicesCatalog,
  todayInTz,
  zonedDateTime,
} from "./context";
import { FORMAT_SPECS, PlanSlot, validatePlan } from "./editorial";
import { generateStructured, resolveAgentModel } from "./llm";
import { latestResearch, ResearchItem } from "./research";

interface PlannedSlot extends PlanSlot {
  angle: string;
  suggestedTime: string; // HH:mm
  rationale: string;
  researchRefs: number[];
}

const PLAN_SCHEMA = {
  type: "object",
  properties: {
    slots: {
      type: "array",
      items: {
        type: "object",
        properties: {
          date: { type: "string", description: "YYYY-MM-DD" },
          segment: { type: "string", enum: ["FUNERAL", "PET", "INSTITUCIONAL"] },
          pillar: { type: "string" },
          format: { type: "string", enum: Object.keys(FORMAT_SPECS) },
          topic: { type: "string", description: "Assunto específico (não genérico)" },
          angle: { type: "string", description: "Gancho criativo / abordagem" },
          suggestedTime: { type: "string", description: "HH:mm no horário de Brasília" },
          rationale: { type: "string", description: "Justificativa estratégica" },
          researchRefs: { type: "array", items: { type: "integer" }, description: "Índices dos itens de pesquisa usados" },
        },
        required: ["date", "segment", "pillar", "format", "topic", "angle", "suggestedTime", "rationale", "researchRefs"],
      },
    },
  },
  required: ["slots"],
};

export async function updateEditorialCalendar(): Promise<{ created: number; replaced: number; issues: string[] }> {
  const settings = await getSocialSettings();
  const tz = settings.timezone;
  const start = todayInTz(tz);
  const days = Array.from({ length: settings.planningDays }, (_, i) => dateKey(new Date(start.getTime() + i * 86400000)));
  const lockUntil = dateKey(todayInTz(tz, settings.leadDays));

  // Pautas futuras ainda nao produzidas, sem intervencao humana e fora da janela de producao: podem ser revistas
  const replaceable = await prisma.socialPost.findMany({
    where: { status: "PLANNED", plannedDate: { gt: new Date(`${lockUntil}T00:00:00Z`) }, revisions: { none: {} } },
    select: { id: true },
  });
  if (replaceable.length) await prisma.socialPost.deleteMany({ where: { id: { in: replaceable.map((p) => p.id) } } });

  const existing = await prisma.socialPost.findMany({
    where: { plannedDate: { gte: new Date(start.getTime() - 30 * 86400000) }, status: { notIn: ["REJECTED", "CANCELED"] } },
    orderBy: { plannedDate: "asc" },
  });
  const occupied = new Set(existing.map((p) => dateKey(p.plannedDate)));
  const missing = days.filter((d) => !occupied.has(d));
  if (missing.length === 0) return { created: 0, replaced: replaceable.length, issues: [] };

  const history: PlanSlot[] = existing.map((p) => ({ date: dateKey(p.plannedDate), segment: p.segment, pillar: p.pillar, format: p.format, topic: p.topic }));
  const research = await latestResearch();
  const researchItems = ((research?.items as unknown as ResearchItem[]) ?? []).slice(0, 40);
  const enabledFormats = settings.enabledFormats as SocialFormat[];
  const model = await resolveAgentModel(settings.aiSettingsId);

  const basePrompt = `Planeje UMA publicação por dia para estas datas: ${missing.join(", ")}.

PILARES DISPONÍVEIS (use a chave):
${pillarsDescription()}

FORMATOS HABILITADOS: ${enabledFormats.join(", ")} (${
    enabledFormats.includes("STORY")
      ? "priorize STORY — arte vertical 9:16 publicada nos Stories do Instagram e do Facebook, sem precisar gravar vídeo — e varie com carrosséis e feed"
      : "priorize os de maior alcance, como carrosséis, e varie"
  }${enabledFormats.includes("REELS") ? "; Reels exigem que a equipe grave/envie o vídeo, então use no máximo 2 por semana" : ""}).

REGRAS DE MIX
- Alterne FUNERAL e PET de forma estratégica (nunca 3 dias seguidos do mesmo segmento); INSTITUCIONAL ocasionalmente.
- Nunca repita pilar em dias consecutivos; nunca repita assunto do histórico.
- No máximo ${settings.maxOffersPerWeek} "oferta" a cada 7 dias, e só depois de conteúdos de valor.
- Humor nunca no segmento FUNERAL.
- Aproveite datas comemorativas próximas quando fizer sentido.
- Assuntos específicos e úteis (ex.: "o que fazer nas primeiras horas após um falecimento em casa", não "dicas de funeral").

HISTÓRICO E PRÓXIMOS JÁ PLANEJADOS (não repetir):
${history.map((h) => `${h.date} ${h.segment}/${h.pillar}/${h.format}: ${h.topic}`).join("\n") || "(vazio)"}

PESQUISA RECENTE (índice: item) — use como inspiração; não invente nada além disso:
${researchItems.map((r, i) => `[${i}] ${r.type} ${r.segment}: ${r.title} — ${r.insight}${r.sourceUrl ? ` (${r.sourceName})` : ""}`).join("\n") || "(sem pesquisa)"}

DESEMPENHO REAL DAS PUBLICAÇÕES:
${await performanceSummary()}

FEEDBACK HUMANO RECENTE (evite repetir os mesmos problemas):
${await recentRejections()}

CATÁLOGO REAL DE SERVIÇOS:
${await servicesCatalog()}`;

  let slots: PlannedSlot[] = [];
  let issues: string[] = [];
  for (let attempt = 0; attempt < 2; attempt++) {
    const prompt = attempt === 0 ? basePrompt : `${basePrompt}\n\nSUA PROPOSTA ANTERIOR TEVE ESTES PROBLEMAS — corrija:\n${issues.join("\n")}`;
    const res = await generateStructured<{ slots: PlannedSlot[] }>(model, {
      system: brandSystemPrompt(settings),
      prompt,
      toolName: "salvar_calendario",
      toolDescription: "Salva o calendário editorial planejado",
      schema: PLAN_SCHEMA,
      maxTokens: 8000,
    });
    slots = res.slots.filter((s) => missing.includes(s.date));
    const found = validatePlan(history, slots, { maxOffersPerWeek: settings.maxOffersPerWeek, enabledFormats });
    issues = found.map((i) => `${i.date}: ${i.message}`);
    if (found.length === 0) break;
    if (attempt === 1) {
      const bad = new Set(found.map((i) => i.date));
      slots = slots.filter((s) => !bad.has(s.date)); // dias invalidos ficam para a proxima rodada
    }
  }

  const networks = (settings.defaultNetworks as SocialNetwork[]).filter((n) => n in SocialNetwork);
  let created = 0;
  for (const s of slots) {
    if (occupied.has(s.date)) continue;
    occupied.add(s.date);
    const time = /^\d{2}:\d{2}$/.test(s.suggestedTime) ? s.suggestedTime : "12:00";
    const refs = (s.researchRefs ?? []).map((i) => researchItems[i]).filter(Boolean);
    await prisma.socialPost.create({
      data: {
        plannedDate: new Date(`${s.date}T00:00:00Z`),
        scheduledAt: zonedDateTime(s.date, time, tz),
        segment: s.segment as SocialSegment,
        pillar: s.pillar,
        format: s.format,
        // Stories vao sempre para os Stories do Instagram e da Pagina do Facebook
        networks: s.format === "STORY" ? [SocialNetwork.INSTAGRAM, SocialNetwork.FACEBOOK] : networks,
        topic: s.topic,
        angle: s.angle,
        rationale: s.rationale,
        researchRefs: refs.map((r) => ({ title: r.title, url: r.sourceUrl ?? null, source: r.sourceName })) as Prisma.InputJsonValue,
      },
    });
    created++;
  }
  if (issues.length) logger.warn({ issues }, "LUMA SOCIAL AI: dias do calendário não planejados por violarem regras");
  return { created, replaced: replaceable.length, issues };
}
