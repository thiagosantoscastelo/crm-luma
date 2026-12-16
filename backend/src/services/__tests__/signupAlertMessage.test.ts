import { describe, expect, it } from "vitest";
import { buildSignupAlertText, formatBRL, isNewSignup } from "../signupAlertMessage";

describe("aviso de adesao", () => {
  it("avisa quando o vinculo nasce ATIVO", () => {
    expect(isNewSignup(null, { status: "ATIVO" })).toBe(true);
  });

  it("avisa quando o vinculo passa a ATIVO numa edicao", () => {
    expect(isNewSignup({ status: "INADIMPLENTE" }, { status: "ATIVO" })).toBe(true);
  });

  it("nao avisa de novo quando o vinculo ja era ATIVO", () => {
    expect(isNewSignup({ status: "ATIVO" }, { status: "ATIVO" })).toBe(false);
  });

  it("nao avisa vinculos que nao estao ATIVO", () => {
    expect(isNewSignup(null, { status: "CANCELADO" })).toBe(false);
  });

  it("monta a mensagem com cliente, plano e valor em reais", () => {
    const text = buildSignupAlertText({
      clientName: "Maria Souza",
      clientPhone: "5511999990000",
      planName: "Plano Funeral Familia",
      value: "89.9",
      activatedOnUpdate: false,
    });
    expect(text).toContain("Nova adesão");
    expect(text).toContain("Maria Souza");
    expect(text).toContain("Plano Funeral Familia");
    expect(text).toContain(formatBRL(89.9));
  });
});
