import { EventEmitter } from "node:events";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { requests, responses, findUnique } = vi.hoisted(() => ({
  requests: [] as { url: string; options: any; body: string }[],
  responses: [] as ({ status: number; body: unknown } | Error)[],
  findUnique: vi.fn(),
}));

vi.mock("node:https", () => ({
  default: {
    request: (url: URL, options: any, callback: (res: any) => void) => {
      const req = new EventEmitter() as any;
      let body = "";
      req.write = (chunk: string) => (body += chunk);
      req.destroy = (err: Error) => req.emit("error", err);
      req.end = () => {
        requests.push({ url: url.toString(), options, body });
        const next = responses.shift();
        if (!next || next instanceof Error) {
          setImmediate(() => req.emit("error", next ?? new Error("sem resposta")));
          return;
        }
        const res = new EventEmitter() as any;
        res.statusCode = next.status;
        callback(res);
        setImmediate(() => {
          res.emit("data", Buffer.from(JSON.stringify(next.body)));
          res.emit("end");
        });
      };
      return req;
    },
  },
}));
vi.mock("../../config/prisma", () => ({ prisma: { bankIntegration: { findUnique } } }));
vi.mock("../crypto", () => ({ decryptSecret: (v: string) => `dec(${v})` }));

import { BankApiError, mapInterStatus, payBoletoInter } from "../bank/interBank";

let integrationVersion = 0;
beforeEach(() => {
  requests.length = 0;
  responses.length = 0;
  integrationVersion++;
  findUnique.mockResolvedValue({
    id: "int1",
    environment: "SANDBOX",
    clientId: "cid",
    clientSecretEncrypted: "sec",
    certificateEncrypted: "crt",
    privateKeyEncrypted: "key",
    accountNumber: "12345",
    updatedAt: new Date(integrationVersion), // troca a chave do cache de token a cada teste
  });
});

const TOKEN = { status: 200, body: { access_token: "tok", expires_in: 3600 } };

describe("payBoletoInter", () => {
  it("autentica com mTLS e envia o pagamento no formato do Inter", async () => {
    responses.push(TOKEN, { status: 200, body: { statusPagamento: "AGUARDANDO_APROVACAO", quantidadeAprovadores: 1, codigoTransacao: "t-1" } });
    const result = await payBoletoInter({
      barcode: "03395988500000666539201493990000372830030102",
      amount: 666.5,
      dueDate: "2024-10-30",
      paymentDate: "2027-01-05",
      beneficiaryDocument: "12.345.678/0001-90",
    });

    const [token, pay] = requests;
    expect(token.url).toBe("https://cdpj-sandbox.partners.uatinter.co/oauth/v2/token");
    expect(token.options.cert).toBe("dec(crt)");
    expect(token.options.key).toBe("dec(key)");
    expect(new URLSearchParams(token.body).get("scope")).toBe("pagamento-boleto.write pagamento-boleto.read");
    expect(new URLSearchParams(token.body).get("client_secret")).toBe("dec(sec)");

    expect(pay.url).toBe("https://cdpj-sandbox.partners.uatinter.co/banking/v2/pagamento");
    expect(pay.options.headers.Authorization).toBe("Bearer tok");
    expect(pay.options.headers["x-conta-corrente"]).toBe("12345");
    expect(JSON.parse(pay.body)).toEqual({
      codBarraLinhaDigitavel: "03395988500000666539201493990000372830030102",
      valorPagar: "666.50",
      dataVencimento: "2024-10-30",
      dataPagamento: "2027-01-05",
      cpfCnpjBeneficiario: "12345678000190",
    });
    expect(result.codigoTransacao).toBe("t-1");
  });

  it("recusa do banco (4xx) e falha certa; sem resposta e incerta", async () => {
    responses.push(TOKEN, { status: 400, body: { title: "Saldo insuficiente" } });
    const refused = await payBoletoInter({ barcode: "1", amount: 1, dueDate: "2027-01-01" }).catch((e) => e);
    expect(refused).toBeInstanceOf(BankApiError);
    expect(refused.uncertain).toBe(false);
    expect(refused.message).toContain("Saldo insuficiente");

    responses.push(new Error("socket hang up"));
    const lost = await payBoletoInter({ barcode: "1", amount: 1, dueDate: "2027-01-01" }).catch((e) => e);
    expect(lost.uncertain).toBe(true);
  });

  it("nao chama o banco sem a integracao completa", async () => {
    findUnique.mockResolvedValueOnce({ id: "x", clientId: "cid", clientSecretEncrypted: null, updatedAt: new Date() });
    const err = await payBoletoInter({ barcode: "1", amount: 1, dueDate: "2027-01-01" }).catch((e) => e);
    expect(err.message).toContain("não configurada");
    expect(requests).toHaveLength(0);
  });
});

describe("mapInterStatus", () => {
  it("traduz os status do Inter", () => {
    expect(mapInterStatus("PAGO")).toBe("PAGO");
    expect(mapInterStatus("REALIZADO")).toBe("PAGO");
    expect(mapInterStatus("AGUARDANDO_APROVACAO")).toBe("AGUARDANDO_APROVACAO");
    expect(mapInterStatus("EMPROCESSAMENTO", 2)).toBe("AGUARDANDO_APROVACAO");
    expect(mapInterStatus("AGENDADO")).toBe("AGENDADO");
    expect(mapInterStatus("CANCELADO")).toBe("CANCELADO");
    expect(mapInterStatus("REJEITADO")).toBe("FALHOU");
    expect(mapInterStatus("EMPROCESSAMENTO")).toBe("ENVIADO");
  });
});
