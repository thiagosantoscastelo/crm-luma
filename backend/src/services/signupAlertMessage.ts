// Regras puras do aviso de nova adesao (sem banco), para poder testar.

export interface SubscriptionStatusSnapshot {
  status: string;
}

// Avisa quando o vinculo passa a ATIVO: criado ja ativo, ou reativado/ativado depois.
export function isNewSignup(before: SubscriptionStatusSnapshot | null, after: SubscriptionStatusSnapshot): boolean {
  return after.status === "ATIVO" && before?.status !== "ATIVO";
}

export interface SignupAlertData {
  clientName: string;
  clientPhone: string;
  planName: string;
  value: number | string | { toString(): string };
  // true quando o vinculo ja existia e passou a ATIVO depois (edicao no painel)
  activatedOnUpdate: boolean;
}

export function formatBRL(value: SignupAlertData["value"]): string {
  const number = typeof value === "number" ? value : Number(value.toString());
  if (!Number.isFinite(number)) return String(value);
  return number.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

export function buildSignupAlertText(data: SignupAlertData): string {
  return [
    data.activatedOnUpdate ? "*Plano ativado na Luma Benefícios*" : "*Nova adesão na Luma Benefícios*",
    "",
    `*Cliente:* ${data.clientName}`,
    `*Telefone:* ${data.clientPhone}`,
    `*Plano:* ${data.planName}`,
    `*Valor:* ${formatBRL(data.value)}`,
  ].join("\n");
}
