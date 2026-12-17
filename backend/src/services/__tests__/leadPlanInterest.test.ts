import { describe, expect, it } from "vitest";
import {
  buildPlansContext,
  chosenPlanToolProperty,
  readChosenPlanId,
  resolvePlanChange,
  summarizeInterestByPlan,
  CHOSEN_PLAN_FIELD,
} from "../leadPlanInterest";
import { buildResponderTool, parseToolArguments } from "../aiProvider";

const plans = [
  { id: "plus", name: "Pet Plus", category: "Pet", price: "59.90" },
  { id: "prime", name: "Pet Prime", category: "Pet", price: 99.9 },
  { id: "funeral", name: "Funeral", category: null, price: null },
];

describe("resolvePlanChange", () => {
  it("marca o plano quando o lead escolhe pela primeira vez", () => {
    expect(resolvePlanChange("plus", plans, null)).toBe("plus");
  });

  it("troca o plano quando o lead muda de ideia", () => {
    expect(resolvePlanChange("prime", plans, "plus")).toBe("prime");
  });

  it("nao faz nada quando a IA nao marcou plano", () => {
    expect(resolvePlanChange(null, plans, "plus")).toBeNull();
  });

  it("nao faz nada quando o plano e o mesmo ja marcado", () => {
    expect(resolvePlanChange("plus", plans, "plus")).toBeNull();
  });

  it("ignora id que nao e de um plano ativo", () => {
    expect(resolvePlanChange("inventado", plans, null)).toBeNull();
  });
});

describe("readChosenPlanId", () => {
  it("le o id preenchido pela IA", () => {
    expect(readChosenPlanId({ [CHOSEN_PLAN_FIELD]: " prime " })).toBe("prime");
  });

  it("trata vazio, ausente ou tipo errado como nenhuma escolha", () => {
    expect(readChosenPlanId({ [CHOSEN_PLAN_FIELD]: "" })).toBeNull();
    expect(readChosenPlanId({})).toBeNull();
    expect(readChosenPlanId({ [CHOSEN_PLAN_FIELD]: 3 })).toBeNull();
    expect(readChosenPlanId(null)).toBeNull();
  });
});

describe("buildPlansContext", () => {
  it("lista os planos com preco e diz qual ja esta marcado", () => {
    const text = buildPlansContext(plans, "plus");
    expect(text).toContain("[id: plus] Pet Plus (Pet) — R$ 59,90");
    expect(text).toContain("[id: prime] Pet Prime (Pet) — R$ 99,90");
    expect(text).toContain("[id: funeral] Funeral\n");
    expect(text).toContain("Plano já marcado para este lead: Pet Plus");
    expect(text).toContain("NÃO é escolha");
  });

  it("avisa quando o lead ainda nao tem plano", () => {
    expect(buildPlansContext(plans, null)).toContain("ainda não tem plano marcado");
  });

  it("fica vazio sem planos ativos", () => {
    expect(buildPlansContext([], null)).toBe("");
  });
});

describe("ferramenta de resposta da IA", () => {
  it("so oferece o campo de plano quando ha planos ativos", () => {
    const semPlanos = buildResponderTool([], []);
    expect((semPlanos.parameters.properties as Record<string, unknown>)[CHOSEN_PLAN_FIELD]).toBeUndefined();

    const comPlanos = buildResponderTool([], plans);
    const prop = (comPlanos.parameters.properties as Record<string, { enum: string[] }>)[CHOSEN_PLAN_FIELD];
    expect(prop.enum).toEqual(["plus", "prime", "funeral"]);
    expect(comPlanos.parameters.required).toEqual(["mensagem"]);
    expect(chosenPlanToolProperty([])).toBeNull();
  });

  it("le o plano escolhido junto com a mensagem (objeto ou JSON em texto)", () => {
    expect(parseToolArguments({ mensagem: "Ótima escolha!", [CHOSEN_PLAN_FIELD]: "prime" })).toEqual({
      text: "Ótima escolha!",
      attachDocumentIds: [],
      chosenPlanId: "prime",
    });
    expect(parseToolArguments(JSON.stringify({ mensagem: "Oi" }))?.chosenPlanId).toBeNull();
  });
});

describe("summarizeInterestByPlan", () => {
  it("agrupa por plano, com nome, do maior para o menor, sem grupos vazios", () => {
    const result = summarizeInterestByPlan(
      [
        { interestServiceId: "plus", count: 2 },
        { interestServiceId: "prime", count: 5 },
        { interestServiceId: null, count: 9 },
        { interestServiceId: "funeral", count: 0 },
      ],
      plans
    );
    expect(result).toEqual([
      { id: "prime", name: "Pet Prime", count: 5 },
      { id: "plus", name: "Pet Plus", count: 2 },
    ]);
  });
});
