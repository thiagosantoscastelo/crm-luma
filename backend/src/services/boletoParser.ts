// Leitura de boletos: valida a linha digitavel / codigo de barras (digitos verificadores) e extrai
// valor e vencimento. Cobre boleto bancario (47 ou 44 digitos) e convenio/concessionaria (48 ou 44 comecando com 8).

export type ParsedBoleto = {
  barcode: string; // codigo de barras de 44 digitos
  digitableLine: string | null; // linha digitavel (47 ou 48), quando informada
  kind: "BOLETO" | "CONVENIO";
  amount: number | null; // em reais; null quando o codigo nao traz o valor
  dueDate: string | null; // YYYY-MM-DD
};

export type ParseResult = { ok: true; boleto: ParsedBoleto } | { ok: false; error: string };

export function onlyDigits(value: string): string {
  return value.replace(/\D/g, "");
}

function mod10(digits: string): number {
  let sum = 0;
  let weight = 2;
  for (let i = digits.length - 1; i >= 0; i--) {
    let product = Number(digits[i]) * weight;
    if (product > 9) product = Math.floor(product / 10) + (product % 10);
    sum += product;
    weight = weight === 2 ? 1 : 2;
  }
  const rest = sum % 10;
  return rest === 0 ? 0 : 10 - rest;
}

/** Modulo 11 do codigo de barras bancario (pesos 2..9; resto 0, 10 ou 11 vira 1). */
function mod11Bank(digits: string): number {
  let sum = 0;
  let weight = 2;
  for (let i = digits.length - 1; i >= 0; i--) {
    sum += Number(digits[i]) * weight;
    weight = weight === 9 ? 2 : weight + 1;
  }
  const dv = 11 - (sum % 11);
  return dv === 0 || dv === 10 || dv === 11 ? 1 : dv;
}

/** Modulo 11 de convenio (pesos 2..9; resto 0 ou 1 vira 0, 10 vira 1 conforme FEBRABAN). */
function mod11Convenio(digits: string): number {
  let sum = 0;
  let weight = 2;
  for (let i = digits.length - 1; i >= 0; i--) {
    sum += Number(digits[i]) * weight;
    weight = weight === 9 ? 2 : weight + 1;
  }
  const rest = sum % 11;
  if (rest === 0 || rest === 1) return 0;
  if (rest === 10) return 1;
  return 11 - rest;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const FACTOR_BASE_OLD = Date.UTC(1997, 9, 7); // fator 0
const FACTOR_BASE_NEW = Date.UTC(2025, 1, 22); // fator 1000 apos o reinicio de 22/02/2025

/** Fator de vencimento -> data. Desde 22/02/2025 o fator recomecou em 1000; escolhe o ciclo mais proximo de hoje. */
export function dueDateFromFactor(factor: number, today = new Date()): string | null {
  if (!factor) return null;
  const oldCycle = FACTOR_BASE_OLD + factor * DAY_MS;
  const newCycle = FACTOR_BASE_NEW + (factor - 1000) * DAY_MS;
  const now = today.getTime();
  const chosen = factor >= 1000 && Math.abs(newCycle - now) < Math.abs(oldCycle - now) ? newCycle : oldCycle;
  return new Date(chosen).toISOString().slice(0, 10);
}

function parseBankBarcode(barcode: string, digitableLine: string | null, today: Date): ParseResult {
  const dv = Number(barcode[4]);
  if (mod11Bank(barcode.slice(0, 4) + barcode.slice(5)) !== dv) {
    return { ok: false, error: "Código inválido: o dígito verificador não confere. Confira se a linha foi digitada certa." };
  }
  const cents = Number(barcode.slice(9, 19));
  return {
    ok: true,
    boleto: {
      barcode,
      digitableLine,
      kind: "BOLETO",
      amount: cents > 0 ? cents / 100 : null,
      dueDate: dueDateFromFactor(Number(barcode.slice(5, 9)), today),
    },
  };
}

function parseConvenioBarcode(barcode: string, digitableLine: string | null): ParseResult {
  const valueId = barcode[2];
  const useMod10 = valueId === "6" || valueId === "7";
  if (!useMod10 && valueId !== "8" && valueId !== "9") {
    return { ok: false, error: "Código de convênio inválido (identificador de valor desconhecido)." };
  }
  const dv = Number(barcode[3]);
  const rest = barcode.slice(0, 3) + barcode.slice(4);
  if ((useMod10 ? mod10(rest) : mod11Convenio(rest)) !== dv) {
    return { ok: false, error: "Código inválido: o dígito verificador não confere. Confira se a linha foi digitada certa." };
  }
  // Valor efetivo (identificador 6 ou 8) nas posicoes 5 a 15; 7 e 9 sao valor de referencia.
  const cents = valueId === "6" || valueId === "8" ? Number(barcode.slice(4, 15)) : 0;
  return {
    ok: true,
    boleto: { barcode, digitableLine, kind: "CONVENIO", amount: cents > 0 ? cents / 100 : null, dueDate: null },
  };
}

export function parseBoletoCode(input: string, today = new Date()): ParseResult {
  const digits = onlyDigits(input);

  if (digits.length === 47) {
    const fields = [digits.slice(0, 9), digits.slice(10, 20), digits.slice(21, 31)];
    const dvs = [Number(digits[9]), Number(digits[20]), Number(digits[31])];
    if (fields.some((f, i) => mod10(f) !== dvs[i])) {
      return { ok: false, error: "Linha digitável inválida: algum bloco não confere. Confira se foi digitada certa." };
    }
    const barcode = digits.slice(0, 4) + digits[32] + digits.slice(33, 47) + digits.slice(4, 9) + digits.slice(10, 20) + digits.slice(21, 31);
    return parseBankBarcode(barcode, digits, today);
  }

  if (digits.length === 48 && digits[0] === "8") {
    const blocks = [0, 1, 2, 3].map((i) => digits.slice(i * 12, i * 12 + 11));
    const dvs = [0, 1, 2, 3].map((i) => Number(digits[i * 12 + 11]));
    const useMod10 = digits[2] === "6" || digits[2] === "7";
    if (blocks.some((b, i) => (useMod10 ? mod10(b) : mod11Convenio(b)) !== dvs[i])) {
      return { ok: false, error: "Linha digitável inválida: algum bloco não confere. Confira se foi digitada certa." };
    }
    return parseConvenioBarcode(blocks.join(""), digits);
  }

  if (digits.length === 44) {
    return digits[0] === "8" ? parseConvenioBarcode(digits, null) : parseBankBarcode(digits, null, today);
  }

  return { ok: false, error: `Código com ${digits.length} dígitos. Use a linha digitável (47 ou 48 dígitos) ou o código de barras (44).` };
}

/** Procura linhas digitaveis validas em um texto (ex.: texto extraido de um PDF de boleto). */
export function findBoletoCodesInText(text: string, today = new Date()): ParsedBoleto[] {
  const found = new Map<string, ParsedBoleto>();
  // Sequencias de digitos com espacos, pontos ou hifens entre eles.
  const candidates = text.match(/\d[\d.\s-]{42,70}\d/g) ?? [];
  for (const candidate of candidates) {
    const digits = onlyDigits(candidate);
    const options = new Set<string>();
    if ([44, 47, 48].includes(digits.length)) options.add(digits);
    // Trechos maiores podem juntar a linha com numeros vizinhos: testa janelas do tamanho certo.
    for (const size of [47, 48]) {
      for (let i = 0; i + size <= digits.length && digits.length > size; i++) options.add(digits.slice(i, i + size));
    }
    for (const option of options) {
      const result = parseBoletoCode(option, today);
      if (result.ok && !found.has(result.boleto.barcode)) found.set(result.boleto.barcode, result.boleto);
    }
  }
  return [...found.values()];
}
