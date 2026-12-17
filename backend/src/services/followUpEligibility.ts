// Regras de quem pode entrar num follow-up do tipo "sem resposta do cliente".
//
// Sem estas regras, a propria mensagem do follow-up vira a ultima mensagem da conversa,
// o lead volta a contar como "sem resposta" no dia seguinte e recebe tudo de novo, todo dia.
// Aqui ficam so decisoes puras (sem banco), para poderem ser testadas.

export interface NoResponseCandidate {
  /** IA ligada na conversa. Quem desliga a IA assumiu a conversa e nao quer automacao. */
  aiEnabled: boolean;
  /** O cliente tem algum servico (plano) com status ATIVO: ja e cliente, nao e lead. */
  hasActiveService: boolean;
  /** Nome da etapa do funil em que o cliente esta, se houver. */
  funnelStageName: string | null;
  /** Quando ESTE follow-up comecou pela ultima vez para este cliente. */
  lastRunOfThisFollowUpAt: Date | null;
  /**
   * Ultima interacao real na conversa: mensagem do cliente ou da atendente (em qualquer conversa).
   * Mensagens de automacao/follow-up nao contam.
   */
  lastInteractionAt: Date | null;
}

export type NoResponseSkipReason = "ia_desligada" | "ja_e_cliente" | "ja_enviado_neste_silencio";

const ACTIVE_CLIENT_STAGE_NAMES = ["cliente ativo", "clientes ativos"];

function normalize(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .trim()
    .toLowerCase();
}

export function isActiveClientStage(stageName: string | null): boolean {
  if (!stageName) return false;
  return ACTIVE_CLIENT_STAGE_NAMES.includes(normalize(stageName));
}

/**
 * Devolve o motivo para NAO iniciar este follow-up "sem resposta" para o cliente,
 * ou null quando ele pode receber.
 *
 * Cada follow-up "sem resposta" e enviado no maximo uma vez a cada silencio do cliente:
 * so volta a valer depois que o cliente responder ou a atendente retomar a conversa.
 * Varios follow-ups (Fup 1, Fup 2, Fup 3) formam uma sequencia: o worker inicia um por vez,
 * e o tempo do proximo conta a partir da mensagem do anterior.
 */
export function noResponseSkipReason(c: NoResponseCandidate): NoResponseSkipReason | null {
  if (!c.aiEnabled) return "ia_desligada";
  if (c.hasActiveService || isActiveClientStage(c.funnelStageName)) return "ja_e_cliente";
  if (c.lastRunOfThisFollowUpAt) {
    const resumedSince =
      c.lastInteractionAt !== null && c.lastInteractionAt.getTime() > c.lastRunOfThisFollowUpAt.getTime();
    if (!resumedSince) return "ja_enviado_neste_silencio";
  }
  return null;
}
