// Plano de interesse do lead: a IA do atendimento marca qual plano/servico o lead disse que quer
// (e troca quando ele muda de ideia). Aqui fica so a logica pura (sem banco), para ser testada.

export interface PlanCandidate {
  id: string;
  name: string;
  category: string | null;
  price: unknown; // Decimal do Prisma, number ou null
}

/** Nome do campo que a IA preenche na ferramenta de resposta. */
export const CHOSEN_PLAN_FIELD = "plano_escolhido_id";

function formatPrice(price: unknown): string {
  if (price === null || price === undefined || price === "") return "";
  const value = Number(price);
  if (!Number.isFinite(value)) return "";
  return ` — R$ ${value.toFixed(2).replace(".", ",")}`;
}

/** Trecho do prompt com os planos disponiveis, o plano ja marcado e as regras de quando marcar. */
export function buildPlansContext(plans: PlanCandidate[], currentPlanId: string | null): string {
  if (plans.length === 0) return "";
  const items = plans
    .map((p) => `- [id: ${p.id}] ${p.name}${p.category ? ` (${p.category})` : ""}${formatPrice(p.price)}`)
    .join("\n");
  const current = plans.find((p) => p.id === currentPlanId);
  const currentLine = current ? `Plano já marcado para este lead: ${current.name} [id: ${current.id}].` : "Este lead ainda não tem plano marcado.";
  return (
    `\n\nPLANOS E SERVIÇOS (para registrar o que o lead quer contratar):\n${items}\n${currentLine}\n\n` +
    `Regras para "${CHOSEN_PLAN_FIELD}":\n` +
    `- Preencha com o id do plano SOMENTE quando, nas mensagens mais recentes, o cliente disser claramente qual plano ou serviço quer ` +
    `(ex.: "quero o Plus", "vou fechar o Prime", "prefiro o mais barato" quando só houver um mais barato).\n` +
    `- Se o cliente já tinha um plano marcado e disser que quer trocar por outro, preencha com o id do novo plano.\n` +
    `- Pergunta de preço, pedido de comparação ou dúvida ("qual a diferença?", "quanto custa o Prime?") NÃO é escolha: deixe vazio.\n` +
    `- Se a escolha não mudou desde o plano já marcado, deixe vazio.\n` +
    `- Na dúvida, deixe vazio. Nunca comente com o cliente que o plano foi marcado no sistema.`
  );
}

/** Propriedade extra da ferramenta de resposta (so existe quando ha planos ativos). */
export function chosenPlanToolProperty(plans: PlanCandidate[]): Record<string, unknown> | null {
  if (plans.length === 0) return null;
  return {
    type: "string",
    enum: plans.map((p) => p.id),
    description:
      "Id do plano/serviço (da lista PLANOS E SERVIÇOS) que o cliente disse claramente que quer contratar, ou para o qual quer trocar. Omita quando ele não escolheu nem trocou.",
  };
}

/** Le o id escolhido nos argumentos da ferramenta (string vazia ou ausente = nenhum). */
export function readChosenPlanId(args: Record<string, unknown> | null | undefined): string | null {
  const raw = args?.[CHOSEN_PLAN_FIELD];
  if (typeof raw !== "string") return null;
  const id = raw.trim();
  return id.length > 0 ? id : null;
}

/**
 * Decide se o plano de interesse do lead deve mudar.
 * Retorna o id a gravar, ou null quando nao ha nada a fazer (nenhuma escolha, id desconhecido/inativo ou mesmo plano).
 */
export function resolvePlanChange(chosenId: string | null, plans: PlanCandidate[], currentPlanId: string | null): string | null {
  if (!chosenId) return null;
  if (!plans.some((p) => p.id === chosenId)) return null;
  if (chosenId === currentPlanId) return null;
  return chosenId;
}

/** Agrupa os leads por plano de interesse para o Dashboard (planos sem lead ficam de fora; maior contagem primeiro). */
export function summarizeInterestByPlan(
  groups: Array<{ interestServiceId: string | null; count: number }>,
  services: Array<{ id: string; name: string }>
): Array<{ id: string; name: string; count: number }> {
  const names = new Map(services.map((s) => [s.id, s.name]));
  return groups
    .filter((g): g is { interestServiceId: string; count: number } => Boolean(g.interestServiceId) && g.count > 0)
    .map((g) => ({ id: g.interestServiceId, name: names.get(g.interestServiceId) ?? "Plano removido", count: g.count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, "pt-BR"));
}
