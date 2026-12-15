import { FormEvent, useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, XCircle, RefreshCw, PlugZap, RotateCcw, Users } from "lucide-react";
import { api, getApiErrorMessage } from "../api/client";
import { toastError, toastSuccess } from "../components/Toast";
import { FunnelStage, Service } from "../types";
import { PageHeader, Button, Card, Input, Label, Select, Switch, Modal, Badge, LoadingState, EmptyState, Textarea } from "../components/ui";

type EventKind = "LEAD" | "QUALIFIED_LEAD" | "PLAN_CONTRACTED" | "PAYMENT_CONFIRMED" | "PLAN_CANCELED";
type EventStatus = "PENDING" | "SENT" | "FAILED" | "SKIPPED";

interface MetaSettings {
  enabled: boolean;
  pixelId: string | null;
  hasAccessToken: boolean;
  testEventCode: string | null;
  testMode: boolean;
  adAccountId: string | null;
  qualifiedStageId: string | null;
  contractedStageId: string | null;
  enabledEvents: EventKind[];
  audiencesEnabled: boolean;
  legalBasisNote: string | null;
  lastTestAt: string | null;
  lastTestOk: boolean | null;
  lastTestMessage: string | null;
  eventNames: Record<EventKind, string>;
}

interface MetaStats {
  total: number;
  sent: number;
  failed: number;
  pending: number;
  skipped: number;
  contractedSent: number;
  successRate: number | null;
  lastSentAt: string | null;
  syncedClients: number;
}

interface MetaEventRow {
  id: string;
  kind: EventKind;
  eventName: string;
  status: EventStatus;
  attempts: number;
  value: string | null;
  occurredAt: string;
  sentAt: string | null;
  lastError: string | null;
  testEventCode: string | null;
  client: { id: string; name: string } | null;
  service: { id: string; name: string; category: string | null } | null;
}

interface AudienceRow {
  serviceId: string;
  serviceName: string;
  category: string | null;
  active: boolean;
  activeClients: number;
  audience: { audienceId: string; name: string; lastSyncedAt: string | null; lastSyncCount: number | null; lastSyncStatus: string | null; lastSyncError: string | null } | null;
}

const KIND_LABELS: Record<EventKind, string> = {
  LEAD: "Lead recebido",
  QUALIFIED_LEAD: "Lead qualificado",
  PLAN_CONTRACTED: "Plano contratado",
  PAYMENT_CONFIRMED: "Pagamento confirmado",
  PLAN_CANCELED: "Cancelamento",
};

const STATUS_LABELS: Record<EventStatus, { label: string; color: string }> = {
  PENDING: { label: "Pendente", color: "#C9A24B" },
  SENT: { label: "Enviado", color: "#1B7A4C" },
  FAILED: { label: "Erro", color: "#B42318" },
  SKIPPED: { label: "Ignorado", color: "#667085" },
};

const formatDate = (value: string | null) => (value ? new Date(value).toLocaleString("pt-BR") : "—");

export function MetaAds() {
  const queryClient = useQueryClient();
  const [filters, setFilters] = useState({ from: "", to: "", serviceId: "", category: "", status: "", kind: "" });
  const [page, setPage] = useState(1);
  const [syncTarget, setSyncTarget] = useState<{ serviceId?: string; label: string } | null>(null);

  const activeFilters = Object.fromEntries(Object.entries(filters).filter(([, v]) => v));

  const { data: settings, isLoading } = useQuery({
    queryKey: ["meta-ads", "settings"],
    queryFn: async () => (await api.get<MetaSettings>("/meta-ads/settings")).data,
  });
  const { data: stages } = useQuery({ queryKey: ["funnel-stages"], queryFn: async () => (await api.get<FunnelStage[]>("/funnel-stages")).data });
  const { data: services } = useQuery({ queryKey: ["services"], queryFn: async () => (await api.get<Service[]>("/services")).data });
  const { data: stats } = useQuery({
    queryKey: ["meta-ads", "stats", activeFilters],
    queryFn: async () => (await api.get<MetaStats>("/meta-ads/stats", { params: activeFilters })).data,
    refetchInterval: 30000,
  });
  const { data: events } = useQuery({
    queryKey: ["meta-ads", "events", activeFilters, page],
    queryFn: async () =>
      (await api.get<{ items: MetaEventRow[]; total: number; pageSize: number }>("/meta-ads/events", { params: { ...activeFilters, page } })).data,
    refetchInterval: 30000,
  });
  const { data: audiences } = useQuery({
    queryKey: ["meta-ads", "audiences"],
    queryFn: async () => (await api.get<AudienceRow[]>("/meta-ads/audiences")).data,
  });

  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["meta-ads"] });

  const saveMutation = useMutation({
    mutationFn: async (payload: Record<string, unknown>) => (await api.put("/meta-ads/settings", payload)).data,
    onSuccess: () => {
      toastSuccess("Configuração salva");
      invalidate();
    },
    onError: (err) => toastError(getApiErrorMessage(err)),
  });

  const testMutation = useMutation({
    mutationFn: async () => (await api.post<{ ok: boolean; message: string }>("/meta-ads/test")).data,
    onSuccess: (result) => {
      result.ok ? toastSuccess("Conexão com a Meta funcionando") : toastError("Falha no teste: veja os detalhes");
      invalidate();
    },
    onError: (err) => toastError(getApiErrorMessage(err)),
  });

  const retryMutation = useMutation({
    mutationFn: async (id?: string) =>
      (await api.post<{ queued: number }>(id ? `/meta-ads/events/${id}/retry` : "/meta-ads/events/retry-failed")).data,
    onSuccess: (result) => {
      toastSuccess(`${result.queued} evento(s) enviados para a fila`);
      invalidate();
    },
    onError: (err) => toastError(getApiErrorMessage(err)),
  });

  const syncMutation = useMutation({
    mutationFn: async (serviceId?: string) => (await api.post("/meta-ads/audiences/sync", { serviceId })).data,
    onSuccess: () => {
      toastSuccess("Sincronização iniciada. Atualize em alguns instantes.");
      setSyncTarget(null);
      setTimeout(invalidate, 5000);
    },
    onError: (err) => toastError(getApiErrorMessage(err)),
  });

  if (isLoading || !settings) return <LoadingState />;

  const categories = [...new Set((services ?? []).map((s) => s.category).filter(Boolean))] as string[];
  const totalPages = events ? Math.max(1, Math.ceil(events.total / events.pageSize)) : 1;

  return (
    <div>
      <PageHeader
        title="Integração Meta Ads — Conversões de Clientes"
        subtitle="Envia à Meta os clientes que contratam planos, para otimizar campanhas e criar públicos semelhantes."
        action={
          <div className="flex items-center gap-2">
            {settings.enabled ? <Badge color="#1B7A4C">Ativa</Badge> : <Badge color="#667085">Desativada</Badge>}
            {settings.enabled && settings.testMode && <Badge color="#C9A24B">Modo de teste</Badge>}
          </div>
        }
      />

      <div className="space-y-6 p-4 lg:p-8">
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-8">
          <Stat label="Total de eventos" value={stats?.total ?? 0} />
          <Stat label="Enviados" value={stats?.sent ?? 0} />
          <Stat label="Pendentes" value={stats?.pending ?? 0} />
          <Stat label="Com erro" value={stats?.failed ?? 0} />
          <Stat label="Contratações enviadas" value={stats?.contractedSent ?? 0} />
          <Stat label="Taxa de sucesso" value={stats?.successRate !== null && stats?.successRate !== undefined ? `${stats.successRate}%` : "—"} />
          <Stat label="Clientes nos públicos" value={stats?.syncedClients ?? 0} />
          <Stat label="Último envio" value={formatDate(stats?.lastSentAt ?? null)} small />
        </div>

        <SettingsForm
          settings={settings}
          stages={stages ?? []}
          saving={saveMutation.isPending}
          testing={testMutation.isPending}
          onSave={(payload) => saveMutation.mutate(payload)}
          onTest={() => testMutation.mutate()}
        />

        <Card className="p-5">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-ink-950">Públicos de compradores por plano</h2>
              <p className="text-sm text-ink-500">
                Uma lista por plano, só com clientes ativos que não se opuseram. Use cada público como origem de um Público Semelhante (Lookalike)
                no Gerenciador de Anúncios.
              </p>
            </div>
            <Button
              variant="secondary"
              disabled={!settings.audiencesEnabled || !settings.enabled}
              onClick={() => setSyncTarget({ label: "todos os planos com clientes ativos" })}
            >
              <Users size={16} /> Sincronizar todos
            </Button>
          </div>
          {!settings.audiencesEnabled && (
            <p className="mb-3 rounded-lg bg-ink-50 px-3 py-2 text-sm text-ink-600">Ative “Públicos personalizados” na configuração para sincronizar.</p>
          )}
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-xs uppercase text-ink-500">
                <tr>
                  <th className="py-2 pr-3">Plano</th>
                  <th className="py-2 pr-3">Produto</th>
                  <th className="py-2 pr-3">Clientes ativos</th>
                  <th className="py-2 pr-3">Público na Meta</th>
                  <th className="py-2 pr-3">Última sincronização</th>
                  <th className="py-2" />
                </tr>
              </thead>
              <tbody className="divide-y divide-ink-100">
                {(audiences ?? []).map((row) => (
                  <tr key={row.serviceId}>
                    <td className="py-2 pr-3 font-medium text-ink-900">{row.serviceName}</td>
                    <td className="py-2 pr-3 text-ink-600">{row.category ?? "—"}</td>
                    <td className="py-2 pr-3">{row.activeClients}</td>
                    <td className="py-2 pr-3 text-ink-600">{row.audience ? row.audience.name : "Ainda não criado"}</td>
                    <td className="py-2 pr-3 text-ink-600">
                      {row.audience?.lastSyncedAt ? (
                        <span title={row.audience.lastSyncError ?? undefined}>
                          {formatDate(row.audience.lastSyncedAt)} · {row.audience.lastSyncStatus === "ERRO" ? "erro" : `${row.audience.lastSyncCount ?? 0} clientes`}
                        </span>
                      ) : (
                        "—"
                      )}
                    </td>
                    <td className="py-2 text-right">
                      <Button
                        variant="ghost"
                        disabled={!settings.audiencesEnabled || !settings.enabled || row.activeClients === 0}
                        onClick={() => setSyncTarget({ serviceId: row.serviceId, label: row.serviceName })}
                      >
                        <RefreshCw size={14} /> Sincronizar
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>

        <Card className="p-5">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-base font-semibold text-ink-950">Histórico de eventos</h2>
            <Button variant="secondary" loading={retryMutation.isPending} disabled={!stats?.failed} onClick={() => retryMutation.mutate(undefined)}>
              <RotateCcw size={16} /> Reenviar eventos com erro
            </Button>
          </div>
          <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-6">
            <div>
              <Label>De</Label>
              <Input type="date" value={filters.from} onChange={(e) => (setPage(1), setFilters({ ...filters, from: e.target.value }))} />
            </div>
            <div>
              <Label>Até</Label>
              <Input type="date" value={filters.to} onChange={(e) => (setPage(1), setFilters({ ...filters, to: e.target.value }))} />
            </div>
            <div>
              <Label>Produto</Label>
              <Select value={filters.category} onChange={(e) => (setPage(1), setFilters({ ...filters, category: e.target.value }))}>
                <option value="">Todos</option>
                {categories.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </Select>
            </div>
            <div>
              <Label>Plano</Label>
              <Select value={filters.serviceId} onChange={(e) => (setPage(1), setFilters({ ...filters, serviceId: e.target.value }))}>
                <option value="">Todos</option>
                {(services ?? []).map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </Select>
            </div>
            <div>
              <Label>Evento</Label>
              <Select value={filters.kind} onChange={(e) => (setPage(1), setFilters({ ...filters, kind: e.target.value }))}>
                <option value="">Todos</option>
                {(Object.keys(KIND_LABELS) as EventKind[]).map((k) => (
                  <option key={k} value={k}>
                    {KIND_LABELS[k]}
                  </option>
                ))}
              </Select>
            </div>
            <div>
              <Label>Status</Label>
              <Select value={filters.status} onChange={(e) => (setPage(1), setFilters({ ...filters, status: e.target.value }))}>
                <option value="">Todos</option>
                {(Object.keys(STATUS_LABELS) as EventStatus[]).map((s) => (
                  <option key={s} value={s}>
                    {STATUS_LABELS[s].label}
                  </option>
                ))}
              </Select>
            </div>
          </div>

          {!events || events.items.length === 0 ? (
            <EmptyState title="Nenhum evento encontrado" subtitle="Os eventos aparecem aqui assim que a integração é ativada e um gatilho acontece no CRM." icon={<PlugZap size={20} />} />
          ) : (
            <>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="text-left text-xs uppercase text-ink-500">
                    <tr>
                      <th className="py-2 pr-3">Data</th>
                      <th className="py-2 pr-3">Evento</th>
                      <th className="py-2 pr-3">Cliente</th>
                      <th className="py-2 pr-3">Plano</th>
                      <th className="py-2 pr-3">Valor</th>
                      <th className="py-2 pr-3">Status</th>
                      <th className="py-2" />
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-ink-100">
                    {events.items.map((ev) => (
                      <tr key={ev.id}>
                        <td className="py-2 pr-3 text-ink-600">{formatDate(ev.occurredAt)}</td>
                        <td className="py-2 pr-3">
                          <span className="font-medium text-ink-900">{KIND_LABELS[ev.kind]}</span>
                          <span className="ml-1 text-xs text-ink-400">({ev.eventName})</span>
                        </td>
                        <td className="py-2 pr-3">{ev.client?.name ?? "Cliente excluído"}</td>
                        <td className="py-2 pr-3 text-ink-600">{ev.service?.name ?? "—"}</td>
                        <td className="py-2 pr-3 text-ink-600">{ev.value ? Number(ev.value).toLocaleString("pt-BR", { style: "currency", currency: "BRL" }) : "—"}</td>
                        <td className="py-2 pr-3">
                          <span title={ev.lastError ?? undefined} className="cursor-help">
                            <Badge color={STATUS_LABELS[ev.status].color}>{STATUS_LABELS[ev.status].label}</Badge>
                          </span>
                          {ev.testEventCode && <span className="ml-1 text-xs text-ink-400">teste</span>}
                          {ev.lastError && <p className="mt-1 max-w-xs truncate text-xs text-red-600" title={ev.lastError}>{ev.lastError}</p>}
                        </td>
                        <td className="py-2 text-right">
                          {(ev.status === "FAILED" || ev.status === "SKIPPED") && (
                            <Button variant="ghost" onClick={() => retryMutation.mutate(ev.id)}>
                              <RotateCcw size={14} /> Reenviar
                            </Button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="mt-4 flex items-center justify-end gap-2 text-sm text-ink-600">
                <Button variant="secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>
                  Anterior
                </Button>
                <span>
                  Página {page} de {totalPages}
                </span>
                <Button variant="secondary" disabled={page >= totalPages} onClick={() => setPage(page + 1)}>
                  Próxima
                </Button>
              </div>
            </>
          )}
        </Card>
      </div>

      <Modal open={Boolean(syncTarget)} onClose={() => setSyncTarget(null)} title="Confirmar sincronização">
        <p className="text-sm text-ink-700">
          Enviar à Meta a lista de clientes ativos de <strong>{syncTarget?.label}</strong>? Os dados (e-mail, telefone, nome) vão com hash SHA-256 e
          substituem o conteúdo atual do público: clientes que cancelaram ou se opuseram saem da lista.
        </p>
        <div className="mt-5 flex justify-end gap-2">
          <Button variant="secondary" onClick={() => setSyncTarget(null)}>
            Cancelar
          </Button>
          <Button loading={syncMutation.isPending} onClick={() => syncMutation.mutate(syncTarget?.serviceId)}>
            Sincronizar
          </Button>
        </div>
      </Modal>
    </div>
  );
}

function Stat({ label, value, small }: { label: string; value: string | number; small?: boolean }) {
  return (
    <Card className="p-4">
      <p className="text-xs text-ink-500">{label}</p>
      <p className={`mt-1 font-semibold text-ink-950 ${small ? "text-sm" : "text-xl"}`}>{value}</p>
    </Card>
  );
}

function SettingsForm({
  settings,
  stages,
  saving,
  testing,
  onSave,
  onTest,
}: {
  settings: MetaSettings;
  stages: FunnelStage[];
  saving: boolean;
  testing: boolean;
  onSave: (payload: Record<string, unknown>) => void;
  onTest: () => void;
}) {
  const [enabled, setEnabled] = useState(settings.enabled);
  const [testMode, setTestMode] = useState(settings.testMode);
  const [audiencesEnabled, setAudiencesEnabled] = useState(settings.audiencesEnabled);
  const [enabledEvents, setEnabledEvents] = useState<EventKind[]>(settings.enabledEvents);

  useEffect(() => {
    setEnabled(settings.enabled);
    setTestMode(settings.testMode);
    setAudiencesEnabled(settings.audiencesEnabled);
    setEnabledEvents(settings.enabledEvents);
  }, [settings]);

  function toggleEvent(kind: EventKind) {
    setEnabledEvents((current) => (current.includes(kind) ? current.filter((k) => k !== kind) : [...current, kind]));
  }

  function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const text = (name: string) => ((form.get(name) as string | null) ?? "").trim();
    onSave({
      enabled,
      testMode,
      audiencesEnabled,
      enabledEvents,
      pixelId: text("pixelId"),
      testEventCode: text("testEventCode"),
      adAccountId: text("adAccountId"),
      qualifiedStageId: text("qualifiedStageId") || null,
      contractedStageId: text("contractedStageId") || null,
      legalBasisNote: text("legalBasisNote"),
      ...(text("accessToken") ? { accessToken: text("accessToken") } : {}),
    });
    (e.currentTarget.elements.namedItem("accessToken") as HTMLInputElement).value = "";
  }

  return (
    <Card className="p-5">
      <form onSubmit={handleSubmit} className="space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-base font-semibold text-ink-950">Configuração</h2>
          <div className="flex items-center gap-3 text-sm text-ink-700">
            <span>Integração ativa</span>
            <Switch checked={enabled} onChange={() => setEnabled(!enabled)} />
          </div>
        </div>

        <div className="grid gap-4 md:grid-cols-2">
          <div>
            <Label>ID do Pixel / Dataset</Label>
            <Input name="pixelId" defaultValue={settings.pixelId ?? ""} placeholder="Ex.: 123456789012345" inputMode="numeric" />
          </div>
          <div>
            <Label>Token de acesso da Conversions API</Label>
            <Input
              name="accessToken"
              type="password"
              autoComplete="off"
              placeholder={settings.hasAccessToken ? "Token salvo (deixe vazio para manter)" : "Cole o token gerado no Gerenciador de Eventos"}
            />
          </div>
          <div>
            <Label>Código de evento de teste</Label>
            <Input name="testEventCode" defaultValue={settings.testEventCode ?? ""} placeholder="Ex.: TEST12345" />
          </div>
          <div className="flex items-end gap-3 pb-2 text-sm text-ink-700">
            <Switch checked={testMode} onChange={() => setTestMode(!testMode)} />
            <span>Ambiente de teste (envia com o código de teste; os eventos aparecem só em “Eventos de teste”)</span>
          </div>
          <div>
            <Label>Etapa do funil que significa “Plano contratado”</Label>
            <Select name="contractedStageId" defaultValue={settings.contractedStageId ?? ""}>
              <option value="">Nenhuma (usar o vínculo do plano como Ativo)</option>
              {stages.map((stage) => (
                <option key={stage.id} value={stage.id}>
                  {stage.name}
                </option>
              ))}
            </Select>
            <p className="mt-1 text-xs text-ink-500">Com uma etapa escolhida, a conversão é enviada só quando o cliente entra nela.</p>
          </div>
          <div>
            <Label>Etapa do funil que significa “Lead qualificado”</Label>
            <Select name="qualifiedStageId" defaultValue={settings.qualifiedStageId ?? ""}>
              <option value="">Nenhuma</option>
              {stages.map((stage) => (
                <option key={stage.id} value={stage.id}>
                  {stage.name}
                </option>
              ))}
            </Select>
          </div>
          <div>
            <Label>ID da conta de anúncios (públicos)</Label>
            <Input name="adAccountId" defaultValue={settings.adAccountId ?? ""} placeholder="Ex.: act_123456789" />
          </div>
        </div>

        <div>
          <Label>Eventos enviados</Label>
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {(Object.keys(KIND_LABELS) as EventKind[]).map((kind) => (
              <label key={kind} className="flex items-center gap-2 rounded-lg border border-ink-100 px-3 py-2 text-sm text-ink-700">
                <input type="checkbox" checked={enabledEvents.includes(kind)} onChange={() => toggleEvent(kind)} />
                {KIND_LABELS[kind]} <span className="text-xs text-ink-400">({settings.eventNames[kind]})</span>
              </label>
            ))}
          </div>
        </div>

        <div className="flex items-center gap-3 text-sm text-ink-700">
          <Switch checked={audiencesEnabled} onChange={() => setAudiencesEnabled(!audiencesEnabled)} />
          <span>Públicos personalizados de compradores (exige token com permissão ads_management e a conta de anúncios)</span>
        </div>

        <div>
          <Label>Base legal e finalidade (LGPD)</Label>
          <Textarea
            name="legalBasisNote"
            rows={2}
            defaultValue={settings.legalBasisNote ?? ""}
            placeholder="Ex.: Legítimo interesse — mensuração e otimização de anúncios; informado na Política de Privacidade em dd/mm/aaaa."
          />
        </div>

        {settings.lastTestAt && (
          <div className={`rounded-lg px-3 py-2 text-sm ${settings.lastTestOk ? "bg-green-50 text-green-800" : "bg-red-50 text-red-800"}`}>
            <p className="flex items-center gap-2 font-medium">
              {settings.lastTestOk ? <CheckCircle2 size={16} /> : <XCircle size={16} />}
              Último teste em {formatDate(settings.lastTestAt)}: {settings.lastTestOk ? "conectado" : "com falha"}
            </p>
            <p className="mt-1 whitespace-pre-line">{settings.lastTestMessage}</p>
          </div>
        )}

        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="secondary" loading={testing} onClick={onTest}>
            <PlugZap size={16} /> Testar integração
          </Button>
          <Button type="submit" loading={saving}>
            Salvar
          </Button>
        </div>
      </form>
    </Card>
  );
}
