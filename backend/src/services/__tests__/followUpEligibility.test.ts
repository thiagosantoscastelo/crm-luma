import { describe, expect, it } from "vitest";
import { isActiveClientStage, noResponseSkipReason, NoResponseCandidate } from "../followUpEligibility";

const base: NoResponseCandidate = {
  aiEnabled: true,
  hasActiveService: false,
  funnelStageName: "Novo Lead",
  lastRunOfThisFollowUpAt: null,
  lastInteractionAt: null,
};
const day = (d: number) => new Date(Date.UTC(2026, 11, d, 12));

describe("quem entra no follow-up sem resposta", () => {
  it("lead que nunca recebeu este follow-up pode receber", () => {
    expect(noResponseSkipReason(base)).toBeNull();
  });

  it("nao reenvia o mesmo follow-up para quem continua sem responder", () => {
    expect(noResponseSkipReason({ ...base, lastRunOfThisFollowUpAt: day(15), lastInteractionAt: day(10) })).toBe(
      "ja_enviado_neste_silencio"
    );
    expect(noResponseSkipReason({ ...base, lastRunOfThisFollowUpAt: day(15), lastInteractionAt: null })).toBe(
      "ja_enviado_neste_silencio"
    );
  });

  it("volta a poder receber depois que o cliente responde ou a atendente retoma", () => {
    expect(noResponseSkipReason({ ...base, lastRunOfThisFollowUpAt: day(10), lastInteractionAt: day(12) })).toBeNull();
  });

  it("nao manda para quem ja tem plano ativo", () => {
    expect(noResponseSkipReason({ ...base, hasActiveService: true })).toBe("ja_e_cliente");
  });

  it("nao manda para quem esta na etapa Cliente Ativo, mesmo sem plano cadastrado", () => {
    expect(noResponseSkipReason({ ...base, funnelStageName: "Cliente Ativo" })).toBe("ja_e_cliente");
    expect(isActiveClientStage("  cliente ATIVO ")).toBe(true);
    expect(isActiveClientStage("Proposta Enviada")).toBe(false);
    expect(isActiveClientStage(null)).toBe(false);
  });

  it("nao manda quando a IA da conversa foi desligada", () => {
    expect(noResponseSkipReason({ ...base, aiEnabled: false })).toBe("ia_desligada");
  });
});
