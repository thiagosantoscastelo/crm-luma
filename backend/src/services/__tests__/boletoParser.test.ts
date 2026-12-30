import { describe, expect, it } from "vitest";
import { dueDateFromFactor, findBoletoCodesInText, parseBoletoCode } from "../boletoParser";

const TODAY = new Date("2026-12-30T12:00:00Z");

// Codigos publicados pelo Inter para o sandbox.
const SANDBOX_BANK = "03395988500000666539201493990000372830030102";
const SANDBOX_CONVENIO = "82670000000653301602023123106000000002830894";

/** Monta a linha digitavel (47) a partir do codigo de barras (44), calculando os DVs dos blocos. */
function toDigitableLine(barcode: string): string {
  const mod10 = (d: string) => {
    let s = 0;
    let w = 2;
    for (let i = d.length - 1; i >= 0; i--) {
      let p = Number(d[i]) * w;
      if (p > 9) p = Math.floor(p / 10) + (p % 10);
      s += p;
      w = w === 2 ? 1 : 2;
    }
    return (10 - (s % 10)) % 10;
  };
  const f1 = barcode.slice(0, 4) + barcode.slice(19, 24);
  const f2 = barcode.slice(24, 34);
  const f3 = barcode.slice(34, 44);
  return `${f1}${mod10(f1)}${f2}${mod10(f2)}${f3}${mod10(f3)}${barcode[4]}${barcode.slice(5, 19)}`;
}

describe("parseBoletoCode", () => {
  it("le o codigo de barras bancario do sandbox do Inter", () => {
    const r = parseBoletoCode(SANDBOX_BANK, TODAY);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.boleto.kind).toBe("BOLETO");
    expect(r.boleto.amount).toBe(666.53);
    expect(r.boleto.dueDate).toBe("2024-10-30");
  });

  it("le a linha digitavel com pontos e espacos e chega ao mesmo codigo de barras", () => {
    const line = toDigitableLine(SANDBOX_BANK);
    const formatted = `${line.slice(0, 5)}.${line.slice(5, 10)} ${line.slice(10, 15)}.${line.slice(15, 21)} ${line.slice(21, 26)}.${line.slice(26, 32)} ${line[32]} ${line.slice(33)}`;
    const r = parseBoletoCode(formatted, TODAY);
    expect(r.ok && r.boleto.barcode).toBe(SANDBOX_BANK);
    expect(r.ok && r.boleto.digitableLine).toBe(line);
  });

  it("recusa linha digitavel com digito trocado", () => {
    const line = toDigitableLine(SANDBOX_BANK);
    const wrong = line.slice(0, 3) + ((Number(line[3]) + 1) % 10) + line.slice(4);
    expect(parseBoletoCode(wrong, TODAY).ok).toBe(false);
  });

  it("le o convenio do sandbox do Inter", () => {
    const r = parseBoletoCode(SANDBOX_CONVENIO, TODAY);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.boleto.kind).toBe("CONVENIO");
    expect(r.boleto.amount).toBe(65.33);
    expect(r.boleto.dueDate).toBeNull();
  });

  it("explica quando a quantidade de digitos nao e de boleto", () => {
    const r = parseBoletoCode("123", TODAY);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("3 dígitos");
  });
});

describe("dueDateFromFactor", () => {
  it("usa o ciclo novo (desde 22/02/2025) quando ele esta mais perto de hoje", () => {
    expect(dueDateFromFactor(1000, TODAY)).toBe("2025-02-22");
    expect(dueDateFromFactor(1676, TODAY)).toBe("2026-12-30");
  });
  it("mantem o ciclo antigo para fatores antigos", () => {
    expect(dueDateFromFactor(9885, TODAY)).toBe("2024-10-30");
  });
});

describe("findBoletoCodesInText", () => {
  it("encontra a linha digitavel no meio do texto de um PDF", () => {
    const line = toDigitableLine(SANDBOX_BANK);
    const text = `Banco 033-7\nLinha: ${line.slice(0, 5)}.${line.slice(5, 10)} ${line.slice(10, 15)}.${line.slice(15, 21)} ${line.slice(21, 26)}.${line.slice(26, 32)} ${line[32]} ${line.slice(33)}\nPagador: Fulano CPF 123.456.789-00`;
    const found = findBoletoCodesInText(text, TODAY);
    expect(found).toHaveLength(1);
    expect(found[0].barcode).toBe(SANDBOX_BANK);
  });
});
