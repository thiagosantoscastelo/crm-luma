import { describe, expect, it } from "vitest";
import {
  buildAudienceRow,
  buildMetaEventId,
  buildServerEvent,
  buildUserData,
  chunk,
  normalizeEmail,
  normalizePhone,
  sha256,
  splitName,
} from "../metaPayload";

const client = { id: "cli_1", name: "  Maria José da Silva ", phone: "(21) 99669-4331", email: " Maria.Silva@Gmail.COM " };

describe("normalizacao", () => {
  it("normaliza e-mail (trim + minusculas) e rejeita invalido", () => {
    expect(normalizeEmail(" John_Smith@Gmail.com ")).toBe("john_smith@gmail.com");
    expect(normalizeEmail("sem-arroba")).toBeNull();
    expect(normalizeEmail(null)).toBeNull();
  });

  it("normaliza telefone com DDI 55", () => {
    expect(normalizePhone("(21) 99669-4331")).toBe("5521996694331");
    expect(normalizePhone("5521996694331")).toBe("5521996694331");
    expect(normalizePhone("+55 (21) 3333-4444")).toBe("552133334444");
    expect(normalizePhone("021996694331")).toBe("5521996694331");
    expect(normalizePhone("123")).toBeNull();
  });

  it("separa nome e sobrenome, ignorando nome que e telefone", () => {
    expect(splitName(client.name)).toEqual({ fn: "maria", ln: "silva" });
    expect(splitName("Ana")).toEqual({ fn: "ana", ln: null });
    expect(splitName("5521996694331")).toEqual({ fn: null, ln: null });
    expect(splitName("João D'Ávila")).toEqual({ fn: "joão", ln: "dávila" });
  });
});

describe("user_data", () => {
  it("envia apenas hashes SHA-256 dos dados pessoais", () => {
    const userData = buildUserData(client);
    expect(userData.em).toEqual([sha256("maria.silva@gmail.com")]);
    expect(userData.ph).toEqual([sha256("5521996694331")]);
    expect(userData.fn).toEqual([sha256("maria")]);
    expect(userData.ln).toEqual([sha256("silva")]);
    expect(userData.country).toEqual([sha256("br")]);
    expect(userData.external_id).toEqual([sha256("cli_1")]);
    const serialized = JSON.stringify(userData);
    expect(serialized).not.toContain("maria");
    expect(serialized).not.toContain("99669");
  });

  it("omite e-mail ausente", () => {
    expect(buildUserData({ ...client, email: null }).em).toBeUndefined();
  });
});

describe("event_id (deduplicacao)", () => {
  it("e deterministico para o mesmo fato e diferente para fatos distintos", () => {
    const a = buildMetaEventId("PLAN_CONTRACTED", "cli_1", "contract:cs_1");
    expect(buildMetaEventId("PLAN_CONTRACTED", "cli_1", "contract:cs_1")).toBe(a);
    expect(buildMetaEventId("PLAN_CONTRACTED", "cli_1", "contract:cs_2")).not.toBe(a);
    expect(buildMetaEventId("PAYMENT_CONFIRMED", "cli_1", "contract:cs_1")).not.toBe(a);
    expect(a).toHaveLength(40);
  });
});

describe("evento da Conversions API", () => {
  it("monta contratacao com valor em BRL, plano e action_source do CRM", () => {
    const occurredAt = new Date("2026-12-15T12:00:00Z");
    const event = buildServerEvent({
      kind: "PLAN_CONTRACTED",
      eventId: "abc",
      eventName: "Subscribe",
      occurredAt,
      client,
      value: 49.9,
      service: { id: "srv_1", name: "Plano Funeral Premium", category: "Funeral" },
      orderId: "cs_1",
    });
    expect(event).toMatchObject({
      event_name: "Subscribe",
      event_time: Math.floor(occurredAt.getTime() / 1000),
      event_id: "abc",
      action_source: "system_generated",
      custom_data: {
        value: 49.9,
        currency: "BRL",
        content_ids: ["srv_1"],
        content_name: "Plano Funeral Premium",
        content_category: "Funeral",
        order_id: "cs_1",
        event_source: "crm",
      },
    });
  });

  it("nao envia valor/moeda quando nao ha valor", () => {
    const event = buildServerEvent({ kind: "LEAD", eventId: "x", eventName: "Lead", occurredAt: new Date(), client });
    expect(event.custom_data).not.toHaveProperty("value");
    expect(event.custom_data).not.toHaveProperty("currency");
  });
});

describe("publicos personalizados", () => {
  it("gera linha no schema EMAIL, PHONE, FN, LN, COUNTRY, EXTERN_ID", () => {
    expect(buildAudienceRow(client)).toEqual([
      sha256("maria.silva@gmail.com"),
      sha256("5521996694331"),
      sha256("maria"),
      sha256("silva"),
      sha256("br"),
      "cli_1",
    ]);
  });

  it("descarta cliente sem e-mail e sem telefone validos", () => {
    expect(buildAudienceRow({ id: "x", name: "Ana", phone: "12", email: null })).toBeNull();
  });

  it("divide em lotes", () => {
    expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
  });
});
