import crypto from "node:crypto";
import { describe, expect, it } from "vitest";
import { generateRandomPassword, isLegacyDefaultPassword, newPasswordProblem } from "../passwordPolicy";

describe("regras de senha", () => {
  it("nao confunde senhas comuns com a senha padrao antiga", () => {
    expect(isLegacyDefaultPassword("")).toBe(false);
    expect(isLegacyDefaultPassword("uma-senha-qualquer")).toBe(false);
  });

  it("recusa senha curta", () => {
    expect(newPasswordProblem("abc")).toMatch(/pelo menos 8/);
    expect(newPasswordProblem("abcdef", 6)).toBeNull();
  });

  it("aceita senha longa que nao e a padrao", () => {
    expect(newPasswordProblem("Luma-" + crypto.randomBytes(6).toString("hex"))).toBeNull();
  });

  it("gera senhas aleatorias longas e diferentes", () => {
    const a = generateRandomPassword();
    const b = generateRandomPassword();
    expect(a).not.toBe(b);
    expect(a.length).toBeGreaterThanOrEqual(20);
    expect(isLegacyDefaultPassword(a)).toBe(false);
  });
});
