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
  /** Quando comecou o ultimo follow-up "sem resposta" (de qualquer follow-up) deste cliente. */
  lastNoResponseRunAt: Date | null;
  /** Quando o cliente mandou a ultima mensagem (em qualquer conversa). */
  lastInboundAt: Date | null;
}

export type NoResponseSkipReason = "ia_desligada" | "ja_e_cliente" | "sem_resposta_desde_o_ultimo_follow_up";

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
 * Devolve o motivo para NAO iniciar um follow-up "sem resposta" para este cliente,
 * ou null quando ele pode receber.
 *
 * Um cliente recebe no maximo uma sequencia "sem resposta" a cada vez que fica em silencio:
 * depois de um follow-up desse tipo, so recebe outro se tiver respondido depois que ele comecou.
 * Para insistir mais vezes, use mais passos dentro do mesmo follow-up.
 */
export function noResponseSkipReason(c: NoResponseCandidate): NoResponseSkipReason | null {
  if (!c.aiEnabled) return "ia_desligada";
  if (c.hasActiveService || isActiveClientStage(c.funnelStageName)) return "ja_e_cliente";
  if (c.lastNoResponseRunAt) {
    const repliedSince = c.lastInboundAt !== null && c.lastInboundAt.getTime() > c.lastNoResponseRunAt.getTime();
    if (!repliedSince) return "sem_resposta_desde_o_ultimo_follow_up";
  }
  return null;
}
