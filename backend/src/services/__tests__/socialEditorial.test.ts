import { describe, expect, it } from "vitest";
import {
  buildFinalCaption,
  normalizeHashtags,
  seasonalDatesForYear,
  topicSimilarity,
  validatePlan,
  PlanSlot,
} from "../social/editorial";
import { checkPublishable, GatePost } from "../social/approvalGate";

const opts = { maxOffersPerWeek: 1, enabledFormats: ["FEED_4_5", "FEED_1_1", "CAROUSEL", "REELS"] as any };
const slot = (date: string, segment: any, pillar: string, topic: string, format: any = "FEED_4_5"): PlanSlot => ({ date, segment, pillar, topic, format });

describe("validatePlan", () => {
  it("aceita um calendario variado", () => {
    const issues = validatePlan([], [
      slot("2026-12-16", "PET", "dica_pratica", "Como preparar o pet para fogos de fim de ano"),
      slot("2026-12-17", "FUNERAL", "educativo", "O que cobre uma assistência funeral familiar"),
      slot("2026-12-18", "PET", "curiosidade", "Por que gatos amassam pãozinho"),
    ], opts);
    expect(issues).toEqual([]);
  });

  it("bloqueia humor no segmento funeral", () => {
    const issues = validatePlan([], [slot("2026-12-16", "FUNERAL", "humor", "Piada sobre velório")], opts);
    expect(issues.some((i) => i.message.includes("Humor"))).toBe(true);
  });

  it("limita ofertas por semana", () => {
    const issues = validatePlan([], [
      slot("2026-12-16", "PET", "oferta", "Plano pet com condição de lançamento"),
      slot("2026-12-17", "FUNERAL", "educativo", "Documentos necessários em um falecimento"),
      slot("2026-12-18", "FUNERAL", "oferta", "Assistência funeral familiar campanha dezembro"),
    ], opts);
    expect(issues.some((i) => i.date === "2026-12-18" && i.message.includes("oferta"))).toBe(true);
  });

  it("detecta pilar repetido, 3 segmentos seguidos e assunto repetido do historico", () => {
    const history = [slot("2026-12-10", "PET", "dica_pratica", "Cuidados com o pet no calor do verão")];
    const issues = validatePlan(history, [
      slot("2026-12-11", "PET", "dica_pratica", "Cuidados com pet no calor do verão brasileiro"),
      slot("2026-12-12", "PET", "curiosidade", "Cães sonham?"),
    ], opts);
    const msgs = issues.map((i) => i.message).join(" | ");
    expect(msgs).toContain("repetido em dias seguidos");
    expect(msgs).toContain("Três dias seguidos");
    expect(msgs).toContain("Assunto muito parecido");
  });
});

describe("utilitarios", () => {
  it("calcula datas moveis corretamente", () => {
    const dates = seasonalDatesForYear(2026);
    const byName = Object.fromEntries(dates.map((d) => [d.name, d.date]));
    expect(byName["Dia das Mães"]).toBe("2026-05-10");
    expect(byName["Dia dos Pais"]).toBe("2026-08-09");
    expect(byName["Black Friday"]).toBe("2026-11-27");
  });

  it("similaridade ignora acentos e stopwords", () => {
    expect(topicSimilarity("Vacinação de cães", "vacinacao dos caes")).toBe(1);
  });

  it("normaliza hashtags", () => {
    expect(normalizeHashtags(["#Pet", "pet", "proteção familiar", "##LumaBenefícios"])).toEqual(["#Pet", "#protecaofamiliar", "#LumaBeneficios"]);
  });

  it("monta legenda final com CTA e hashtags", () => {
    expect(buildFinalCaption("Texto", "Fale com a gente", ["#a"])).toBe("Texto\n\nFale com a gente\n\n#a");
  });
});

describe("checkPublishable (portao de aprovacao)", () => {
  const base: GatePost = {
    status: "APPROVED",
    version: 3,
    format: "FEED_4_5",
    approvedById: "u1",
    approvedAt: new Date(),
    approvedVersion: 3,
    caption: "Legenda",
  };
  const media = [{ version: 3, kind: "IMAGE" }];

  it("libera somente a versao aprovada", () => {
    expect(checkPublishable(base, media)).toEqual({ ok: true });
  });

  it("nunca publica sem aprovacao (silencio)", () => {
    expect(checkPublishable({ ...base, status: "PENDING_APPROVAL", approvedById: null, approvedAt: null, approvedVersion: null }, media).ok).toBe(false);
    expect(checkPublishable({ ...base, approvedById: null }, media).ok).toBe(false);
  });

  it("bloqueia conteudo alterado depois da aprovacao", () => {
    expect(checkPublishable({ ...base, version: 4 }, [{ version: 4, kind: "IMAGE" }]).ok).toBe(false);
  });

  it("bloqueia reprovado e reels sem video", () => {
    expect(checkPublishable({ ...base, status: "REJECTED" }, media).ok).toBe(false);
    expect(checkPublishable({ ...base, format: "REELS" }, media).ok).toBe(false);
    expect(checkPublishable({ ...base, format: "REELS" }, [{ version: 3, kind: "VIDEO" }]).ok).toBe(true);
  });
});
