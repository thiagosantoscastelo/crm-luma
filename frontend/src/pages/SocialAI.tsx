import { FormEvent, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BarChart3, CalendarDays, CheckCheck, ExternalLink, Inbox, Plus, Search, Settings, Sparkles, Wand2 } from "lucide-react";
import { api, getApiErrorMessage } from "../api/client";
import { toastError, toastSuccess } from "../components/Toast";
import { Badge, Button, Card, EmptyState, Input, Label, LoadingState, Modal, PageHeader, Select } from "../components/ui";
import { PostReview } from "../components/social/PostReview";
import { SocialSettings } from "../components/social/SocialSettings";
import { FORMATS, Format, Network, NETWORKS, PostThumb, SEGMENTS, Segment, SocialPost, StatusBadge, fmtDateTime, fmtDay } from "../components/social/shared";

interface Overview {
  enabled: boolean;
  lastDailyRunAt: string | null;
  lastDailyRunStatus: string | null;
  today: SocialPost[];
  pending: SocialPost[];
  approved: SocialPost[];
  failed: SocialPost[];
  accounts: Array<{ id: string; network: Network; label: string; active: boolean; lastCheckOk: boolean | null; lastCheckMessage: string | null }>;
  seasonal: Array<{ date: string; name: string; segment: Segment; note: string }>;
}

interface ResearchRun {
  id: string;
  status: string;
  summary: string | null;
  error: string | null;
  createdAt: string;
  items: Array<{ type: string; title: string; insight: string; segment: Segment; sourceName: string; sourceUrl?: string }>;
}

type Tab = "hoje" | "aprovacoes" | "calendario" | "pesquisa" | "publicadas" | "config";

const TABS: Array<{ id: Tab; label: string; icon: typeof Inbox }> = [
  { id: "hoje", label: "Hoje", icon: Sparkles },
  { id: "aprovacoes", label: "Aprovações", icon: CheckCheck },
  { id: "calendario", label: "Calendário", icon: CalendarDays },
  { id: "pesquisa", label: "Pesquisa", icon: Search },
  { id: "publicadas", label: "Publicadas", icon: BarChart3 },
  { id: "config", label: "Configurações", icon: Settings },
];

const isoDay = (d: Date) => d.toISOString().slice(0, 10);

export function SocialAI() {
  const [params, setParams] = useSearchParams();
  const [tab, setTab] = useState<Tab>((params.get("tab") as Tab) || "hoje");
  const openId = params.get("post");
  const qc = useQueryClient();

  const open = (id: string | null) => {
    const next = new URLSearchParams(params);
    id ? next.set("post", id) : next.delete("post");
    setParams(next, { replace: true });
  };

  const { data: overview, isLoading } = useQuery({
    queryKey: ["social-ai", "overview"],
    queryFn: async () => (await api.get<Overview>("/social-ai/overview")).data,
    refetchInterval: 15000,
  });

  const run = useMutation({
    mutationFn: async (step: "all" | "research" | "plan") => (await api.post("/social-ai/run", { step })).data,
    onSuccess: () => {
      toastSuccess("Rotina iniciada. Os resultados aparecem aqui em alguns minutos.");
      setTimeout(() => qc.invalidateQueries({ queryKey: ["social-ai"] }), 8000);
    },
    onError: (err) => toastError(getApiErrorMessage(err)),
  });

  if (isLoading || !overview) return <LoadingState />;

  return (
    <div>
      <PageHeader
        title="LUMA SOCIAL AI"
        subtitle="Agente de marketing: pesquisa, planeja e cria diariamente — e só publica com a sua aprovação expressa."
        action={
          <div className="flex flex-wrap items-center gap-2">
            {overview.enabled ? <Badge color="#1B7A4C">Agente ativo</Badge> : <Badge color="#667085">Agente pausado</Badge>}
            <Button variant="secondary" loading={run.isPending} onClick={() => run.mutate("all")}>
              <Wand2 size={16} /> Rodar rotina agora
            </Button>
          </div>
        }
      />

      <div className="border-b border-ink-100 bg-white px-4 lg:px-8">
        <nav className="-mb-px flex gap-1 overflow-x-auto">
          {TABS.map((t) => (
            <button
              key={t.id}
              onClick={() => setTab(t.id)}
              className={`flex items-center gap-2 whitespace-nowrap border-b-2 px-3 py-3 text-sm font-medium ${
                tab === t.id ? "border-ink-800 text-ink-950" : "border-transparent text-ink-500 hover:text-ink-800"
              }`}
            >
              <t.icon size={16} />
              {t.label}
              {t.id === "aprovacoes" && overview.pending.length > 0 && (
                <span className="rounded-full bg-gold-500 px-1.5 text-[11px] font-semibold text-ink-950">{overview.pending.length}</span>
              )}
            </button>
          ))}
        </nav>
      </div>

      <div className="space-y-6 p-4 lg:p-8">
        {tab === "hoje" && <TodayTab overview={overview} onOpen={open} onGoApprovals={() => setTab("aprovacoes")} />}
        {tab === "aprovacoes" && <PostGrid posts={overview.pending} onOpen={open} empty="Nada aguardando aprovação." />}
        {tab === "calendario" && <CalendarTab onOpen={open} onPlan={() => run.mutate("plan")} planning={run.isPending} />}
        {tab === "pesquisa" && <ResearchTab onRun={() => run.mutate("research")} running={run.isPending} />}
        {tab === "publicadas" && <PublishedTab onOpen={open} />}
        {tab === "config" && <SocialSettings />}
      </div>

      {openId && <PostReview postId={openId} onClose={() => open(null)} />}
    </div>
  );
}

function TodayTab({ overview, onOpen, onGoApprovals }: { overview: Overview; onOpen: (id: string) => void; onGoApprovals: () => void }) {
  const noAccounts = overview.accounts.filter((a) => a.active).length === 0;
  return (
    <>
      {(noAccounts || !overview.enabled) && (
        <Card className="border-gold-300 bg-gold-200/30 p-4 text-sm text-ink-800">
          {noAccounts && <p>• Conecte o Instagram/Facebook oficial em Configurações para poder publicar.</p>}
          {!overview.enabled && <p>• O agente está pausado. Ative-o em Configurações para a rotina diária rodar sozinha.</p>}
        </Card>
      )}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
        <Card className="p-5">
          <h2 className="mb-4 text-base font-semibold text-ink-950">Publicação do dia</h2>
          {overview.today.length === 0 ? (
            <EmptyState title="Nenhuma publicação planejada para hoje" subtitle="Rode a rotina ou crie uma pauta no Calendário." icon={<CalendarDays size={20} />} />
          ) : (
            overview.today.map((p) => (
              <button key={p.id} onClick={() => onOpen(p.id)} className="flex w-full gap-4 rounded-lg p-2 text-left hover:bg-ink-50">
                <PostThumb post={p} className="w-28 flex-shrink-0 self-start sm:w-36" />
                <div className="min-w-0 space-y-1.5">
                  <StatusBadge status={p.status} />
                  <p className="font-medium text-ink-950">{p.topic}</p>
                  <p className="text-sm text-ink-500">
                    {SEGMENTS[p.segment]} · {FORMATS[p.format]} · {p.networks.map((n) => NETWORKS[n]).join(" + ")} · {fmtDateTime(p.scheduledAt)}
                  </p>
                  {p.caption && <p className="line-clamp-3 text-sm text-ink-700">{p.caption}</p>}
                </div>
              </button>
            ))
          )}
        </Card>

        <div className="space-y-4">
          <Card className="p-4">
            <button onClick={onGoApprovals} className="flex w-full items-center justify-between text-left">
              <span className="text-sm text-ink-600">Aguardando aprovação</span>
              <span className="text-2xl font-semibold text-ink-950">{overview.pending.length}</span>
            </button>
            <div className="mt-2 flex items-center justify-between">
              <span className="text-sm text-ink-600">Aprovadas e agendadas</span>
              <span className="text-lg font-semibold text-ink-950">{overview.approved.length}</span>
            </div>
          </Card>
          <Card className="p-4">
            <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-ink-500">Última rotina</p>
            <p className="text-sm text-ink-500">{fmtDateTime(overview.lastDailyRunAt)}</p>
            {overview.lastDailyRunStatus && <p className="mt-2 whitespace-pre-line text-sm text-ink-700">{overview.lastDailyRunStatus}</p>}
          </Card>
          <Card className="p-4">
            <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-ink-500">Contas</p>
            {overview.accounts.length === 0 && <p className="text-sm text-ink-400">Nenhuma conta conectada.</p>}
            {overview.accounts.map((a) => (
              <p key={a.id} className="text-sm text-ink-700">
                <span className={a.lastCheckOk ? "text-[#1B7A4C]" : "text-red-600"}>●</span> {NETWORKS[a.network]} {a.label}
              </p>
            ))}
          </Card>
          <Card className="p-4">
            <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-ink-500">Datas próximas</p>
            {overview.seasonal.slice(0, 6).map((d) => (
              <p key={d.date + d.name} className="text-sm text-ink-700">
                <span className="text-ink-400">{d.date.split("-").reverse().slice(0, 2).join("/")}</span> {d.name}
              </p>
            ))}
          </Card>
        </div>
      </div>

      {overview.approved.length > 0 && (
        <section>
          <h2 className="mb-3 text-base font-semibold text-ink-950">Aprovadas e agendadas</h2>
          <PostGrid posts={overview.approved} onOpen={onOpen} empty="" />
        </section>
      )}
      {overview.failed.length > 0 && (
        <section>
          <h2 className="mb-3 text-base font-semibold text-red-800">Precisam de atenção</h2>
          <PostGrid posts={overview.failed} onOpen={onOpen} empty="" />
        </section>
      )}
    </>
  );
}

function PostGrid({ posts, onOpen, empty }: { posts: SocialPost[]; onOpen: (id: string) => void; empty: string }) {
  if (posts.length === 0) return empty ? <EmptyState title={empty} icon={<CheckCheck size={20} />} /> : null;
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
      {posts.map((p) => (
        <button key={p.id} onClick={() => onOpen(p.id)} className="rounded-xl border border-ink-100 bg-white p-3 text-left shadow-card transition hover:border-ink-300">
          <PostThumb post={p} className="mb-3 w-full" />
          <div className="mb-1 flex flex-wrap gap-1.5">
            <StatusBadge status={p.status} />
            {p.blockingNotes > 0 && <Badge color="#B42318">{p.blockingNotes} pendência(s)</Badge>}
          </div>
          <p className="line-clamp-2 text-sm font-medium text-ink-950">{p.topic}</p>
          <p className="mt-1 text-xs text-ink-500">
            {fmtDateTime(p.scheduledAt)} · {FORMATS[p.format]}
          </p>
        </button>
      ))}
    </div>
  );
}

function CalendarTab({ onOpen, onPlan, planning }: { onOpen: (id: string) => void; onPlan: () => void; planning: boolean }) {
  const [offset, setOffset] = useState(0);
  const [creating, setCreating] = useState<string | null>(null);
  const start = useMemo(() => {
    const d = new Date();
    d.setUTCHours(0, 0, 0, 0);
    d.setUTCDate(d.getUTCDate() + offset * 7);
    return d;
  }, [offset]);
  const days = Array.from({ length: 14 }, (_, i) => isoDay(new Date(start.getTime() + i * 86400000)));

  const { data: posts } = useQuery({
    queryKey: ["social-ai", "calendar", days[0]],
    queryFn: async () => (await api.get<SocialPost[]>("/social-ai/posts", { params: { from: days[0], to: days[days.length - 1] } })).data,
    refetchInterval: 15000,
  });

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex gap-2">
          <Button variant="secondary" onClick={() => setOffset(offset - 1)}>
            ← Semana anterior
          </Button>
          <Button variant="secondary" onClick={() => setOffset(0)}>
            Hoje
          </Button>
          <Button variant="secondary" onClick={() => setOffset(offset + 1)}>
            Próxima semana →
          </Button>
        </div>
        <Button loading={planning} onClick={onPlan}>
          <Wand2 size={16} /> Replanejar próximos dias
        </Button>
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 md:grid-cols-4 2xl:grid-cols-7">
        {days.map((day) => {
          const items = (posts ?? []).filter((p) => p.plannedDate.slice(0, 10) === day);
          return (
            <Card key={day} className={`flex min-h-40 flex-col p-3 ${day === isoDay(new Date()) ? "ring-2 ring-gold-400" : ""}`}>
              <p className="mb-2 text-xs font-semibold uppercase text-ink-500">{fmtDay(`${day}T00:00:00Z`)}</p>
              <div className="flex-1 space-y-2">
                {items.map((p) => (
                  <button key={p.id} onClick={() => onOpen(p.id)} className="block w-full rounded-lg border border-ink-100 p-2 text-left hover:bg-ink-50">
                    <StatusBadge status={p.status} />
                    <p className="mt-1 line-clamp-3 text-xs font-medium text-ink-900">{p.topic}</p>
                    <p className="mt-0.5 text-[11px] text-ink-500">
                      {SEGMENTS[p.segment]} · {p.pillar} · {FORMATS[p.format]}
                    </p>
                  </button>
                ))}
              </div>
              <button onClick={() => setCreating(day)} className="mt-2 flex items-center justify-center gap-1 rounded-md py-1 text-xs text-ink-400 hover:bg-ink-50 hover:text-ink-700">
                <Plus size={12} /> pauta
              </button>
            </Card>
          );
        })}
      </div>
      {creating && <NewPostModal date={creating} onClose={() => setCreating(null)} />}
    </>
  );
}

function NewPostModal({ date, onClose }: { date: string; onClose: () => void }) {
  const qc = useQueryClient();
  const { data: meta } = useQuery({ queryKey: ["social-ai", "meta"], queryFn: async () => (await api.get<{ pillars: Record<string, string> }>("/social-ai/meta")).data });
  const [form, setForm] = useState({ time: "12:00", segment: "PET" as Segment, pillar: "educativo", format: "FEED_4_5" as Format, networks: ["INSTAGRAM"] as Network[], topic: "", angle: "" });
  const create = useMutation({
    mutationFn: async () => (await api.post("/social-ai/posts", { ...form, date, angle: form.angle || undefined, generateNow: true })).data,
    onSuccess: () => {
      toastSuccess("Pauta criada — o agente já está produzindo a peça");
      qc.invalidateQueries({ queryKey: ["social-ai"] });
      onClose();
    },
    onError: (err) => toastError(getApiErrorMessage(err)),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    create.mutate();
  };
  return (
    <Modal open onClose={onClose} title={`Nova pauta — ${date.split("-").reverse().join("/")}`} wide>
      <form onSubmit={submit} className="space-y-3">
        <div>
          <Label>Assunto</Label>
          <Input required minLength={5} value={form.topic} onChange={(e) => setForm({ ...form, topic: e.target.value })} placeholder="Ex.: Como funciona a carência na assistência pet" />
        </div>
        <div>
          <Label>Abordagem (opcional)</Label>
          <Input value={form.angle} onChange={(e) => setForm({ ...form, angle: e.target.value })} />
        </div>
        <div className="grid gap-3 sm:grid-cols-4">
          <div>
            <Label>Segmento</Label>
            <Select value={form.segment} onChange={(e) => setForm({ ...form, segment: e.target.value as Segment })}>
              {Object.entries(SEGMENTS).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </Select>
          </div>
          <div>
            <Label>Pilar</Label>
            <Select value={form.pillar} onChange={(e) => setForm({ ...form, pillar: e.target.value })}>
              {Object.entries(meta?.pillars ?? {}).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </Select>
          </div>
          <div>
            <Label>Formato</Label>
            <Select value={form.format} onChange={(e) => setForm({ ...form, format: e.target.value as Format })}>
              {Object.entries(FORMATS).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </Select>
          </div>
          <div>
            <Label>Horário</Label>
            <Input type="time" value={form.time} onChange={(e) => setForm({ ...form, time: e.target.value })} />
          </div>
        </div>
        <div className="flex gap-4 text-sm">
          {(Object.keys(NETWORKS) as Network[]).map((n) => (
            <label key={n} className="flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={form.networks.includes(n)}
                onChange={() => setForm({ ...form, networks: form.networks.includes(n) ? form.networks.filter((x) => x !== n) : [...form.networks, n] })}
              />
              {NETWORKS[n]}
            </label>
          ))}
        </div>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancelar
          </Button>
          <Button type="submit" loading={create.isPending} disabled={form.networks.length === 0}>
            Criar e produzir
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function ResearchTab({ onRun, running }: { onRun: () => void; running: boolean }) {
  const { data: runs } = useQuery({ queryKey: ["social-ai", "research"], queryFn: async () => (await api.get<ResearchRun[]>("/social-ai/research")).data, refetchInterval: 20000 });
  const latest = runs?.[0];
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-ink-500">
          Apenas achados com fonte verificável (link da pesquisa web), datas do calendário ou dúvidas reais dos clientes no CRM. Itens sem fonte são descartados.
        </p>
        <Button loading={running} onClick={onRun}>
          <Search size={16} /> Pesquisar agora
        </Button>
      </div>
      {!latest ? (
        <EmptyState title="Nenhuma pesquisa ainda" icon={<Search size={20} />} />
      ) : (
        <Card className="p-5">
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <Badge color={latest.status === "OK" ? "#1B7A4C" : latest.status === "PARTIAL" ? "#C9A24B" : "#B42318"}>{latest.status}</Badge>
            <span className="text-sm text-ink-500">{fmtDateTime(latest.createdAt)}</span>
          </div>
          {latest.summary && <p className="mb-3 text-sm text-ink-800">{latest.summary}</p>}
          {latest.error && <p className="mb-3 whitespace-pre-line rounded-lg bg-gold-200/40 px-3 py-2 text-sm text-gold-700">{latest.error}</p>}
          <div className="grid gap-3 md:grid-cols-2">
            {latest.items.map((item, i) => (
              <div key={i} className="rounded-lg border border-ink-100 p-3">
                <div className="mb-1 flex flex-wrap gap-1.5">
                  <Badge>{item.type}</Badge>
                  <Badge>{SEGMENTS[item.segment] ?? item.segment}</Badge>
                </div>
                <p className="text-sm font-medium text-ink-900">{item.title}</p>
                <p className="mt-1 text-sm text-ink-600">{item.insight}</p>
                <p className="mt-1 text-xs text-ink-400">
                  {item.sourceUrl ? (
                    <a href={item.sourceUrl} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 underline">
                      {item.sourceName} <ExternalLink size={11} />
                    </a>
                  ) : (
                    item.sourceName
                  )}
                </p>
              </div>
            ))}
          </div>
        </Card>
      )}
    </>
  );
}

function PublishedTab({ onOpen }: { onOpen: (id: string) => void }) {
  const { data: posts } = useQuery({
    queryKey: ["social-ai", "published"],
    queryFn: async () => (await api.get<SocialPost[]>("/social-ai/posts", { params: { status: "PUBLISHED,PARTIALLY_PUBLISHED,REJECTED,FAILED" } })).data,
  });
  if (!posts) return <LoadingState />;
  const list = [...posts].sort((a, b) => b.plannedDate.localeCompare(a.plannedDate));
  if (list.length === 0) return <EmptyState title="Nada publicado ainda" icon={<BarChart3 size={20} />} />;
  return (
    <Card className="overflow-x-auto">
      <table className="w-full min-w-[720px] text-sm">
        <thead className="border-b border-ink-100 text-left text-xs uppercase tracking-wide text-ink-500">
          <tr>
            <th className="px-4 py-3">Data</th>
            <th className="px-4 py-3">Publicação</th>
            <th className="px-4 py-3">Status</th>
            <th className="px-4 py-3">Alcance</th>
            <th className="px-4 py-3">Curtidas</th>
            <th className="px-4 py-3">Coment.</th>
            <th className="px-4 py-3">Salv.</th>
            <th className="px-4 py-3">Compart.</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-ink-50">
          {list.map((p) => {
            const ig = p.publications.find((x) => x.network === "INSTAGRAM" && x.insights)?.insights ?? p.publications.find((x) => x.insights)?.insights ?? {};
            return (
              <tr key={p.id} onClick={() => onOpen(p.id)} className="cursor-pointer hover:bg-ink-50">
                <td className="whitespace-nowrap px-4 py-3 text-ink-500">{fmtDay(p.plannedDate)}</td>
                <td className="px-4 py-3">
                  <p className="line-clamp-1 font-medium text-ink-900">{p.topic}</p>
                  <p className="text-xs text-ink-500">
                    {SEGMENTS[p.segment]} · {p.pillar} · {FORMATS[p.format]}
                  </p>
                </td>
                <td className="px-4 py-3">
                  <StatusBadge status={p.status} />
                </td>
                {["reach", "likes", "comments", "saved", "shares"].map((k) => (
                  <td key={k} className="px-4 py-3 text-ink-700">
                    {ig[k] ?? "—"}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </Card>
  );
}
