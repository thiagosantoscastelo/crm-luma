import { prisma } from "../config/prisma";

// Etapas do funil usadas pelo fluxo automatico de follow-up.
// A busca e por nome, ignorando maiusculas, acentos e espacos ("FUPs", "fups", "FUP" etc.).
const FUPS_ALIASES = ["fups", "fup", "followups", "followup"];
const NEW_LEAD_ALIASES = ["novolead", "novoslead", "novosleads"];

function normalize(name: string): string {
  return name
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

async function findStageIdByAliases(aliases: string[]): Promise<string | null> {
  const stages = await prisma.funnelStage.findMany({ select: { id: true, name: true }, orderBy: { order: "asc" } });
  return stages.find((s) => aliases.includes(normalize(s.name)))?.id ?? null;
}

/** Etapa "FUPs". Se ainda nao existir no funil, e criada no final. */
export async function getFupsStageId(): Promise<string> {
  const existing = await findStageIdByAliases(FUPS_ALIASES);
  if (existing) return existing;
  const last = await prisma.funnelStage.findFirst({ orderBy: { order: "desc" }, select: { order: true } });
  const created = await prisma.funnelStage.create({
    data: { name: "FUPs", order: (last?.order ?? -1) + 1, color: "#C9A24B" },
  });
  return created.id;
}

/** Etapa "Novo Lead" (null se nao existir no funil). */
export async function getNewLeadStageId(): Promise<string | null> {
  return findStageIdByAliases(NEW_LEAD_ALIASES);
}
