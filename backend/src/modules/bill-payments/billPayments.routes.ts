import { Router } from "express";
import multer from "multer";
import { z } from "zod";
import { PDFParse } from "pdf-parse";
import { prisma } from "../../config/prisma";
import { authenticate, requireRole } from "../../middlewares/auth";
import { AppError } from "../../middlewares/errorHandler";
import { encryptSecret } from "../../services/crypto";
import { logAudit } from "../../services/auditLog";
import { fixUploadedFileName, saveBufferToUploads } from "../../services/mediaStorage";
import { findBoletoCodesInText, ParsedBoleto, parseBoletoCode } from "../../services/boletoParser";
import {
  BankApiError,
  findInterPayments,
  INTER_PROVIDER,
  mapInterStatus,
  payBoletoInter,
  testInterConnection,
} from "../../services/bank/interBank";

// Pagamento de boletos da empresa pela API do Banco Inter. So administradores.
// Fluxo: importar (PDF ou linha digitavel) -> conferir/editar -> aprovar o lote com o total -> banco -> atualizar status.

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024, files: 50 } });

export const billPaymentsRouter = Router();
billPaymentsRouter.use(authenticate, requireRole("ADMIN"));

/** Status em que o boleto ainda esta so no CRM e pode ser editado, cancelado ou enviado ao banco. */
const EDITABLE = ["PENDENTE", "FALHOU"];
/** Status que ainda podem mudar no banco e sao consultados em "Atualizar status". */
const IN_BANK = ["ENVIANDO", "ENVIADO", "AGENDADO", "AGUARDANDO_APROVACAO", "VERIFICAR"];

function toDateOnly(value: string | null | undefined): Date | null {
  return value ? new Date(`${value}T00:00:00.000Z`) : null;
}

function dateOnlyString(date: Date | null | undefined): string | null {
  return date ? date.toISOString().slice(0, 10) : null;
}

function todayInBrazil(): string {
  return new Date().toLocaleDateString("sv-SE", { timeZone: "America/Sao_Paulo" });
}

// ---------- Integracao ----------

billPaymentsRouter.get("/integration", async (_req, res) => {
  const integration = await prisma.bankIntegration.findUnique({ where: { provider: INTER_PROVIDER } });
  // Nunca devolve segredos: so se cada item esta preenchido.
  res.json({
    provider: INTER_PROVIDER,
    environment: integration?.environment ?? "SANDBOX",
    clientId: integration?.clientId ?? "",
    accountNumber: integration?.accountNumber ?? "",
    hasClientSecret: Boolean(integration?.clientSecretEncrypted),
    hasCertificate: Boolean(integration?.certificateEncrypted),
    hasPrivateKey: Boolean(integration?.privateKeyEncrypted),
    lastTestAt: integration?.lastTestAt ?? null,
    lastTestOk: integration?.lastTestOk ?? null,
    lastTestMessage: integration?.lastTestMessage ?? null,
  });
});

const integrationSchema = z.object({
  environment: z.enum(["SANDBOX", "PRODUCTION"]),
  clientId: z.string().trim().max(200).optional(),
  clientSecret: z.string().trim().max(500).optional(),
  accountNumber: z
    .string()
    .trim()
    .regex(/^\d*$/, "Conta corrente: só números, com o dígito")
    .max(20)
    .optional(),
});

billPaymentsRouter.put(
  "/integration",
  upload.fields([
    { name: "certificate", maxCount: 1 },
    { name: "privateKey", maxCount: 1 },
  ]),
  async (req, res) => {
    const data = integrationSchema.parse(req.body);
    const files = (req.files ?? {}) as Record<string, Express.Multer.File[]>;
    const cert = files.certificate?.[0]?.buffer.toString("utf8");
    const key = files.privateKey?.[0]?.buffer.toString("utf8");
    if (cert && !cert.includes("BEGIN CERTIFICATE")) throw new AppError("O certificado deve ser o arquivo .crt (formato PEM) baixado do Inter.", 400);
    if (key && !/BEGIN (RSA |EC )?PRIVATE KEY/.test(key)) throw new AppError("A chave deve ser o arquivo .key (formato PEM) baixado do Inter.", 400);

    // Campo vazio mantem o valor salvo: o segredo nunca volta para a tela.
    const update = {
      environment: data.environment,
      ...(data.clientId ? { clientId: data.clientId } : {}),
      ...(data.clientSecret ? { clientSecretEncrypted: encryptSecret(data.clientSecret) } : {}),
      ...(cert ? { certificateEncrypted: encryptSecret(cert) } : {}),
      ...(key ? { privateKeyEncrypted: encryptSecret(key) } : {}),
      accountNumber: data.accountNumber || null,
      lastTestAt: null,
      lastTestOk: null,
      lastTestMessage: null,
    };
    await prisma.bankIntegration.upsert({
      where: { provider: INTER_PROVIDER },
      create: { provider: INTER_PROVIDER, ...update },
      update,
    });
    await logAudit(req.user!.sub, "update", "BankIntegration", INTER_PROVIDER, {
      environment: data.environment,
      changed: Object.keys(update).filter((k) => !k.startsWith("lastTest")),
    });
    res.json({ ok: true });
  }
);

billPaymentsRouter.post("/integration/test", async (_req, res) => {
  let ok = false;
  let message: string;
  try {
    message = await testInterConnection();
    ok = true;
  } catch (err) {
    message = err instanceof Error ? err.message : "Erro desconhecido";
  }
  await prisma.bankIntegration.updateMany({
    where: { provider: INTER_PROVIDER },
    data: { lastTestAt: new Date(), lastTestOk: ok, lastTestMessage: message },
  });
  res.status(ok ? 200 : 422).json({ ok, message });
});

// ---------- Boletos ----------

billPaymentsRouter.get("/", async (req, res) => {
  const status = typeof req.query.status === "string" && req.query.status ? req.query.status.split(",") : undefined;
  const items = await prisma.billPayment.findMany({
    where: status ? { status: { in: status } } : {},
    orderBy: [{ dueDate: { sort: "asc", nulls: "last" } }, { createdAt: "desc" }],
    take: 500,
  });
  res.json(items.map((i) => ({ ...i, amount: Number(i.amount), dueDate: dateOnlyString(i.dueDate), paymentDate: dateOnlyString(i.paymentDate) })));
});

async function extractPdfText(buffer: Buffer): Promise<string> {
  const parser = new PDFParse({ data: buffer });
  try {
    return (await parser.getText()).text ?? "";
  } finally {
    await parser.destroy();
  }
}

/** Importa boletos de PDFs e/ou de linhas digitaveis coladas (uma por linha). */
billPaymentsRouter.post("/import", upload.array("files", 50), async (req, res) => {
  const codesText = typeof req.body.codes === "string" ? req.body.codes : "";
  const description = typeof req.body.description === "string" ? req.body.description.trim().slice(0, 300) : "";
  const files = (req.files ?? []) as Express.Multer.File[];

  type Candidate = { boleto: ParsedBoleto; source: string; file?: { url: string; name: string } };
  const candidates: Candidate[] = [];
  const errors: { source: string; error: string }[] = [];

  codesText
    .split(/\r?\n/)
    .map((l: string) => l.trim())
    .filter(Boolean)
    .forEach((line: string) => {
      const result = parseBoletoCode(line);
      if (result.ok) candidates.push({ boleto: result.boleto, source: line });
      else errors.push({ source: line, error: result.error });
    });

  for (const file of files) {
    const name = fixUploadedFileName(file.originalname);
    if (file.mimetype !== "application/pdf") {
      errors.push({ source: name, error: "Envie o boleto em PDF." });
      continue;
    }
    let found: ParsedBoleto[] = [];
    try {
      found = findBoletoCodesInText(await extractPdfText(file.buffer));
    } catch {
      errors.push({ source: name, error: "Não foi possível ler o PDF." });
      continue;
    }
    if (found.length === 0) {
      errors.push({ source: name, error: "Não achei a linha digitável no PDF (boleto escaneado como imagem?). Cole a linha digitável." });
      continue;
    }
    const saved = saveBufferToUploads(file.buffer, file.mimetype, name);
    found.forEach((boleto) => candidates.push({ boleto, source: name, file: { url: saved.relativeUrl, name } }));
  }

  // Nao duplica: mesmo codigo que ja esta ativo (nao cancelado e nao falhou) ou repetido nesta importacao.
  const barcodes = candidates.map((c) => c.boleto.barcode);
  const existing = await prisma.billPayment.findMany({
    where: { barcode: { in: barcodes }, status: { notIn: ["CANCELADO", "FALHOU"] } },
    select: { barcode: true, status: true },
  });
  const taken = new Map(existing.map((e) => [e.barcode, e.status]));

  const created = [];
  for (const c of candidates) {
    if (taken.has(c.boleto.barcode)) {
      errors.push({ source: c.source, error: `Boleto já cadastrado (status: ${taken.get(c.boleto.barcode)}).` });
      continue;
    }
    taken.set(c.boleto.barcode, "PENDENTE");
    created.push(
      await prisma.billPayment.create({
        data: {
          barcode: c.boleto.barcode,
          kind: c.boleto.kind,
          amount: c.boleto.amount ?? 0,
          dueDate: toDateOnly(c.boleto.dueDate),
          description: description || null,
          fileUrl: c.file?.url ?? null,
          fileName: c.file?.name ?? null,
          createdById: req.user!.sub,
        },
      })
    );
  }
  await logAudit(req.user!.sub, "import", "BillPayment", null, { created: created.length, errors: errors.length });
  res.status(201).json({ created: created.length, errors });
});

const editSchema = z.object({
  amount: z.number().positive().max(10_000_000).optional(),
  dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  paymentDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  description: z.string().max(300).nullable().optional(),
  beneficiaryName: z.string().max(200).nullable().optional(),
  beneficiaryDocument: z
    .string()
    .transform((v) => v.replace(/\D/g, ""))
    .refine((v) => v === "" || v.length === 11 || v.length === 14, "CPF/CNPJ com 11 ou 14 números")
    .nullable()
    .optional(),
});

billPaymentsRouter.patch("/:id", async (req, res) => {
  const data = editSchema.parse(req.body);
  const bill = await prisma.billPayment.findUnique({ where: { id: req.params.id } });
  if (!bill) throw new AppError("Boleto não encontrado", 404);
  if (!EDITABLE.includes(bill.status)) throw new AppError("Só dá para editar boletos que ainda não foram enviados ao banco.", 409);
  const updated = await prisma.billPayment.update({
    where: { id: bill.id },
    data: {
      ...(data.amount !== undefined ? { amount: data.amount } : {}),
      ...(data.dueDate !== undefined ? { dueDate: toDateOnly(data.dueDate) } : {}),
      ...(data.paymentDate !== undefined ? { paymentDate: toDateOnly(data.paymentDate) } : {}),
      ...(data.description !== undefined ? { description: data.description || null } : {}),
      ...(data.beneficiaryName !== undefined ? { beneficiaryName: data.beneficiaryName || null } : {}),
      ...(data.beneficiaryDocument !== undefined ? { beneficiaryDocument: data.beneficiaryDocument || null } : {}),
    },
  });
  res.json({ ...updated, amount: Number(updated.amount) });
});

billPaymentsRouter.post("/:id/cancel", async (req, res) => {
  const result = await prisma.billPayment.updateMany({
    where: { id: req.params.id, status: { in: EDITABLE } },
    data: { status: "CANCELADO" },
  });
  if (result.count === 0) throw new AppError("Só dá para cancelar no CRM boletos que ainda não foram enviados ao banco.", 409);
  await logAudit(req.user!.sub, "cancel", "BillPayment", req.params.id);
  res.json({ ok: true });
});

const paySchema = z.object({
  ids: z.array(z.string()).min(1).max(100),
  /** Total que a pessoa viu na confirmacao; o servidor confere com o total real antes de pagar. */
  confirmTotal: z.number().nonnegative(),
  paymentDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
});

billPaymentsRouter.post("/pay", async (req, res) => {
  const { ids, confirmTotal, paymentDate } = paySchema.parse(req.body);
  const bills = await prisma.billPayment.findMany({ where: { id: { in: ids } } });
  if (bills.length !== ids.length) throw new AppError("Algum boleto selecionado não existe mais. Atualize a tela.", 409);
  const notReady = bills.filter((b) => !EDITABLE.includes(b.status));
  if (notReady.length) throw new AppError("Há boletos selecionados que já foram enviados ao banco ou cancelados. Atualize a tela.", 409);
  const invalid = bills.filter((b) => Number(b.amount) <= 0 || !b.dueDate);
  if (invalid.length) throw new AppError("Preencha valor e vencimento de todos os boletos selecionados antes de pagar.", 400);

  const total = bills.reduce((sum, b) => sum + Number(b.amount), 0);
  if (Math.abs(total - confirmTotal) > 0.009) throw new AppError("O total mudou desde a confirmação. Confira de novo antes de pagar.", 409);
  if (paymentDate && paymentDate < todayInBrazil()) throw new AppError("A data de pagamento não pode ser no passado.", 400);

  const results: { id: string; status: string; message?: string }[] = [];
  for (const bill of bills) {
    // Trava contra clique duplo / duas abas: so um pedido consegue passar o boleto para ENVIANDO.
    const lock = await prisma.billPayment.updateMany({
      where: { id: bill.id, status: { in: EDITABLE } },
      data: { status: "ENVIANDO", approvedById: req.user!.sub, sentAt: new Date(), errorMessage: null, paymentDate: toDateOnly(paymentDate ?? null) },
    });
    if (lock.count === 0) {
      results.push({ id: bill.id, status: "IGNORADO", message: "Já estava sendo enviado." });
      continue;
    }
    try {
      const response = await payBoletoInter({
        barcode: bill.barcode,
        amount: Number(bill.amount),
        dueDate: dateOnlyString(bill.dueDate)!,
        paymentDate: paymentDate ?? null,
        beneficiaryDocument: bill.beneficiaryDocument,
      });
      const status = mapInterStatus(response.statusPagamento, response.quantidadeAprovadores ?? 0);
      await prisma.billPayment.update({
        where: { id: bill.id },
        data: {
          status,
          bankStatus: response.statusPagamento ?? null,
          bankTransactionId: response.codigoTransacao ?? null,
          bankResponse: response as object,
          paidAt: status === "PAGO" ? new Date() : null,
        },
      });
      results.push({ id: bill.id, status });
    } catch (err) {
      const uncertain = err instanceof BankApiError ? err.uncertain : true;
      const message = err instanceof Error ? err.message : "Erro desconhecido";
      // Sem resposta confirmada o pagamento pode ter acontecido: fica VERIFICAR (nao volta para a fila)
      // ate "Atualizar status" confirmar no banco.
      await prisma.billPayment.update({
        where: { id: bill.id },
        data: {
          status: uncertain ? "VERIFICAR" : "FALHOU",
          errorMessage: uncertain ? `${message}. Confira no Internet Banking antes de tentar de novo.` : message,
          bankResponse: err instanceof BankApiError && err.body ? (err.body as object) : undefined,
        },
      });
      results.push({ id: bill.id, status: uncertain ? "VERIFICAR" : "FALHOU", message });
    }
  }
  await logAudit(req.user!.sub, "pay", "BillPayment", null, { count: bills.length, total, paymentDate: paymentDate ?? "hoje", results });
  res.json({ total, results });
});

/** Consulta no banco os boletos enviados e atualiza o status. */
billPaymentsRouter.post("/sync", async (req, res) => {
  const bills = await prisma.billPayment.findMany({ where: { status: { in: IN_BANK } }, take: 100 });
  let updated = 0;
  const errors: string[] = [];
  for (const bill of bills) {
    try {
      const found = bill.bankTransactionId
        ? await findInterPayments({ codigoTransacao: bill.bankTransactionId })
        : await findInterPayments({ barcode: bill.barcode });
      const info = found[0];
      if (!info) {
        // VERIFICAR sem registro no banco: o pagamento nao entrou, pode tentar de novo.
        if (bill.status === "VERIFICAR" || bill.status === "ENVIANDO") {
          await prisma.billPayment.update({
            where: { id: bill.id },
            data: { status: "FALHOU", errorMessage: "O banco não tem registro deste pagamento. Pode tentar de novo." },
          });
          updated++;
        }
        continue;
      }
      const pendingApprovals = Math.max(0, (info.aprovacoesNecessarias ?? 0) - (info.aprovacoesRealizadas ?? 0));
      const status = mapInterStatus(info.statusPagamento, pendingApprovals);
      await prisma.billPayment.update({
        where: { id: bill.id },
        data: {
          status,
          bankStatus: info.statusPagamento ?? bill.bankStatus,
          bankTransactionId: info.codigoTransacao ?? bill.bankTransactionId,
          beneficiaryName: bill.beneficiaryName ?? info.nomeBeneficiario ?? null,
          paidAt: status === "PAGO" ? (info.dataPagamento ? new Date(info.dataPagamento.replace(" ", "T")) : new Date()) : null,
          errorMessage: null,
        },
      });
      updated++;
    } catch (err) {
      errors.push(err instanceof Error ? err.message : "Erro desconhecido");
      if (err instanceof BankApiError && err.status === null && /configurada/.test(err.message)) break;
    }
  }
  res.json({ checked: bills.length, updated, errors: [...new Set(errors)] });
});
