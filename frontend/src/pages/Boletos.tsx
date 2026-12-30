import { FormEvent, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Landmark, Plus, RefreshCw, FileText, Pencil, XCircle, CheckCircle2, AlertTriangle, Upload } from "lucide-react";
import { api, getApiErrorMessage } from "../api/client";
import { PageHeader, Button, Card, Label, Input, Select, Textarea, Badge, LoadingState, EmptyState, Modal } from "../components/ui";
import { toastError, toastSuccess } from "../components/Toast";

const API_URL = import.meta.env.VITE_API_URL ?? "http://localhost:3333";

type BillPayment = {
  id: string;
  barcode: string;
  kind: "BOLETO" | "CONVENIO";
  amount: number;
  dueDate: string | null;
  paymentDate: string | null;
  beneficiaryName: string | null;
  beneficiaryDocument: string | null;
  description: string | null;
  fileUrl: string | null;
  fileName: string | null;
  status: string;
  bankStatus: string | null;
  bankTransactionId: string | null;
  errorMessage: string | null;
  sentAt: string | null;
  paidAt: string | null;
  createdAt: string;
};

type Integration = {
  environment: "SANDBOX" | "PRODUCTION";
  clientId: string;
  accountNumber: string;
  hasClientSecret: boolean;
  hasCertificate: boolean;
  hasPrivateKey: boolean;
  lastTestAt: string | null;
  lastTestOk: boolean | null;
  lastTestMessage: string | null;
};

const STATUS: Record<string, { label: string; color: string }> = {
  PENDENTE: { label: "Aguardando aprovação", color: "#A8822E" },
  ENVIANDO: { label: "Enviando ao banco", color: "#3B5BA5" },
  ENVIADO: { label: "Em processamento", color: "#3B5BA5" },
  AGENDADO: { label: "Agendado", color: "#3B5BA5" },
  AGUARDANDO_APROVACAO: { label: "Aprovar no app Inter", color: "#7B4FA5" },
  VERIFICAR: { label: "Conferir no banco", color: "#C2410C" },
  PAGO: { label: "Pago", color: "#1B7A4C" },
  FALHOU: { label: "Falhou", color: "#B91C1C" },
  CANCELADO: { label: "Cancelado", color: "#6B7280" },
};

const FILTERS = [
  { label: "A pagar", value: "PENDENTE,FALHOU" },
  { label: "No banco", value: "ENVIANDO,ENVIADO,AGENDADO,AGUARDANDO_APROVACAO,VERIFICAR" },
  { label: "Pagos", value: "PAGO" },
  { label: "Cancelados", value: "CANCELADO" },
  { label: "Todos", value: "" },
];

const SELECTABLE = ["PENDENTE", "FALHOU"];

function brl(value: number): string {
  return value.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

function formatDate(value: string | null): string {
  if (!value) return "—";
  const [y, m, d] = value.slice(0, 10).split("-");
  return `${d}/${m}/${y}`;
}

function todayISO(): string {
  return new Date().toLocaleDateString("sv-SE", { timeZone: "America/Sao_Paulo" });
}

function formatBarcode(code: string): string {
  return code.replace(/(\d{11,12})(?=\d)/g, "$1 ");
}

function IntegrationModal({ open, onClose, integration }: { open: boolean; onClose: () => void; integration?: Integration }) {
  const queryClient = useQueryClient();
  const [environment, setEnvironment] = useState<"SANDBOX" | "PRODUCTION">(integration?.environment ?? "SANDBOX");
  const [clientId, setClientId] = useState(integration?.clientId ?? "");
  const [clientSecret, setClientSecret] = useState("");
  const [accountNumber, setAccountNumber] = useState(integration?.accountNumber ?? "");
  const [certificate, setCertificate] = useState<File | null>(null);
  const [privateKey, setPrivateKey] = useState<File | null>(null);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);

  const save = useMutation({
    mutationFn: async () => {
      const form = new FormData();
      form.append("environment", environment);
      form.append("clientId", clientId.trim());
      if (clientSecret.trim()) form.append("clientSecret", clientSecret.trim());
      form.append("accountNumber", accountNumber.replace(/\D/g, ""));
      if (certificate) form.append("certificate", certificate);
      if (privateKey) form.append("privateKey", privateKey);
      await api.put("/bill-payments/integration", form);
    },
    onSuccess: () => {
      setClientSecret("");
      setCertificate(null);
      setPrivateKey(null);
      setTestResult(null);
      queryClient.invalidateQueries({ queryKey: ["bank-integration"] });
      toastSuccess("Integração salva. Agora teste a conexão.");
    },
    onError: (err) => toastError(getApiErrorMessage(err)),
  });

  const test = useMutation({
    mutationFn: async () => (await api.post<{ ok: boolean; message: string }>("/bill-payments/integration/test")).data,
    onSuccess: (data) => setTestResult(data),
    onError: (err: any) => setTestResult(err?.response?.data?.message ? err.response.data : { ok: false, message: getApiErrorMessage(err) }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["bank-integration"] }),
  });

  return (
    <Modal open={open} onClose={onClose} title="Vincular API do Banco Inter" wide>
      <form
        className="space-y-4"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <p className="text-sm text-ink-600">
          No Internet Banking do Inter Empresas, vá em <strong>Soluções para sua empresa → Nova integração</strong>, marque a
          permissão <strong>Pagamento de boletos</strong> (escrita e consulta) e baixe o certificado (.crt) e a chave (.key). Copie o
          Client ID e o Client Secret da aplicação.
        </p>
        <div>
          <Label>Ambiente</Label>
          <Select value={environment} onChange={(e) => setEnvironment(e.target.value as "SANDBOX" | "PRODUCTION")}>
            <option value="SANDBOX">Sandbox (testes, não paga de verdade)</option>
            <option value="PRODUCTION">Produção (pagamentos reais)</option>
          </Select>
        </div>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <Label>Client ID</Label>
            <Input value={clientId} onChange={(e) => setClientId(e.target.value)} autoComplete="off" />
          </div>
          <div>
            <Label>Client Secret {integration?.hasClientSecret && <span className="text-ink-400">(salvo — deixe vazio para manter)</span>}</Label>
            <Input type="password" value={clientSecret} onChange={(e) => setClientSecret(e.target.value)} autoComplete="new-password" />
          </div>
          <div>
            <Label>Certificado (.crt) {integration?.hasCertificate && <span className="text-ink-400">(salvo)</span>}</Label>
            <Input type="file" accept=".crt,.pem,.cer" onChange={(e) => setCertificate(e.target.files?.[0] ?? null)} />
          </div>
          <div>
            <Label>Chave (.key) {integration?.hasPrivateKey && <span className="text-ink-400">(salva)</span>}</Label>
            <Input type="file" accept=".key,.pem" onChange={(e) => setPrivateKey(e.target.files?.[0] ?? null)} />
          </div>
          <div>
            <Label>Conta corrente (opcional)</Label>
            <Input
              value={accountNumber}
              onChange={(e) => setAccountNumber(e.target.value)}
              placeholder="Só se a aplicação tiver mais de uma conta"
              inputMode="numeric"
            />
          </div>
        </div>
        {testResult && (
          <div className={`rounded-lg p-3 text-sm ${testResult.ok ? "bg-green-50 text-green-800" : "bg-red-50 text-red-800"}`}>
            {testResult.message}
          </div>
        )}
        {!testResult && integration?.lastTestAt && (
          <p className={`text-xs ${integration.lastTestOk ? "text-green-700" : "text-red-700"}`}>
            Último teste: {integration.lastTestMessage}
          </p>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="secondary" onClick={() => test.mutate()} loading={test.isPending}>
            Testar conexão
          </Button>
          <Button type="submit" loading={save.isPending}>
            Salvar
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function ImportModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [codes, setCodes] = useState("");
  const [description, setDescription] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [result, setResult] = useState<{ created: number; errors: { source: string; error: string }[] } | null>(null);
  const [progress, setProgress] = useState<string | null>(null);

  const importMutation = useMutation({
    mutationFn: async () => {
      // Envia em partes (as linhas coladas vao junto com a primeira) para nao passar do limite por envio.
      const BATCH = 20;
      const batches: File[][] = [];
      for (let i = 0; i < files.length; i += BATCH) batches.push(files.slice(i, i + BATCH));
      if (batches.length === 0) batches.push([]);
      const total = { created: 0, errors: [] as { source: string; error: string }[] };
      for (let i = 0; i < batches.length; i++) {
        setProgress(batches.length > 1 ? `Enviando parte ${i + 1} de ${batches.length}...` : null);
        const form = new FormData();
        if (i === 0) form.append("codes", codes);
        form.append("description", description);
        batches[i].forEach((f) => form.append("files", f));
        const { data } = await api.post<{ created: number; errors: { source: string; error: string }[] }>("/bill-payments/import", form);
        total.created += data.created;
        total.errors.push(...data.errors);
      }
      return total;
    },
    onSettled: () => setProgress(null),
    onSuccess: (data) => {
      setResult(data);
      if (data.created > 0) {
        setCodes("");
        setFiles([]);
        queryClient.invalidateQueries({ queryKey: ["bill-payments"] });
      }
    },
    onError: (err) => toastError(getApiErrorMessage(err)),
  });

  function close() {
    setResult(null);
    onClose();
  }

  return (
    <Modal open={open} onClose={close} title="Adicionar boletos" wide>
      <form
        className="space-y-4"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          importMutation.mutate();
        }}
      >
        <div>
          <Label>PDFs dos boletos</Label>
          <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-dashed border-ink-300 px-4 py-3 text-sm text-ink-600 hover:bg-ink-50">
            <Upload size={16} />
            {files.length ? `${files.length} arquivo(s) selecionado(s)` : "Escolher PDFs (pode selecionar vários)"}
            <input
              type="file"
              accept="application/pdf"
              multiple
              className="hidden"
              onChange={(e) => setFiles(Array.from(e.target.files ?? []))}
            />
          </label>
        </div>
        <div>
          <Label>Ou cole as linhas digitáveis (uma por linha)</Label>
          <Textarea rows={5} value={codes} onChange={(e) => setCodes(e.target.value)} placeholder="23790.12345 60000.123456 78901.234567 8 12340000015000" />
        </div>
        <div>
          <Label>Descrição (opcional, vale para todos)</Label>
          <Input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Ex.: Contas de janeiro" />
        </div>
        <p className="text-xs text-ink-500">
          O CRM lê valor e vencimento do próprio código e confere os dígitos. Nada é pago aqui: os boletos ficam aguardando a sua aprovação.
        </p>
        {progress && <p className="text-sm text-ink-600">{progress}</p>}
        {result && (
          <div className="rounded-lg bg-ink-50 p-3 text-sm">
            <p className="font-medium text-ink-800">{result.created} boleto(s) adicionado(s).</p>
            {result.errors.length > 0 && (
              <ul className="mt-2 space-y-1 text-red-700">
                {result.errors.map((e, i) => (
                  <li key={i}>
                    <span className="font-mono text-xs">{e.source.slice(0, 60)}</span>: {e.error}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={close}>
            Fechar
          </Button>
          <Button type="submit" loading={importMutation.isPending} disabled={!codes.trim() && files.length === 0}>
            Adicionar
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function EditModal({ bill, onClose }: { bill: BillPayment | null; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [amount, setAmount] = useState(bill ? String(bill.amount) : "");
  const [dueDate, setDueDate] = useState(bill?.dueDate ?? "");
  const [beneficiaryName, setBeneficiaryName] = useState(bill?.beneficiaryName ?? "");
  const [beneficiaryDocument, setBeneficiaryDocument] = useState(bill?.beneficiaryDocument ?? "");
  const [description, setDescription] = useState(bill?.description ?? "");

  const save = useMutation({
    mutationFn: async () =>
      api.patch(`/bill-payments/${bill!.id}`, {
        amount: Number(amount.replace(",", ".")),
        dueDate: dueDate || null,
        beneficiaryName: beneficiaryName || null,
        beneficiaryDocument: beneficiaryDocument || null,
        description: description || null,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["bill-payments"] });
      onClose();
    },
    onError: (err) => toastError(getApiErrorMessage(err)),
  });

  if (!bill) return null;
  return (
    <Modal open onClose={onClose} title="Editar boleto">
      <form
        className="space-y-4"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <p className="break-all font-mono text-xs text-ink-500">{formatBarcode(bill.barcode)}</p>
        <div className="grid grid-cols-2 gap-4">
          <div>
            <Label>Valor (R$)</Label>
            <Input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" required />
          </div>
          <div>
            <Label>Vencimento</Label>
            <Input type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} required />
          </div>
        </div>
        <div>
          <Label>Beneficiário</Label>
          <Input value={beneficiaryName} onChange={(e) => setBeneficiaryName(e.target.value)} />
        </div>
        <div>
          <Label>CPF/CNPJ do beneficiário (opcional — o banco confere antes de pagar)</Label>
          <Input value={beneficiaryDocument} onChange={(e) => setBeneficiaryDocument(e.target.value)} inputMode="numeric" />
        </div>
        <div>
          <Label>Descrição</Label>
          <Input value={description} onChange={(e) => setDescription(e.target.value)} />
        </div>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancelar
          </Button>
          <Button type="submit" loading={save.isPending}>
            Salvar
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function PayModal({
  bills,
  environment,
  onClose,
  onDone,
}: {
  bills: BillPayment[];
  environment: "SANDBOX" | "PRODUCTION";
  onClose: () => void;
  onDone: () => void;
}) {
  const queryClient = useQueryClient();
  const [paymentDate, setPaymentDate] = useState(todayISO());
  const total = bills.reduce((sum, b) => sum + b.amount, 0);
  const missing = bills.filter((b) => b.amount <= 0 || !b.dueDate);

  const pay = useMutation({
    mutationFn: async () =>
      (
        await api.post<{ total: number; results: { id: string; status: string; message?: string }[] }>("/bill-payments/pay", {
          ids: bills.map((b) => b.id),
          confirmTotal: Math.round(total * 100) / 100,
          paymentDate: paymentDate === todayISO() ? null : paymentDate,
        })
      ).data,
    onSuccess: (data) => {
      const failed = data.results.filter((r) => r.status === "FALHOU" || r.status === "VERIFICAR");
      if (failed.length) toastError(`${failed.length} boleto(s) não foram aceitos pelo banco. Veja o motivo na lista.`);
      else toastSuccess(`${data.results.length} boleto(s) enviados ao Banco Inter.`);
      queryClient.invalidateQueries({ queryKey: ["bill-payments"] });
      onDone();
    },
    onError: (err) => toastError(getApiErrorMessage(err)),
  });

  return (
    <Modal open onClose={onClose} title="Confirmar pagamento">
      <div className="space-y-4">
        {environment === "PRODUCTION" ? (
          <div className="flex gap-2 rounded-lg bg-red-50 p-3 text-sm text-red-800">
            <AlertTriangle size={16} className="mt-0.5 flex-shrink-0" />
            Ambiente de PRODUÇÃO: o dinheiro sai da conta do Banco Inter.
          </div>
        ) : (
          <div className="rounded-lg bg-ink-50 p-3 text-sm text-ink-700">Ambiente SANDBOX: teste, nenhum pagamento real é feito.</div>
        )}
        <div className="max-h-52 overflow-y-auto rounded-lg border border-ink-100">
          {bills.map((b) => (
            <div key={b.id} className="flex items-center justify-between border-b border-ink-100 px-3 py-2 text-sm last:border-0">
              <span className="truncate text-ink-700">{b.beneficiaryName || b.description || formatBarcode(b.barcode).slice(0, 24)}</span>
              <span className="ml-3 flex-shrink-0 font-medium text-ink-900">{brl(b.amount)}</span>
            </div>
          ))}
        </div>
        <div className="flex items-center justify-between text-base">
          <span className="text-ink-600">{bills.length} boleto(s)</span>
          <span className="font-semibold text-ink-950">Total: {brl(total)}</span>
        </div>
        <div>
          <Label>Data do pagamento</Label>
          <Input type="date" value={paymentDate} min={todayISO()} onChange={(e) => setPaymentDate(e.target.value || todayISO())} />
          <p className="mt-1 text-xs text-ink-500">Hoje = pagamento imediato. Data futura = agendamento no banco.</p>
        </div>
        {missing.length > 0 && <p className="text-sm text-red-700">Preencha valor e vencimento de {missing.length} boleto(s) antes de pagar.</p>}
        <p className="text-xs text-ink-500">
          Dependendo da configuração da conta, o Inter pode pedir aprovação no app antes de pagar. Depois use "Atualizar status".
        </p>
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Cancelar
          </Button>
          <Button variant={environment === "PRODUCTION" ? "danger" : "primary"} onClick={() => pay.mutate()} loading={pay.isPending} disabled={missing.length > 0}>
            Pagar {brl(total)}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

export function Boletos() {
  const queryClient = useQueryClient();
  const [filter, setFilter] = useState(FILTERS[0].value);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [integrationOpen, setIntegrationOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [editing, setEditing] = useState<BillPayment | null>(null);
  const [paying, setPaying] = useState(false);

  const { data: integration } = useQuery({
    queryKey: ["bank-integration"],
    queryFn: async () => (await api.get<Integration>("/bill-payments/integration")).data,
  });
  const { data: bills, isLoading } = useQuery({
    queryKey: ["bill-payments", filter],
    queryFn: async () => (await api.get<BillPayment[]>("/bill-payments", { params: { status: filter || undefined } })).data,
  });

  const configured = Boolean(integration?.clientId && integration.hasClientSecret && integration.hasCertificate && integration.hasPrivateKey);
  const selectedBills = useMemo(() => (bills ?? []).filter((b) => selected.has(b.id)), [bills, selected]);
  const selectable = (bills ?? []).filter((b) => SELECTABLE.includes(b.status));

  const sync = useMutation({
    mutationFn: async () => (await api.post<{ checked: number; updated: number; errors: string[] }>("/bill-payments/sync")).data,
    onSuccess: (data) => {
      if (data.errors.length) toastError(data.errors[0]);
      else toastSuccess(`${data.checked} boleto(s) consultados no banco, ${data.updated} atualizado(s).`);
      queryClient.invalidateQueries({ queryKey: ["bill-payments"] });
    },
    onError: (err) => toastError(getApiErrorMessage(err)),
  });

  const cancel = useMutation({
    mutationFn: async (id: string) => api.post(`/bill-payments/${id}/cancel`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["bill-payments"] }),
    onError: (err) => toastError(getApiErrorMessage(err)),
  });

  function toggle(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  return (
    <div>
      <PageHeader
        title="Pagamento de boletos"
        subtitle="Contas da empresa pagas pela API do Banco Inter, com a sua aprovação"
        action={
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" onClick={() => setIntegrationOpen(true)}>
              <Landmark size={16} />
              {configured ? "Banco Inter" : "Vincular banco"}
            </Button>
            <Button onClick={() => setImportOpen(true)}>
              <Plus size={16} />
              Adicionar boletos
            </Button>
          </div>
        }
      />
      <div className="space-y-4 p-4 lg:p-8">
        {integration && (
          <Card className="flex flex-wrap items-center gap-3 p-4 text-sm">
            <Landmark size={18} className="text-ink-500" />
            {configured ? (
              <>
                <span className="text-ink-800">Banco Inter vinculado</span>
                <Badge color={integration.environment === "PRODUCTION" ? "#B91C1C" : "#3B5BA5"}>
                  {integration.environment === "PRODUCTION" ? "Produção" : "Sandbox (teste)"}
                </Badge>
                {integration.lastTestOk === true && <span className="text-green-700">Conexão testada</span>}
                {integration.lastTestOk === false && <span className="text-red-700">Último teste falhou</span>}
              </>
            ) : (
              <span className="text-ink-600">
                Nenhum banco vinculado ainda. Você pode adicionar os boletos agora; para pagar, vincule a API do Banco Inter.
              </span>
            )}
          </Card>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap gap-1 rounded-lg bg-ink-100 p-1">
            {FILTERS.map((f) => (
              <button
                key={f.label}
                onClick={() => {
                  setFilter(f.value);
                  setSelected(new Set());
                }}
                className={`rounded-md px-3 py-1.5 text-sm font-medium ${filter === f.value ? "bg-white text-ink-900 shadow-sm" : "text-ink-600 hover:text-ink-900"}`}
              >
                {f.label}
              </button>
            ))}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" onClick={() => sync.mutate()} loading={sync.isPending} disabled={!configured}>
              <RefreshCw size={16} />
              Atualizar status
            </Button>
            <Button onClick={() => setPaying(true)} disabled={!configured || selectedBills.length === 0}>
              <CheckCircle2 size={16} />
              Pagar selecionados ({selectedBills.length}) · {brl(selectedBills.reduce((s, b) => s + b.amount, 0))}
            </Button>
          </div>
        </div>

        {isLoading ? (
          <LoadingState />
        ) : !bills?.length ? (
          <EmptyState title="Nenhum boleto aqui" subtitle="Use “Adicionar boletos” para enviar PDFs ou colar as linhas digitáveis." />
        ) : (
          <Card className="overflow-x-auto">
            <table className="min-w-full text-left text-sm">
              <thead className="bg-ink-50 text-xs uppercase tracking-wide text-ink-500">
                <tr>
                  <th className="px-3 py-2">
                    <input
                      type="checkbox"
                      aria-label="Selecionar todos"
                      checked={selectable.length > 0 && selectable.every((b) => selected.has(b.id))}
                      onChange={(e) => setSelected(e.target.checked ? new Set(selectable.map((b) => b.id)) : new Set())}
                    />
                  </th>
                  <th className="px-3 py-2">Boleto</th>
                  <th className="px-3 py-2">Vencimento</th>
                  <th className="px-3 py-2 text-right">Valor</th>
                  <th className="px-3 py-2">Status</th>
                  <th className="px-3 py-2" />
                </tr>
              </thead>
              <tbody className="divide-y divide-ink-100">
                {bills.map((b) => {
                  const st = STATUS[b.status] ?? { label: b.status, color: "#6B7280" };
                  const editable = SELECTABLE.includes(b.status);
                  const overdue = editable && b.dueDate && b.dueDate < todayISO();
                  return (
                    <tr key={b.id} className="align-top hover:bg-ink-50/60">
                      <td className="px-3 py-3">
                        {editable && <input type="checkbox" checked={selected.has(b.id)} onChange={() => toggle(b.id)} aria-label="Selecionar boleto" />}
                      </td>
                      <td className="px-3 py-3">
                        <p className="font-medium text-ink-900">{b.beneficiaryName || b.description || (b.kind === "CONVENIO" ? "Convênio / concessionária" : "Boleto")}</p>
                        {b.beneficiaryName && b.description && <p className="text-xs text-ink-500">{b.description}</p>}
                        <p className="mt-0.5 break-all font-mono text-[11px] text-ink-400">{formatBarcode(b.barcode)}</p>
                        {b.fileUrl && (
                          <a href={`${API_URL}${b.fileUrl}`} target="_blank" rel="noreferrer" className="mt-1 inline-flex items-center gap-1 text-xs text-ink-600 hover:underline">
                            <FileText size={12} />
                            {b.fileName ?? "PDF"}
                          </a>
                        )}
                        {b.errorMessage && <p className="mt-1 text-xs text-red-700">{b.errorMessage}</p>}
                      </td>
                      <td className={`whitespace-nowrap px-3 py-3 ${overdue ? "font-medium text-red-700" : "text-ink-700"}`}>
                        {formatDate(b.dueDate)}
                        {b.paymentDate && <p className="text-xs text-ink-500">pagar em {formatDate(b.paymentDate)}</p>}
                      </td>
                      <td className="whitespace-nowrap px-3 py-3 text-right font-medium text-ink-900">{b.amount > 0 ? brl(b.amount) : "—"}</td>
                      <td className="whitespace-nowrap px-3 py-3">
                        <Badge color={st.color}>{st.label}</Badge>
                        {b.paidAt && <p className="mt-1 text-xs text-ink-500">em {formatDate(b.paidAt)}</p>}
                      </td>
                      <td className="whitespace-nowrap px-3 py-3 text-right">
                        {editable && (
                          <div className="flex justify-end gap-1">
                            <button onClick={() => setEditing(b)} title="Editar" className="rounded-lg p-1.5 text-ink-500 hover:bg-ink-100 hover:text-ink-800">
                              <Pencil size={15} />
                            </button>
                            <button
                              onClick={() => cancel.mutate(b.id)}
                              title="Cancelar no CRM (não paga)"
                              className="rounded-lg p-1.5 text-ink-500 hover:bg-red-50 hover:text-red-700"
                            >
                              <XCircle size={15} />
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </Card>
        )}
      </div>

      {integrationOpen && <IntegrationModal open onClose={() => setIntegrationOpen(false)} integration={integration} />}
      <ImportModal open={importOpen} onClose={() => setImportOpen(false)} />
      {editing && <EditModal key={editing.id} bill={editing} onClose={() => setEditing(null)} />}
      {paying && integration && (
        <PayModal
          bills={selectedBills}
          environment={integration.environment}
          onClose={() => setPaying(false)}
          onDone={() => {
            setPaying(false);
            setSelected(new Set());
          }}
        />
      )}
    </div>
  );
}
