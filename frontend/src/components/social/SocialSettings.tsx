import { FormEvent, useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, PlugZap, RefreshCw, Trash2, Upload, XCircle } from "lucide-react";
import { api, getApiErrorMessage } from "../../api/client";
import { toastError, toastSuccess } from "../Toast";
import { Badge, Button, Card, Input, Label, LoadingState, Select, Switch, Textarea } from "../ui";
import { FORMATS, Format, IMAGE_STYLES, NETWORKS, Network, fmtDateTime, mediaUrl } from "./shared";

interface Settings {
  enabled: boolean;
  aiSettingsId: string | null;
  imageModel: string;
  imageStyle: string;
  dailyRunHour: number;
  leadDays: number;
  planningDays: number;
  defaultNetworks: Network[];
  enabledFormats: Format[];
  brandGuidelines: string;
  forbiddenTopics: string;
  primaryColor: string;
  secondaryColor: string;
  backgroundColor: string;
  fontFamily: string;
  logoUrl: string | null;
  approverPhone: string | null;
  notifyWhatsApp: boolean;
  maxOffersPerWeek: number;
  webResearchEnabled: boolean;
  metaAppId: string | null;
  metaLoginConfigId: string | null;
  hasMetaAppSecret: boolean;
  metaRedirectUri: string;
  availableAIs: Array<{ id: string; name: string; provider: string; model: string; active: boolean }>;
}

interface Account {
  id: string;
  network: Network;
  label: string;
  active: boolean;
  tokenExpiresAt: string | null;
  scopes: string[];
  lastCheckAt: string | null;
  lastCheckOk: boolean | null;
  lastCheckMessage: string | null;
}

export function SocialSettings() {
  const qc = useQueryClient();
  const { data, isLoading } = useQuery({ queryKey: ["social-ai", "settings"], queryFn: async () => (await api.get<Settings>("/social-ai/settings")).data });
  const [form, setForm] = useState<Settings | null>(null);
  useEffect(() => {
    if (data) setForm(data);
  }, [data]);

  const save = useMutation({
    mutationFn: async (payload: Partial<Settings>) => (await api.put("/social-ai/settings", payload)).data,
    onSuccess: () => {
      toastSuccess("Configurações salvas");
      qc.invalidateQueries({ queryKey: ["social-ai"] });
    },
    onError: (err) => toastError(getApiErrorMessage(err)),
  });
  const logo = useMutation({
    mutationFn: async (file: File) => {
      const f = new FormData();
      f.append("file", file);
      return (await api.post("/social-ai/settings/logo", f, { headers: { "Content-Type": "multipart/form-data" } })).data;
    },
    onSuccess: () => {
      toastSuccess("Logo atualizado");
      qc.invalidateQueries({ queryKey: ["social-ai", "settings"] });
    },
    onError: (err) => toastError(getApiErrorMessage(err)),
  });

  if (isLoading || !form) return <LoadingState />;
  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => setForm({ ...form, [k]: v });
  const toggle = <T,>(list: T[], v: T) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const { availableAIs, logoUrl, ...payload } = form;
    save.mutate(payload);
  };

  return (
    <div className="space-y-6">
      <MetaAccounts />

      <form onSubmit={submit} className="space-y-6">
        <Card className="space-y-4 p-5">
          <div className="flex items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-ink-950">Agente</h2>
              <p className="text-sm text-ink-500">Com o agente ativo, ele pesquisa, planeja e cria todo dia. Publicar continua dependendo da sua aprovação.</p>
            </div>
            <Switch checked={form.enabled} onChange={() => set("enabled", !form.enabled)} />
          </div>
          <div className="grid gap-4 md:grid-cols-3">
            <div>
              <Label>IA usada pelo agente</Label>
              <Select value={form.aiSettingsId ?? ""} onChange={(e) => set("aiSettingsId", e.target.value || null)}>
                <option value="">IA padrão ativa</option>
                {form.availableAIs.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name} — {a.provider} {a.model}
                    {a.active ? "" : " (inativa)"}
                  </option>
                ))}
              </Select>
              <p className="mt-1 text-xs text-ink-400">Pesquisa web funciona com OpenAI ou Anthropic.</p>
            </div>
            <div>
              <Label>Modelo de imagem (OpenAI)</Label>
              <Input value={form.imageModel} onChange={(e) => set("imageModel", e.target.value)} />
              <p className="mt-1 text-xs text-ink-400">Usa a chave OpenAI auxiliar de Configurações → IA.</p>
            </div>
            <div>
              <Label>Estilo das imagens por IA</Label>
              <Select value={form.imageStyle ?? "PROFESSIONAL"} onChange={(e) => set("imageStyle", e.target.value)}>
                {Object.entries(IMAGE_STYLES).map(([k, label]) => (
                  <option key={k} value={k}>
                    {label}
                  </option>
                ))}
              </Select>
              <p className="mt-1 text-xs text-ink-400">Padrão para as novas peças. Dá para trocar em cada publicação ao recriar ou pedir ajuste.</p>
            </div>
            <div>
              <Label>Hora da rotina diária</Label>
              <Input type="number" min={0} max={23} value={form.dailyRunHour} onChange={(e) => set("dailyRunHour", Number(e.target.value))} />
            </div>
            <div>
              <Label>Criar com antecedência de (dias)</Label>
              <Input type="number" min={0} max={7} value={form.leadDays} onChange={(e) => set("leadDays", Number(e.target.value))} />
            </div>
            <div>
              <Label>Dias planejados no calendário</Label>
              <Input type="number" min={3} max={30} value={form.planningDays} onChange={(e) => set("planningDays", Number(e.target.value))} />
            </div>
            <div>
              <Label>Máximo de ofertas por semana</Label>
              <Input type="number" min={0} max={7} value={form.maxOffersPerWeek} onChange={(e) => set("maxOffersPerWeek", Number(e.target.value))} />
            </div>
          </div>
          <div className="flex flex-wrap gap-6">
            <div>
              <Label>Redes padrão</Label>
              <div className="flex gap-3 text-sm">
                {(Object.keys(NETWORKS) as Network[]).map((n) => (
                  <label key={n} className="flex items-center gap-1.5">
                    <input type="checkbox" checked={form.defaultNetworks.includes(n)} onChange={() => set("defaultNetworks", toggle(form.defaultNetworks, n))} /> {NETWORKS[n]}
                  </label>
                ))}
              </div>
            </div>
            <div>
              <Label>Formatos habilitados</Label>
              <div className="flex flex-wrap gap-3 text-sm">
                {(Object.keys(FORMATS) as Format[]).map((f) => (
                  <label key={f} className="flex items-center gap-1.5">
                    <input type="checkbox" checked={form.enabledFormats.includes(f)} onChange={() => set("enabledFormats", toggle(form.enabledFormats, f))} /> {FORMATS[f]}
                  </label>
                ))}
              </div>
            </div>
            <label className="flex items-center gap-2 self-end text-sm">
              <input type="checkbox" checked={form.webResearchEnabled} onChange={() => set("webResearchEnabled", !form.webResearchEnabled)} /> Pesquisa web de tendências
            </label>
          </div>
        </Card>

        <Card className="space-y-4 p-5">
          <h2 className="text-base font-semibold text-ink-950">Aprovação</h2>
          <div className="grid gap-4 md:grid-cols-2">
            <div>
              <Label>WhatsApp do aprovador (com DDI e DDD)</Label>
              <Input value={form.approverPhone ?? ""} placeholder="5511999999999" onChange={(e) => set("approverPhone", e.target.value || null)} />
            </div>
            <label className="flex items-center gap-2 self-end pb-2 text-sm">
              <input type="checkbox" checked={form.notifyWhatsApp} onChange={() => set("notifyWhatsApp", !form.notifyWhatsApp)} /> Avisar por WhatsApp quando houver peça para aprovar
            </label>
          </div>
          <p className="text-xs text-ink-500">O aviso leva a prévia e o link do painel. A decisão é feita somente no painel — respostas pelo WhatsApp não publicam nada.</p>
        </Card>

        <Card className="space-y-4 p-5">
          <h2 className="text-base font-semibold text-ink-950">Identidade da marca</h2>
          <div className="flex flex-wrap items-center gap-4">
            <div className="flex h-16 w-40 items-center justify-center rounded-lg border border-ink-100 bg-ink-50">
              {form.logoUrl ? <img src={mediaUrl(form.logoUrl)} alt="Logo" className="max-h-14 max-w-36" /> : <span className="text-xs text-ink-400">Sem logo</span>}
            </div>
            <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-ink-200 px-3 py-2 text-sm hover:bg-ink-50">
              <Upload size={16} /> {logo.isPending ? "Enviando..." : "Enviar logo oficial (PNG transparente)"}
              <input type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml" className="hidden" onChange={(e) => e.target.files?.[0] && logo.mutate(e.target.files[0])} />
            </label>
          </div>
          <div className="grid gap-4 md:grid-cols-4">
            {(["primaryColor", "secondaryColor", "backgroundColor"] as const).map((k) => (
              <div key={k}>
                <Label>{k === "primaryColor" ? "Cor principal" : k === "secondaryColor" ? "Cor de destaque" : "Cor de fundo"}</Label>
                <div className="flex gap-2">
                  <input type="color" value={form[k]} onChange={(e) => set(k, e.target.value)} className="h-9 w-10 rounded border border-ink-200" />
                  <Input value={form[k]} onChange={(e) => set(k, e.target.value)} />
                </div>
              </div>
            ))}
            <div>
              <Label>Fonte</Label>
              <Input value={form.fontFamily} onChange={(e) => set("fontFamily", e.target.value)} />
            </div>
          </div>
          <div>
            <Label>Diretrizes da marca (tom de voz, o que fazer e evitar, expressões, público)</Label>
            <Textarea rows={6} value={form.brandGuidelines} onChange={(e) => set("brandGuidelines", e.target.value)} />
          </div>
          <div>
            <Label>Temas proibidos</Label>
            <Textarea rows={3} value={form.forbiddenTopics} onChange={(e) => set("forbiddenTopics", e.target.value)} />
          </div>
        </Card>

        <div className="flex justify-end">
          <Button type="submit" loading={save.isPending}>
            Salvar configurações
          </Button>
        </div>
      </form>
    </div>
  );
}

type PageOption = { id: string; name: string; instagram: string | null };

function MetaAccounts() {
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const { data: accounts } = useQuery({ queryKey: ["social-ai", "accounts"], queryFn: async () => (await api.get<Account[]>("/social-ai/accounts")).data });
  const { data: settings } = useQuery({ queryKey: ["social-ai", "settings"], queryFn: async () => (await api.get<Settings>("/social-ai/settings")).data });
  const refresh = () => qc.invalidateQueries({ queryKey: ["social-ai"] });

  // App da Meta (salvo uma vez; a chave secreta fica criptografada no servidor)
  const [appId, setAppId] = useState("");
  const [appSecret, setAppSecret] = useState("");
  const [loginConfigId, setLoginConfigId] = useState("");
  useEffect(() => {
    if (settings?.metaAppId) setAppId(settings.metaAppId);
    if (settings?.metaLoginConfigId) setLoginConfigId(settings.metaLoginConfigId);
  }, [settings?.metaAppId, settings?.metaLoginConfigId]);
  const appReady = Boolean(settings?.metaAppId && settings?.hasMetaAppSecret);
  const saveApp = useMutation({
    mutationFn: async () => (await api.put("/social-ai/meta-app", { appId: appId.trim(), appSecret: appSecret.trim() || undefined, loginConfigId: loginConfigId.trim() })).data,
    onSuccess: () => {
      toastSuccess("App da Meta salvo e validado");
      setAppSecret("");
      refresh();
    },
    onError: (e) => toastError(getApiErrorMessage(e)),
  });

  // Login com Facebook
  const login = useMutation({
    mutationFn: async () => (await api.get<{ url: string }>("/social-ai/oauth/start")).data,
    onSuccess: ({ url }) => {
      window.location.href = url;
    },
    onError: (e) => toastError(getApiErrorMessage(e)),
  });

  // Retorno do Facebook (?meta=ok|erro, ?metaPick=<nonce> quando ha varias Paginas)
  const pickNonce = params.get("metaPick");
  const [pickPages, setPickPages] = useState<PageOption[] | null>(null);
  const [pickPageId, setPickPageId] = useState("");
  useEffect(() => {
    const status = params.get("meta");
    if (!status) return;
    if (status === "ok") toastSuccess("Página do Facebook e Instagram conectados");
    else if (status === "ok-sem-instagram") toastSuccess("Página conectada, mas ela não tem Instagram profissional vinculado");
    else toastError(params.get("msg") || "Não foi possível conectar com o Facebook");
    const next = new URLSearchParams(params);
    next.delete("meta");
    next.delete("msg");
    setParams(next, { replace: true });
    refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (!pickNonce) return;
    api
      .get<{ pages: PageOption[] }>(`/social-ai/oauth/pending/${pickNonce}`)
      .then((r) => setPickPages(r.data.pages))
      .catch((e) => {
        toastError(getApiErrorMessage(e));
        clearPick();
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pickNonce]);
  const clearPick = () => {
    const next = new URLSearchParams(params);
    next.delete("metaPick");
    setParams(next, { replace: true });
    setPickPages(null);
    setPickPageId("");
  };
  const finishPick = useMutation({
    mutationFn: async () => (await api.post("/social-ai/oauth/finish", { nonce: pickNonce, pageId: pickPageId })).data,
    onSuccess: (r: { instagramLinked: boolean }) => {
      toastSuccess(r.instagramLinked ? "Página e Instagram conectados" : "Página conectada (nenhum Instagram profissional vinculado a ela)");
      clearPick();
      refresh();
    },
    onError: (e) => toastError(getApiErrorMessage(e)),
  });

  // Conexao manual (avancado): token colado do Explorador
  const [token, setToken] = useState("");
  const [pages, setPages] = useState<PageOption[] | null>(null);
  const [pageId, setPageId] = useState("");
  const connect = useMutation({
    mutationFn: async () => (await api.post("/social-ai/accounts/connect", { accessToken: token, appId: settings?.metaAppId ?? appId, appSecret: appSecret || undefined, pageId: pageId || undefined })).data,
    onSuccess: (r: { instagramLinked: boolean }) => {
      toastSuccess(r.instagramLinked ? "Página e Instagram conectados" : "Página conectada (nenhum Instagram profissional vinculado a ela)");
      setToken("");
      setPages(null);
      refresh();
    },
    onError: (err: any) => {
      const details = err?.response?.data?.details;
      if (err?.response?.status === 409 && details?.pages) {
        setPages(details.pages);
        toastError("Escolha qual Página conectar");
      } else toastError(getApiErrorMessage(err));
    },
  });
  const check = useMutation({ mutationFn: async (id: string) => (await api.post(`/social-ai/accounts/${id}/check`)).data, onSuccess: refresh, onError: (e) => toastError(getApiErrorMessage(e)) });
  const toggle = useMutation({ mutationFn: async (a: Account) => (await api.patch(`/social-ai/accounts/${a.id}`, { active: !a.active })).data, onSuccess: refresh });
  const remove = useMutation({ mutationFn: async (id: string) => api.delete(`/social-ai/accounts/${id}`), onSuccess: refresh });

  return (
    <Card className="space-y-4 p-5">
      <div>
        <h2 className="text-base font-semibold text-ink-950">Contas oficiais (Instagram e Facebook)</h2>
        <p className="text-sm text-ink-500">
          O Instagram profissional da empresa é conectado pela Página do Facebook a que ele está vinculado: um único login conecta os dois. O token fica criptografado e
          nunca volta ao navegador.
        </p>
      </div>

      {accounts && accounts.length > 0 && (
        <div className="divide-y divide-ink-100 rounded-lg border border-ink-100">
          {accounts.map((a) => (
            <div key={a.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
              {a.lastCheckOk ? <CheckCircle2 size={18} className="text-[#1B7A4C]" /> : <XCircle size={18} className="text-red-600" />}
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-ink-900">
                  {NETWORKS[a.network]} · {a.label} {!a.active && <Badge color="#667085">desativada</Badge>}
                </p>
                <p className="text-xs text-ink-500">
                  {a.lastCheckMessage ?? "Não verificada"} · verificada {fmtDateTime(a.lastCheckAt)}
                  {a.tokenExpiresAt ? ` · token expira ${fmtDateTime(a.tokenExpiresAt)}` : " · token sem expiração conhecida"}
                </p>
              </div>
              <Button variant="ghost" loading={check.isPending && check.variables === a.id} onClick={() => check.mutate(a.id)}>
                <RefreshCw size={14} /> Verificar
              </Button>
              <Switch checked={a.active} onChange={() => toggle.mutate(a)} />
              <button title="Desconectar" onClick={() => confirm(`Desconectar ${a.label}?`) && remove.mutate(a.id)} className="rounded p-1.5 text-ink-400 hover:bg-red-50 hover:text-red-700">
                <Trash2 size={16} />
              </button>
            </div>
          ))}
        </div>
      )}

      {pickNonce && pickPages && (
        <div className="space-y-3 rounded-lg border border-amber-200 bg-amber-50 p-4">
          <p className="text-sm font-medium text-ink-900">Você administra mais de uma Página. Qual delas conectar?</p>
          <Select value={pickPageId} onChange={(e) => setPickPageId(e.target.value)}>
            <option value="">Selecione</option>
            {pickPages.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
                {p.instagram ? ` (@${p.instagram})` : " (sem Instagram)"}
              </option>
            ))}
          </Select>
          <div className="flex gap-2">
            <Button loading={finishPick.isPending} disabled={!pickPageId} onClick={() => finishPick.mutate()}>
              <PlugZap size={16} /> Conectar esta Página
            </Button>
            <Button variant="ghost" onClick={clearPick}>
              Cancelar
            </Button>
          </div>
        </div>
      )}

      <div className="space-y-3 rounded-lg border border-ink-100 p-4">
        <div className="flex flex-wrap items-center gap-3">
          <Button loading={login.isPending} disabled={!appReady} onClick={() => login.mutate()} className="bg-[#1877F2] hover:bg-[#166FE5]">
            <PlugZap size={16} /> {accounts && accounts.length > 0 ? "Reconectar com Facebook" : "Conectar com Facebook"}
          </Button>
          <p className="text-xs text-ink-500">
            {appReady
              ? "Abre o login da Meta: autorize a Página e o Instagram da empresa e você volta para cá já conectado."
              : "Salve antes o App ID e a Chave secreta do app da Meta (abaixo)."}
          </p>
        </div>
      </div>

      <details className="rounded-lg border border-ink-100 p-4" open={!appReady}>
        <summary className="cursor-pointer text-sm font-medium text-ink-900">
          App da Meta {appReady ? <Badge color="#1B7A4C">configurado</Badge> : <Badge color="#B54708">pendente</Badge>}
        </summary>
        <div className="mt-3 space-y-3">
          <div className="grid gap-3 md:grid-cols-3">
            <div>
              <Label>App ID</Label>
              <Input value={appId} onChange={(e) => setAppId(e.target.value)} placeholder="Ex.: 30868475926076036" />
            </div>
            <div>
              <Label>Chave secreta do app {settings?.hasMetaAppSecret && "(já salva — preencha só para trocar)"}</Label>
              <Input type="password" value={appSecret} onChange={(e) => setAppSecret(e.target.value)} autoComplete="off" />
            </div>
            <div>
              <Label>ID da configuração de login</Label>
              <Input value={loginConfigId} onChange={(e) => setLoginConfigId(e.target.value)} placeholder="Login do Facebook para Empresas" />
            </div>
          </div>
          <p className="text-xs text-ink-500">
            App ID e Chave secreta: developers.facebook.com → seu app → Configurações → Básico. ID da configuração: Login do Facebook para Empresas → Configurações. No app, em Login do Facebook → Configurações, cadastre como URI de
            redirecionamento OAuth válido: <code className="rounded bg-ink-50 px-1">{settings?.metaRedirectUri ?? "…"}</code>
          </p>
          <Button variant="ghost" loading={saveApp.isPending} disabled={!/^\d{5,20}$/.test(appId.trim()) || (!appSecret && !settings?.hasMetaAppSecret) || (loginConfigId.trim() !== "" && !/^\d{5,25}$/.test(loginConfigId.trim()))} onClick={() => saveApp.mutate()}>
            Salvar app
          </Button>
        </div>
      </details>

      <details className="rounded-lg border border-ink-100 p-4">
        <summary className="cursor-pointer text-sm font-medium text-ink-900">Conexão manual por token (avançado)</summary>
        <div className="mt-3 space-y-3">
          <div>
            <Label>Token de acesso (Explorador da Graph API)</Label>
            <Input type="password" value={token} onChange={(e) => setToken(e.target.value)} placeholder="Cole o token gerado no Explorador da Graph API" autoComplete="off" />
          </div>
          {pages && (
            <div>
              <Label>Página</Label>
              <Select value={pageId} onChange={(e) => setPageId(e.target.value)}>
                <option value="">Selecione</option>
                {pages.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                    {p.instagram ? ` (@${p.instagram})` : " (sem Instagram)"}
                  </option>
                ))}
              </Select>
            </div>
          )}
          <p className="text-xs text-ink-500">Usa o App ID e a Chave secreta salvos acima para trocar o token por um permanente. Tokens temporários são recusados.</p>
          <Button variant="ghost" loading={connect.isPending} disabled={token.length < 20 || (pages !== null && !pageId)} onClick={() => connect.mutate()}>
            <PlugZap size={16} /> Conectar com token
          </Button>
        </div>
      </details>
    </Card>
  );
}
