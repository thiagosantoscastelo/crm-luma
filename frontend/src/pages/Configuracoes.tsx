import { useState, FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { QrCode, RefreshCw, Plus, Trash2, CheckCircle2, XCircle, Pencil, Upload, FileText, Search, Key, Send, Webhook } from "lucide-react";
import { api, getApiErrorMessage } from "../api/client";
import { AISettings, WhatsAppInstance, KnowledgeDocument, AISendableFile } from "../types";
import { PageHeader, Button, Modal, Input, Select, Label, Textarea, Card, Switch, LoadingState, Badge, SearchableSelect } from "../components/ui";

const INSTANCE_PURPOSE_LABELS: Record<WhatsAppInstance["purpose"], string> = {
  ATENDIMENTO: "Atendimento",
  FOLLOWUP: "Follow-ups",
  COBRANCA: "Cobrança",
};

type ConfigTab = "evolution" | "ai" | "knowledge" | "files";

export function Configuracoes() {
  const [tab, setTab] = useState<ConfigTab>("evolution");

  return (
    <div>
      <PageHeader title="Configurações" subtitle="Integração com WhatsApp e Inteligência Artificial" />
      <div className="border-b border-ink-100 bg-white px-8">
        <div className="flex gap-6 overflow-x-auto">
          {[
            { key: "evolution", label: "WhatsApp (Evolution API)" },
            { key: "ai", label: "Inteligência Artificial" },
            { key: "knowledge", label: "Base de conhecimento" },
            { key: "files", label: "Arquivos para envio" },
          ].map((t) => (
            <button
              key={t.key}
              onClick={() => setTab(t.key as ConfigTab)}
              className={`whitespace-nowrap border-b-2 py-3 text-sm font-medium ${
                tab === t.key ? "border-ink-800 text-ink-950" : "border-transparent text-ink-400 hover:text-ink-700"
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>
      <div className="p-4 lg:p-8">
        {tab === "evolution" ? <EvolutionTab /> : tab === "ai" ? <AITab /> : tab === "knowledge" ? <KnowledgeTab /> : <SendableFilesTab />}
      </div>
    </div>
  );
}

function EvolutionTab() {
  const { data: status, isLoading, refetch, isRefetching } = useQuery({
    queryKey: ["evolution-status"],
    queryFn: async () => (await api.get("/settings/evolution/status")).data,
  });

  const { data: qr, refetch: refetchQr, isFetching: loadingQr } = useQuery({
    queryKey: ["evolution-qr"],
    queryFn: async () => (await api.get("/settings/evolution/qrcode")).data,
    enabled: false,
  });

  const webhookMutation = useMutation({
    mutationFn: async () => api.post("/settings/evolution/configure-webhook"),
    meta: { skipGlobalErrorToast: true },
  });

  if (isLoading) return <LoadingState />;

  const connected = status?.state === "open" || status?.state === "connected";

  return (
    <>
    <Card className="max-w-xl p-6">
      <div className="flex items-center justify-between">
        <div>
          <p className="text-sm text-ink-500">Instância</p>
          <p className="font-medium text-ink-950">{status?.instanceName || "não configurada"}</p>
        </div>
        <div className="flex items-center gap-2">
          {connected ? (
            <span className="flex items-center gap-1.5 rounded-full bg-ink-100 px-3 py-1 text-xs font-medium text-ink-700">
              <CheckCircle2 size={14} className="text-emerald-600" />
              Conectado
            </span>
          ) : (
            <span className="flex items-center gap-1.5 rounded-full bg-red-50 px-3 py-1 text-xs font-medium text-red-700">
              <XCircle size={14} />
              {status?.state ?? "Desconectado"}
            </span>
          )}
          <button onClick={() => refetch()} className="rounded-lg p-2 text-ink-500 hover:bg-ink-100" title="Atualizar status">
            <RefreshCw size={16} className={isRefetching ? "animate-spin" : ""} />
          </button>
        </div>
      </div>

      {!connected && (
        <div className="mt-5 border-t border-ink-100 pt-5">
          <Button variant="secondary" onClick={() => refetchQr()} loading={loadingQr}>
            <QrCode size={16} />
            Gerar QR Code de conexão
          </Button>
          {qr?.base64 && (
            <div className="mt-4 flex justify-center rounded-lg border border-ink-100 p-4">
              <img src={qr.base64} alt="QR Code Evolution API" className="h-56 w-56" />
            </div>
          )}
        </div>
      )}

      <div className="mt-5 border-t border-ink-100 pt-5">
        <div className="flex items-center justify-between gap-3">
          <div>
            <p className="text-sm font-medium text-ink-900">Webhook de mensagens</p>
            <p className="mt-0.5 text-xs text-ink-500">
              Se mensagens desta instância pararem de chegar (ex: depois de reconectar), reconfigure o webhook aqui.
            </p>
          </div>
          <Button variant="secondary" onClick={() => webhookMutation.mutate()} loading={webhookMutation.isPending}>
            <Webhook size={16} />
            Configurar webhook
          </Button>
        </div>
        {webhookMutation.isSuccess && <p className="mt-2 text-xs text-ink-700">Webhook configurado com sucesso.</p>}
        {webhookMutation.isError && <p className="mt-2 text-xs text-red-600">{getApiErrorMessage(webhookMutation.error)}</p>}
      </div>

      <p className="mt-5 text-xs text-ink-400">
        As credenciais da Evolution API (URL, chave e nome da instância) são definidas nas variáveis de ambiente do backend
        (EVOLUTION_API_URL, EVOLUTION_API_KEY, EVOLUTION_INSTANCE_NAME). Essa é a instância padrão, usada quando nenhuma
        instância específica está configurada abaixo para um módulo.
      </p>
    </Card>
    <WhatsAppInstancesSection />
    </>
  );
}

function WhatsAppInstancesSection() {
  const queryClient = useQueryClient();
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<WhatsAppInstance | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [qrInstanceId, setQrInstanceId] = useState<string | null>(null);
  const [webhookNotice, setWebhookNotice] = useState<string | null>(null);

  const { data: instances, isLoading } = useQuery({
    queryKey: ["whatsapp-instances"],
    queryFn: async () => (await api.get<WhatsAppInstance[]>("/settings/whatsapp-instances")).data,
  });

  const saveMutation = useMutation({
    mutationFn: async (payload: Record<string, unknown> & { id?: string }) => {
      const { id, ...rest } = payload;
      return id
        ? api.put(`/settings/whatsapp-instances/${id}`, rest)
        : api.post<{ webhookWarning?: string }>("/settings/whatsapp-instances", rest);
    },
    onSuccess: (res) => {
      setFormOpen(false);
      setEditing(null);
      setFormError(null);
      setWebhookNotice(res?.data?.webhookWarning ?? null);
      queryClient.invalidateQueries({ queryKey: ["whatsapp-instances"] });
    },
    onError: (err) => setFormError(getApiErrorMessage(err)),
    meta: { skipGlobalErrorToast: true },
  });

  const toggleMutation = useMutation({
    mutationFn: async (id: string) => api.patch(`/settings/whatsapp-instances/${id}/toggle`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["whatsapp-instances"] }),
  });

  const webhookMutation = useMutation({
    mutationFn: async (id: string) => api.post(`/settings/whatsapp-instances/${id}/configure-webhook`),
    onSuccess: () => setWebhookNotice("Webhook configurado com sucesso."),
    onError: (err) => setWebhookNotice(getApiErrorMessage(err)),
    meta: { skipGlobalErrorToast: true },
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => api.delete(`/settings/whatsapp-instances/${id}`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["whatsapp-instances"] }),
  });

  function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const apiKey = form.get("apiKey");
    saveMutation.mutate({
      id: editing?.id,
      label: form.get("label"),
      instanceName: form.get("instanceName"),
      apiUrl: ((form.get("apiUrl") as string | null) ?? "").trim(),
      purpose: form.get("purpose"),
      ...(apiKey ? { apiKey } : {}),
    });
  }

  return (
    <Card className="mt-6 max-w-xl p-6">
      <div className="flex items-center justify-between">
        <div>
          <p className="font-medium text-ink-950">Instâncias por módulo</p>
          <p className="mt-0.5 text-xs text-ink-500">Defina números diferentes para atendimento, follow-ups e cobrança</p>
        </div>
        <Button variant="secondary" onClick={() => setFormOpen(true)}>
          <Plus size={14} />
          Nova instância
        </Button>
      </div>

      {webhookNotice && <p className="mt-3 text-xs text-ink-600">{webhookNotice}</p>}

      {isLoading ? (
        <LoadingState />
      ) : instances?.length === 0 ? (
        <p className="mt-4 text-sm text-ink-400">Nenhuma instância cadastrada — todos os módulos usam a instância padrão acima.</p>
      ) : (
        <div className="mt-4 space-y-2">
          {instances?.map((instance) => (
            <div key={instance.id} className="rounded-lg border border-ink-100 p-3">
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-ink-950">{instance.label}</p>
                  <p className="truncate text-xs text-ink-500">{instance.instanceName}</p>
                </div>
                <div className="flex flex-shrink-0 items-center gap-2">
                  <Badge>{INSTANCE_PURPOSE_LABELS[instance.purpose]}</Badge>
                  <Switch checked={instance.active} onChange={() => toggleMutation.mutate(instance.id)} />
                  <button
                    onClick={() => setQrInstanceId(instance.id)}
                    className="rounded-lg p-1.5 text-ink-500 hover:bg-ink-100"
                    title="Ver status / QR Code"
                  >
                    <QrCode size={15} />
                  </button>
                  <button
                    onClick={() => webhookMutation.mutate(instance.id)}
                    disabled={webhookMutation.isPending}
                    className="rounded-lg p-1.5 text-ink-500 hover:bg-ink-100 disabled:opacity-40"
                    title="Reconfigurar webhook (se as mensagens pararem de chegar)"
                  >
                    <Webhook size={15} />
                  </button>
                  <button
                    onClick={() => {
                      setEditing(instance);
                      setFormOpen(true);
                    }}
                    className="rounded-lg p-1.5 text-ink-500 hover:bg-ink-100"
                  >
                    <Pencil size={15} />
                  </button>
                  <button
                    onClick={() => deleteMutation.mutate(instance.id)}
                    className="rounded-lg p-1.5 text-red-600 hover:bg-red-50"
                  >
                    <Trash2 size={15} />
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      <Modal
        open={formOpen}
        onClose={() => {
          setFormOpen(false);
          setEditing(null);
          setFormError(null);
        }}
        title={editing ? "Editar instância" : "Nova instância"}
      >
        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <Label>Nome (para identificação interna)</Label>
            <Input name="label" defaultValue={editing?.label ?? ""} placeholder="Ex: Número de cobrança" required />
          </div>
          <div>
            <Label>Nome da instância na Evolution API</Label>
            <Input name="instanceName" defaultValue={editing?.instanceName ?? ""} required />
          </div>
          <div>
            <Label>Módulo responsável</Label>
            <Select name="purpose" defaultValue={editing?.purpose ?? "ATENDIMENTO"}>
              {Object.entries(INSTANCE_PURPOSE_LABELS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </Select>
          </div>
          <div>
            <Label>URL da API (opcional — em branco usa a URL padrão)</Label>
            <Input name="apiUrl" defaultValue={editing?.apiUrl ?? ""} placeholder="https://minha-evolution-api.com" />
          </div>
          <div>
            <Label>{editing ? "Nova chave de API (opcional)" : "Chave de API (opcional — em branco usa a chave padrão)"}</Label>
            <Input name="apiKey" type="password" placeholder={editing?.apiKeyMasked ? `Atual: ${editing.apiKeyMasked}` : undefined} />
          </div>
          {formError && <p className="text-sm text-red-600">{formError}</p>}
          <Button type="submit" className="w-full" loading={saveMutation.isPending}>
            Salvar instância
          </Button>
        </form>
      </Modal>

      {qrInstanceId && <InstanceStatusModal instanceId={qrInstanceId} onClose={() => setQrInstanceId(null)} />}
    </Card>
  );
}

function InstanceStatusModal({ instanceId, onClose }: { instanceId: string; onClose: () => void }) {
  const { data: status, isLoading, refetch, isRefetching } = useQuery({
    queryKey: ["whatsapp-instance-status", instanceId],
    queryFn: async () => (await api.get(`/settings/whatsapp-instances/${instanceId}/status`)).data,
  });

  const { data: qr, refetch: refetchQr, isFetching: loadingQr } = useQuery({
    queryKey: ["whatsapp-instance-qr", instanceId],
    queryFn: async () => (await api.get(`/settings/whatsapp-instances/${instanceId}/qrcode`)).data,
    enabled: false,
  });

  const connected = status?.state === "open" || status?.state === "connected";

  return (
    <Modal open onClose={onClose} title="Status da instância">
      {isLoading ? (
        <LoadingState />
      ) : (
        <div>
          <div className="flex items-center justify-between">
            {connected ? (
              <span className="flex items-center gap-1.5 rounded-full bg-ink-100 px-3 py-1 text-xs font-medium text-ink-700">
                <CheckCircle2 size={14} className="text-emerald-600" />
                Conectado
              </span>
            ) : (
              <span className="flex items-center gap-1.5 rounded-full bg-red-50 px-3 py-1 text-xs font-medium text-red-700">
                <XCircle size={14} />
                {status?.state ?? "Desconectado"}
              </span>
            )}
            <button onClick={() => refetch()} className="rounded-lg p-2 text-ink-500 hover:bg-ink-100" title="Atualizar status">
              <RefreshCw size={16} className={isRefetching ? "animate-spin" : ""} />
            </button>
          </div>

          {!connected && (
            <div className="mt-5 border-t border-ink-100 pt-5">
              <Button variant="secondary" onClick={() => refetchQr()} loading={loadingQr}>
                <QrCode size={16} />
                Gerar QR Code de conexão
              </Button>
              {qr?.base64 && (
                <div className="mt-4 flex justify-center rounded-lg border border-ink-100 p-4">
                  <img src={qr.base64} alt="QR Code Evolution API" className="h-56 w-56" />
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}

function ModelField({
  provider,
  apiKey,
  defaultValue,
}: {
  provider: AISettings["provider"];
  apiKey: string;
  defaultValue?: string;
}) {
  const [model, setModel] = useState(defaultValue ?? "");
  const [models, setModels] = useState<string[] | null>(null);

  const fetchMutation = useMutation({
    mutationFn: async () => (await api.post<{ models: string[] }>("/ai-settings/models", { provider, apiKey })).data,
    onSuccess: (data) => setModels(data.models),
    meta: { skipGlobalErrorToast: true },
  });

  if (provider === "CUSTOM") {
    return (
      <div>
        <Label>Modelo</Label>
        <Input name="model" defaultValue={defaultValue} placeholder="nome-do-modelo" required />
      </div>
    );
  }

  return (
    <div>
      <div className="mb-1.5 flex items-center justify-between">
        <Label>Modelo</Label>
        <button
          type="button"
          onClick={() => fetchMutation.mutate()}
          disabled={!apiKey || fetchMutation.isPending}
          className="flex items-center gap-1 text-xs font-medium text-ink-700 hover:underline disabled:cursor-not-allowed disabled:text-ink-300 disabled:no-underline"
        >
          <Search size={12} />
          {fetchMutation.isPending ? "Buscando..." : "Buscar modelos"}
        </button>
      </div>
      {models ? (
        <SearchableSelect
          name="model"
          value={model}
          onChange={setModel}
          required
          placeholder="Selecione um modelo"
          options={models.map((m) => ({ value: m, label: m }))}
        />
      ) : (
        <Input
          name="model"
          value={model}
          onChange={(e) => setModel(e.target.value)}
          placeholder={provider === "ANTHROPIC" ? "claude-sonnet-5" : "gpt-4o-mini"}
          required
        />
      )}
      {fetchMutation.isError && <p className="mt-1 text-xs text-red-600">{getApiErrorMessage(fetchMutation.error)}</p>}
      {!apiKey && <p className="mt-1 text-xs text-ink-400">Informe a chave de API acima para buscar os modelos disponíveis.</p>}
    </div>
  );
}

function AuxKeySection() {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const { data } = useQuery({
    queryKey: ["ai-aux-key"],
    queryFn: async () => (await api.get<{ configured: boolean; maskedKey: string | null }>("/ai-settings/aux-key")).data,
  });

  const saveMutation = useMutation({
    mutationFn: async (apiKey: string) => api.put("/ai-settings/aux-key", { apiKey }),
    onSuccess: () => {
      setOpen(false);
      setError(null);
      queryClient.invalidateQueries({ queryKey: ["ai-aux-key"] });
    },
    onError: (err) => setError(getApiErrorMessage(err)),
    meta: { skipGlobalErrorToast: true },
  });

  const removeMutation = useMutation({
    mutationFn: async () => api.delete("/ai-settings/aux-key"),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["ai-aux-key"] }),
  });

  function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    saveMutation.mutate(String(form.get("apiKey") ?? ""));
  }

  return (
    <Card className="mb-4 p-4">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-lg bg-ink-100 text-ink-700">
            <Key size={15} />
          </div>
          <div>
            <p className="text-sm font-medium text-ink-950">Chave da OpenAI para busca e transcrição</p>
            <p className="mt-0.5 text-xs text-ink-500">
              Usada só pela base de conhecimento (embeddings) e pela transcrição de áudio (Whisper) — independente do
              provedor de chat ativo abaixo.{" "}
              {data?.configured ? <span className="text-ink-700">Configurada ({data.maskedKey}).</span> : "Ainda não configurada."}
            </p>
          </div>
        </div>
        <div className="flex flex-shrink-0 items-center gap-2">
          <Button variant="secondary" onClick={() => setOpen(true)}>
            {data?.configured ? "Trocar" : "Configurar"}
          </Button>
          {data?.configured && (
            <button onClick={() => removeMutation.mutate()} className="rounded-lg p-2 text-red-600 hover:bg-red-50" title="Remover chave">
              <Trash2 size={16} />
            </button>
          )}
        </div>
      </div>

      <Modal open={open} onClose={() => setOpen(false)} title="Chave da OpenAI">
        <form onSubmit={handleSubmit} className="space-y-4">
          <p className="text-sm text-ink-500">
            Se o provedor de chat ativo já for a OpenAI, essa chave é opcional — o sistema reaproveita a mesma chave
            automaticamente.
          </p>
          <div>
            <Label>Chave de API da OpenAI</Label>
            <Input name="apiKey" type="password" placeholder={data?.maskedKey ? `Atual: ${data.maskedKey}` : "sk-..."} required />
          </div>
          {error && <p className="text-sm text-red-600">{error}</p>}
          <Button type="submit" className="w-full" loading={saveMutation.isPending}>
            Salvar chave
          </Button>
        </form>
      </Modal>
    </Card>
  );
}

function AITab() {
  const queryClient = useQueryClient();
  const [createOpen, setCreateOpen] = useState(false);
  const [editing, setEditing] = useState<AISettings | null>(null);
  const [provider, setProvider] = useState<AISettings["provider"]>("OPENAI");
  const [createApiKey, setCreateApiKey] = useState("");
  const [editApiKey, setEditApiKey] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [editError, setEditError] = useState<string | null>(null);

  const { data: settingsList, isLoading } = useQuery({
    queryKey: ["ai-settings"],
    queryFn: async () => (await api.get<AISettings[]>("/ai-settings")).data,
  });

  const { data: instances } = useQuery({
    queryKey: ["whatsapp-instances"],
    queryFn: async () => (await api.get<WhatsAppInstance[]>("/settings/whatsapp-instances")).data,
  });

  const createMutation = useMutation({
    mutationFn: async (payload: Record<string, unknown>) => api.post("/ai-settings", payload),
    onSuccess: () => {
      setCreateOpen(false);
      setError(null);
      queryClient.invalidateQueries({ queryKey: ["ai-settings"] });
    },
    onError: (err) => setError(getApiErrorMessage(err)),
    meta: { skipGlobalErrorToast: true },
  });

  const updateMutation = useMutation({
    mutationFn: async ({ id, payload }: { id: string; payload: Record<string, unknown> }) => api.put(`/ai-settings/${id}`, payload),
    onSuccess: () => {
      setEditing(null);
      setEditError(null);
      queryClient.invalidateQueries({ queryKey: ["ai-settings"] });
    },
    onError: (err) => setEditError(getApiErrorMessage(err)),
    meta: { skipGlobalErrorToast: true },
  });

  const toggleMutation = useMutation({
    mutationFn: async ({ id, active }: { id: string; active: boolean }) => api.put(`/ai-settings/${id}`, { active }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["ai-settings"] }),
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => api.delete(`/ai-settings/${id}`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["ai-settings"] }),
  });

  function handleCreate(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    createMutation.mutate({
      name: form.get("name"),
      provider,
      apiKey: form.get("apiKey"),
      model: form.get("model"),
      baseUrl: provider === "CUSTOM" ? form.get("baseUrl") : undefined,
      systemPrompt: form.get("systemPrompt"),
      temperature: Number(form.get("temperature")),
      maxTokens: Number(form.get("maxTokens")),
      whatsAppInstanceId: form.get("whatsAppInstanceId") || null,
    });
  }

  function handleUpdate(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!editing) return;
    const form = new FormData(e.currentTarget);
    const apiKey = form.get("apiKey");
    updateMutation.mutate({
      id: editing.id,
      payload: {
        name: form.get("name"),
        model: form.get("model"),
        baseUrl: editing.provider === "CUSTOM" ? form.get("baseUrl") : undefined,
        systemPrompt: form.get("systemPrompt"),
        temperature: Number(form.get("temperature")),
        maxTokens: Number(form.get("maxTokens")),
        whatsAppInstanceId: form.get("whatsAppInstanceId") || null,
        ...(apiKey ? { apiKey } : {}),
      },
    });
  }

  if (isLoading) return <LoadingState />;

  return (
    <>
      <AuxKeySection />

      <div className="mb-4 flex justify-end">
        <Button
          onClick={() => {
            setCreateApiKey("");
            setCreateOpen(true);
          }}
        >
          <Plus size={16} />
          Nova configuração de IA
        </Button>
      </div>

      <div className="space-y-3">
        {settingsList?.length === 0 && <p className="text-sm text-ink-400">Nenhuma configuração de IA cadastrada.</p>}
        {settingsList?.map((s) => (
          <Card key={s.id} className="flex items-center justify-between p-4">
            <div>
              <div className="flex items-center gap-2">
                <p className="font-medium text-ink-950">{s.name}</p>
                <Badge>{s.whatsAppInstance ? s.whatsAppInstance.label : "IA padrão"}</Badge>
              </div>
              <p className="mt-0.5 text-xs text-ink-500">
                {s.provider} · {s.model} · Chave: {s.apiKeyMasked}
              </p>
            </div>
            <div className="flex items-center gap-3">
              <Switch checked={s.active} onChange={() => toggleMutation.mutate({ id: s.id, active: !s.active })} />
              <button
                onClick={() => {
                  setEditApiKey("");
                  setEditing(s);
                }}
                className="rounded-lg p-2 text-ink-500 hover:bg-ink-100"
              >
                <Pencil size={16} />
              </button>
              <button onClick={() => deleteMutation.mutate(s.id)} className="rounded-lg p-2 text-red-600 hover:bg-red-50">
                <Trash2 size={16} />
              </button>
            </div>
          </Card>
        ))}
      </div>

      <Modal open={createOpen} onClose={() => setCreateOpen(false)} title="Nova configuração de IA">
        <form onSubmit={handleCreate} className="space-y-4">
          <div>
            <Label>Nome (para identificação interna)</Label>
            <Input name="name" placeholder="Ex: IA Vendas" required />
          </div>
          <div>
            <Label>Número vinculado</Label>
            <Select name="whatsAppInstanceId" defaultValue="">
              <option value="">IA padrão (sem número específico)</option>
              {instances?.map((i) => (
                <option key={i.id} value={i.id}>
                  {i.label}
                </option>
              ))}
            </Select>
            <p className="mt-1 text-xs text-ink-400">
              A conversa que chegar por esse número usa essa IA. Sem número, é a IA usada quando o número da conversa não tem uma
              própria.
            </p>
          </div>
          <div>
            <Label>Provedor</Label>
            <Select value={provider} onChange={(e) => setProvider(e.target.value as AISettings["provider"])}>
              <option value="OPENAI">OpenAI</option>
              <option value="ANTHROPIC">Anthropic (Claude)</option>
              <option value="CUSTOM">Outro (compatível com API REST tipo OpenAI)</option>
            </Select>
          </div>
          {provider === "CUSTOM" && (
            <div>
              <Label>URL base da API</Label>
              <Input name="baseUrl" placeholder="https://minha-api.com/v1" required />
            </div>
          )}
          <div>
            <Label>Chave de API</Label>
            <Input name="apiKey" type="password" value={createApiKey} onChange={(e) => setCreateApiKey(e.target.value)} required />
          </div>
          <ModelField provider={provider} apiKey={createApiKey} />
          <div>
            <Label>Prompt de sistema / persona</Label>
            <Textarea name="systemPrompt" rows={4} required placeholder="Você é a assistente virtual da Luma Benefícios..." />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label>Temperatura</Label>
              <Input name="temperature" type="number" step="0.1" min={0} max={2} defaultValue={0.7} />
            </div>
            <div>
              <Label>Máx. tokens</Label>
              <Input name="maxTokens" type="number" min={1} defaultValue={1024} />
            </div>
          </div>
          {error && <p className="text-sm text-red-600">{error}</p>}
          <Button type="submit" className="w-full" loading={createMutation.isPending}>
            Salvar configuração
          </Button>
        </form>
      </Modal>

      {editing && (
        <Modal open onClose={() => setEditing(null)} title={`Editar configuração · ${editing.name}`}>
          <form onSubmit={handleUpdate} className="space-y-4">
            <div>
              <Label>Nome (para identificação interna)</Label>
              <Input name="name" defaultValue={editing.name} required />
            </div>
            <div>
              <Label>Número vinculado</Label>
              <Select name="whatsAppInstanceId" defaultValue={editing.whatsAppInstanceId ?? ""}>
                <option value="">IA padrão (sem número específico)</option>
                {instances?.map((i) => (
                  <option key={i.id} value={i.id}>
                    {i.label}
                  </option>
                ))}
              </Select>
            </div>
            {editing.provider === "CUSTOM" && (
              <div>
                <Label>URL base da API</Label>
                <Input name="baseUrl" defaultValue={editing.baseUrl ?? ""} placeholder="https://minha-api.com/v1" required />
              </div>
            )}
            <div>
              <Label>Nova chave de API (opcional — só precisa pra buscar modelos novos)</Label>
              <Input
                name="apiKey"
                type="password"
                value={editApiKey}
                onChange={(e) => setEditApiKey(e.target.value)}
                placeholder={`Atual: ${editing.apiKeyMasked}`}
              />
            </div>
            <ModelField provider={editing.provider} apiKey={editApiKey} defaultValue={editing.model} />
            <div>
              <Label>Prompt de sistema / persona</Label>
              <Textarea name="systemPrompt" rows={4} defaultValue={editing.systemPrompt} required />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Temperatura</Label>
                <Input name="temperature" type="number" step="0.1" min={0} max={2} defaultValue={editing.temperature} />
              </div>
              <div>
                <Label>Máx. tokens</Label>
                <Input name="maxTokens" type="number" min={1} defaultValue={editing.maxTokens} />
              </div>
            </div>
            {editError && <p className="text-sm text-red-600">{editError}</p>}
            <Button type="submit" className="w-full" loading={updateMutation.isPending}>
              Salvar alterações
            </Button>
          </form>
        </Modal>
      )}
    </>
  );
}

const KNOWLEDGE_STATUS_LABELS: Record<KnowledgeDocument["status"], { label: string; color: string }> = {
  PROCESSING: { label: "Processando", color: "#A8822E" },
  READY: { label: "Pronto", color: "#1B7A4C" },
  FAILED: { label: "Falhou", color: "#8A2B2B" },
};

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function AiScopeCheckboxes({
  aiSettingsList,
  selected,
  onChange,
}: {
  aiSettingsList: AISettings[];
  selected: string[];
  onChange: (ids: string[]) => void;
}) {
  if (aiSettingsList.length === 0) return null;

  function toggle(id: string) {
    onChange(selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id]);
  }

  return (
    <div>
      <Label>Disponível para (deixe tudo desmarcado para liberar a todas as IAs)</Label>
      <div className="flex flex-wrap gap-2">
        {aiSettingsList.map((ai) => (
          <button
            key={ai.id}
            type="button"
            onClick={() => toggle(ai.id)}
            className={`rounded-full border px-3 py-1.5 text-xs font-medium transition-colors ${
              selected.includes(ai.id) ? "border-ink-700 bg-ink-800 text-white" : "border-ink-200 text-ink-600 hover:bg-ink-50"
            }`}
          >
            {ai.name}
          </button>
        ))}
      </div>
    </div>
  );
}

function aiNamesForLinks(links: { aiSettingsId: string }[] | undefined, aiSettingsList: AISettings[]): string | null {
  if (!links || links.length === 0) return null;
  const names = links.map((l) => aiSettingsList.find((ai) => ai.id === l.aiSettingsId)?.name).filter(Boolean);
  return names.length > 0 ? `Só para: ${names.join(", ")}` : null;
}

function KnowledgeTab() {
  const queryClient = useQueryClient();
  const [uploadOpen, setUploadOpen] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [aiSettingsIds, setAiSettingsIds] = useState<string[]>([]);

  const { data: documents, isLoading } = useQuery({
    queryKey: ["knowledge-documents"],
    queryFn: async () => (await api.get<KnowledgeDocument[]>("/knowledge")).data,
  });

  const { data: aiSettingsList } = useQuery({
    queryKey: ["ai-settings"],
    queryFn: async () => (await api.get<AISettings[]>("/ai-settings")).data,
  });

  const uploadMutation = useMutation({
    mutationFn: async ({ file, description }: { file: File; description: string }) => {
      const formData = new FormData();
      formData.append("file", file);
      if (description) formData.append("description", description);
      if (aiSettingsIds.length > 0) formData.append("aiSettingsIds", JSON.stringify(aiSettingsIds));
      return api.post("/knowledge", formData, { headers: { "Content-Type": "multipart/form-data" } });
    },
    onSuccess: () => {
      setUploadOpen(false);
      setUploadError(null);
      queryClient.invalidateQueries({ queryKey: ["knowledge-documents"] });
    },
    onError: (err) => setUploadError(getApiErrorMessage(err)),
    meta: { skipGlobalErrorToast: true },
  });

  const toggleMutation = useMutation({
    mutationFn: async (id: string) => api.patch(`/knowledge/${id}/toggle`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["knowledge-documents"] }),
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => api.delete(`/knowledge/${id}`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["knowledge-documents"] }),
  });

  function handleUploadSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const fileInput = e.currentTarget.elements.namedItem("file") as HTMLInputElement;
    const file = fileInput?.files?.[0];
    if (!file) {
      setUploadError("Selecione um arquivo");
      return;
    }
    uploadMutation.mutate({ file, description: String(form.get("description") ?? "") });
  }

  if (isLoading) return <LoadingState />;

  return (
    <>
      <div className="mb-4 flex items-center justify-between gap-3">
        <p className="text-sm text-ink-500">
          Documentos que a IA usa só como referência para responder com mais precisão (PDFs, textos ou imagens com
          descrição) — não são enviados ao cliente. Para arquivos que a IA pode anexar na conversa, use a aba
          "Arquivos para envio".
        </p>
        <Button
          onClick={() => {
            setUploadError(null);
            setAiSettingsIds([]);
            setUploadOpen(true);
          }}
        >
          <Upload size={16} />
          Novo documento
        </Button>
      </div>

      {documents?.length === 0 ? (
        <p className="text-sm text-ink-400">Nenhum documento cadastrado ainda.</p>
      ) : (
        <div className="space-y-2">
          {documents?.map((doc) => (
            <Card key={doc.id} className="flex items-center justify-between gap-3 p-4">
              <div className="flex min-w-0 items-center gap-3">
                <div className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-lg bg-ink-100 text-ink-700">
                  <FileText size={16} />
                </div>
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-ink-950">{doc.fileName}</p>
                  <p className="mt-0.5 truncate text-xs text-ink-500">
                    {formatBytes(doc.sizeBytes)}
                    {doc.description ? ` · ${doc.description}` : ""}
                  </p>
                  {aiNamesForLinks(doc.aiLinks, aiSettingsList ?? []) && (
                    <p className="mt-0.5 text-xs text-ink-400">{aiNamesForLinks(doc.aiLinks, aiSettingsList ?? [])}</p>
                  )}
                  {doc.status === "FAILED" && doc.errorMessage && <p className="mt-1 text-xs text-red-600">{doc.errorMessage}</p>}
                </div>
              </div>
              <div className="flex flex-shrink-0 items-center gap-2">
                <Badge color={KNOWLEDGE_STATUS_LABELS[doc.status].color}>{KNOWLEDGE_STATUS_LABELS[doc.status].label}</Badge>
                <Switch checked={doc.active} onChange={() => toggleMutation.mutate(doc.id)} />
                <button onClick={() => deleteMutation.mutate(doc.id)} className="rounded-lg p-2 text-red-600 hover:bg-red-50">
                  <Trash2 size={16} />
                </button>
              </div>
            </Card>
          ))}
        </div>
      )}

      <Modal open={uploadOpen} onClose={() => setUploadOpen(false)} title="Novo documento">
        <form onSubmit={handleUploadSubmit} className="space-y-4">
          <div>
            <Label>Arquivo (PDF, texto ou imagem)</Label>
            <input
              name="file"
              type="file"
              accept=".pdf,.txt,.md,image/*"
              required
              className="block w-full text-sm text-ink-700 file:mr-3 file:rounded-lg file:border-0 file:bg-ink-100 file:px-3 file:py-2 file:text-sm file:font-medium file:text-ink-700 hover:file:bg-ink-200"
            />
          </div>
          <div>
            <Label>Descrição (obrigatória de fato para imagens — não há leitura de texto na imagem)</Label>
            <Textarea name="description" rows={3} placeholder="Do que se trata este documento..." />
          </div>
          <AiScopeCheckboxes aiSettingsList={aiSettingsList ?? []} selected={aiSettingsIds} onChange={setAiSettingsIds} />
          {uploadError && <p className="text-sm text-red-600">{uploadError}</p>}
          <Button type="submit" className="w-full" loading={uploadMutation.isPending}>
            Enviar e processar
          </Button>
        </form>
      </Modal>
    </>
  );
}

function SendableFilesTab() {
  const queryClient = useQueryClient();
  const [uploadOpen, setUploadOpen] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [aiSettingsIds, setAiSettingsIds] = useState<string[]>([]);
  const [editing, setEditing] = useState<AISendableFile | null>(null);
  const [editAiIds, setEditAiIds] = useState<string[]>([]);
  const [editError, setEditError] = useState<string | null>(null);

  const { data: files, isLoading } = useQuery({
    queryKey: ["ai-sendable-files"],
    queryFn: async () => (await api.get<AISendableFile[]>("/ai-files")).data,
  });

  const { data: aiSettingsList } = useQuery({
    queryKey: ["ai-settings"],
    queryFn: async () => (await api.get<AISettings[]>("/ai-settings")).data,
  });

  const uploadMutation = useMutation({
    mutationFn: async ({ file, description }: { file: File; description: string }) => {
      const formData = new FormData();
      formData.append("file", file);
      formData.append("description", description);
      if (aiSettingsIds.length > 0) formData.append("aiSettingsIds", JSON.stringify(aiSettingsIds));
      return api.post("/ai-files", formData, { headers: { "Content-Type": "multipart/form-data" } });
    },
    onSuccess: () => {
      setUploadOpen(false);
      setUploadError(null);
      queryClient.invalidateQueries({ queryKey: ["ai-sendable-files"] });
    },
    onError: (err) => setUploadError(getApiErrorMessage(err)),
    meta: { skipGlobalErrorToast: true },
  });

  const toggleMutation = useMutation({
    mutationFn: async (id: string) => api.patch(`/ai-files/${id}/toggle`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["ai-sendable-files"] }),
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => api.delete(`/ai-files/${id}`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["ai-sendable-files"] }),
  });

  const editMutation = useMutation({
    mutationFn: async ({ id, formData }: { id: string; formData: FormData }) =>
      api.patch(`/ai-files/${id}`, formData, { headers: { "Content-Type": "multipart/form-data" } }),
    onSuccess: () => {
      setEditing(null);
      setEditError(null);
      queryClient.invalidateQueries({ queryKey: ["ai-sendable-files"] });
    },
    onError: (err) => setEditError(getApiErrorMessage(err)),
    meta: { skipGlobalErrorToast: true },
  });

  function openEdit(file: AISendableFile) {
    setEditError(null);
    setEditAiIds(file.aiLinks?.map((l) => l.aiSettingsId) ?? []);
    setEditing(file);
  }

  function handleEditSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!editing) return;
    const form = new FormData(e.currentTarget);
    const fileName = String(form.get("fileName") ?? "").trim();
    const description = String(form.get("description") ?? "").trim();
    const newFile = (e.currentTarget.elements.namedItem("file") as HTMLInputElement)?.files?.[0];
    if (!fileName || !description) {
      setEditError("Nome e descrição são obrigatórios");
      return;
    }
    const formData = new FormData();
    formData.append("fileName", fileName);
    formData.append("description", description);
    formData.append("aiSettingsIds", JSON.stringify(editAiIds));
    if (newFile) formData.append("file", newFile);
    editMutation.mutate({ id: editing.id, formData });
  }

  function handleUploadSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const fileInput = e.currentTarget.elements.namedItem("file") as HTMLInputElement;
    const file = fileInput?.files?.[0];
    const description = String(form.get("description") ?? "").trim();
    if (!file) {
      setUploadError("Selecione um arquivo");
      return;
    }
    if (!description) {
      setUploadError("A descrição é obrigatória — é o que a IA usa para decidir quando enviar este arquivo");
      return;
    }
    uploadMutation.mutate({ file, description });
  }

  if (isLoading) return <LoadingState />;

  return (
    <>
      <div className="mb-4 flex items-center justify-between gap-3">
        <p className="text-sm text-ink-500">
          Arquivos que a IA pode anexar e enviar ao cliente durante a conversa (ex: tabela de preços, folder,
          formulário) — separado da base de conhecimento. A descrição é o que a IA usa para decidir quando enviar
          cada um.
        </p>
        <Button
          onClick={() => {
            setUploadError(null);
            setAiSettingsIds([]);
            setUploadOpen(true);
          }}
        >
          <Send size={16} />
          Novo arquivo
        </Button>
      </div>

      {files?.length === 0 ? (
        <p className="text-sm text-ink-400">Nenhum arquivo cadastrado ainda.</p>
      ) : (
        <div className="space-y-2">
          {files?.map((file) => (
            <Card key={file.id} className="flex items-center justify-between gap-3 p-4">
              <div className="flex min-w-0 items-center gap-3">
                <div className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-lg bg-ink-100 text-ink-700">
                  <FileText size={16} />
                </div>
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-ink-950">{file.fileName}</p>
                  <p className="mt-0.5 truncate text-xs text-ink-500">
                    {formatBytes(file.sizeBytes)} · {file.description}
                  </p>
                  {aiNamesForLinks(file.aiLinks, aiSettingsList ?? []) && (
                    <p className="mt-0.5 text-xs text-ink-400">{aiNamesForLinks(file.aiLinks, aiSettingsList ?? [])}</p>
                  )}
                </div>
              </div>
              <div className="flex flex-shrink-0 items-center gap-2">
                <Switch checked={file.active} onChange={() => toggleMutation.mutate(file.id)} />
                <button onClick={() => openEdit(file)} className="rounded-lg p-2 text-ink-600 hover:bg-ink-100" title="Editar arquivo">
                  <Pencil size={16} />
                </button>
                <button onClick={() => deleteMutation.mutate(file.id)} className="rounded-lg p-2 text-red-600 hover:bg-red-50">
                  <Trash2 size={16} />
                </button>
              </div>
            </Card>
          ))}
        </div>
      )}

      <Modal open={uploadOpen} onClose={() => setUploadOpen(false)} title="Novo arquivo para envio">
        <form onSubmit={handleUploadSubmit} className="space-y-4">
          <div>
            <Label>Arquivo</Label>
            <input
              name="file"
              type="file"
              required
              className="block w-full text-sm text-ink-700 file:mr-3 file:rounded-lg file:border-0 file:bg-ink-100 file:px-3 file:py-2 file:text-sm file:font-medium file:text-ink-700 hover:file:bg-ink-200"
            />
          </div>
          <div>
            <Label>Descrição (obrigatória — a IA decide quando enviar com base nisso)</Label>
            <Textarea name="description" rows={3} required placeholder="Ex: Tabela de preços atualizada dos planos de saúde" />
          </div>
          <AiScopeCheckboxes aiSettingsList={aiSettingsList ?? []} selected={aiSettingsIds} onChange={setAiSettingsIds} />
          {uploadError && <p className="text-sm text-red-600">{uploadError}</p>}
          <Button type="submit" className="w-full" loading={uploadMutation.isPending}>
            Salvar arquivo
          </Button>
        </form>
      </Modal>

      <Modal open={!!editing} onClose={() => setEditing(null)} title="Editar arquivo para envio">
        {editing && (
          <form key={editing.id} onSubmit={handleEditSubmit} className="space-y-4">
            <div>
              <Label>Nome do arquivo</Label>
              <Input name="fileName" defaultValue={editing.fileName} required />
              <p className="mt-1 text-xs text-ink-400">No WhatsApp o nome vai sem acentos nem caracteres especiais.</p>
            </div>
            <div>
              <Label>Descrição (a IA decide quando enviar com base nisso)</Label>
              <Textarea name="description" rows={3} defaultValue={editing.description} required />
            </div>
            <AiScopeCheckboxes aiSettingsList={aiSettingsList ?? []} selected={editAiIds} onChange={setEditAiIds} />
            <div>
              <Label>Trocar arquivo (opcional)</Label>
              <p className="mb-1 text-xs text-ink-500">
                Atual:{" "}
                <a href={sendableFileSrc(editing.fileUrl)} target="_blank" rel="noreferrer" className="underline">
                  ver arquivo
                </a>{" "}
                · {formatBytes(editing.sizeBytes)}
              </p>
              <input
                name="file"
                type="file"
                className="block w-full text-sm text-ink-700 file:mr-3 file:rounded-lg file:border-0 file:bg-ink-100 file:px-3 file:py-2 file:text-sm file:font-medium file:text-ink-700 hover:file:bg-ink-200"
              />
            </div>
            {editError && <p className="text-sm text-red-600">{editError}</p>}
            <Button type="submit" className="w-full" loading={editMutation.isPending}>
              Salvar alterações
            </Button>
          </form>
        )}
      </Modal>
    </>
  );
}

function sendableFileSrc(fileUrl: string) {
  const base = import.meta.env.VITE_API_URL ?? "http://localhost:3333";
  return fileUrl.startsWith("http") ? fileUrl : `${base}${fileUrl}`;
}
