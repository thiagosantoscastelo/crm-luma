import { describe, it, expect, vi, beforeEach } from "vitest";

// Banco simulado: so o que handOverToAIOnLeadReply usa
const db = vi.hoisted(() => ({
  runs: [] as Array<{ id: string; followUp: { stopCondition: unknown } }>,
  clientStage: null as string | null,
  stoppedIds: [] as string[],
  aiEnabledUpdates: [] as string[],
  movedTo: [] as string[],
}));

vi.mock("../../config/prisma", () => ({
  prisma: {
    followUpRun: {
      findMany: vi.fn(async () => db.runs),
      updateMany: vi.fn(async ({ where }: any) => {
        db.stoppedIds.push(...where.id.in);
        return { count: where.id.in.length };
      }),
    },
    client: {
      findUnique: vi.fn(async () => ({ funnelStageId: db.clientStage })),
      update: vi.fn(async ({ data }: any) => {
        db.movedTo.push(data.funnelStageId);
        return {};
      }),
    },
    conversation: {
      updateMany: vi.fn(async ({ where }: any) => {
        db.aiEnabledUpdates.push(where.id);
        return { count: 1 };
      }),
    },
  },
}));
vi.mock("../funnelStages", () => ({ getFupsStageId: async () => "fups", getNewLeadStageId: async () => "novo-lead" }));
vi.mock("../automationEngine", () => ({ runAutomationsForEvent: vi.fn(async () => undefined) }));
vi.mock("../metaAds", () => ({ trackFunnelStageChanged: vi.fn() }));

import { handOverToAIOnLeadReply } from "../fupsFlow";

beforeEach(() => {
  db.runs = [];
  db.clientStage = null;
  db.stoppedIds = [];
  db.aiEnabledUpdates = [];
  db.movedTo = [];
});

describe("lead respondeu o follow-up", () => {
  it("para os follow-ups em andamento e pausados, liga a IA e tira o card de FUPs", async () => {
    db.runs = [
      { id: "r1", followUp: { stopCondition: { onReply: true } } },
      { id: "r2", followUp: { stopCondition: {} } },
    ];
    db.clientStage = "fups";
    await handOverToAIOnLeadReply("c1", "conv1");
    expect(db.stoppedIds).toEqual(["r1", "r2"]);
    expect(db.aiEnabledUpdates).toEqual(["conv1"]);
    expect(db.movedTo).toEqual(["novo-lead"]);
  });

  it("respeita o follow-up configurado para nao parar com resposta", async () => {
    db.runs = [
      { id: "r1", followUp: { stopCondition: { onReply: false } } },
      { id: "r2", followUp: { stopCondition: { onReply: true } } },
    ];
    db.clientStage = "fups";
    await handOverToAIOnLeadReply("c1", "conv1");
    expect(db.stoppedIds).toEqual(["r2"]);
  });

  it("resposta depois do ultimo passo (follow-up concluido) tambem passa para a IA", async () => {
    db.clientStage = "fups";
    await handOverToAIOnLeadReply("c1", "conv1");
    expect(db.stoppedIds).toEqual([]);
    expect(db.aiEnabledUpdates).toEqual(["conv1"]);
    expect(db.movedTo).toEqual(["novo-lead"]);
  });

  it("lead fora de follow-up nao e mexido", async () => {
    db.clientStage = "outra-etapa";
    await handOverToAIOnLeadReply("c1", "conv1");
    expect(db.stoppedIds).toEqual([]);
    expect(db.aiEnabledUpdates).toEqual([]);
    expect(db.movedTo).toEqual([]);
  });
});
