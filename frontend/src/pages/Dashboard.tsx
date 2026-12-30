import { useState, ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  MessageCircle,
  Clock,
  UserPlus,
  TrendingUp,
  AlertTriangle,
  Wallet,
  Package,
  CalendarClock,
  CheckCircle2,
  Users,
  Repeat,
  Send,
  ShoppingBag,
  Download,
} from "lucide-react";
import { api, getApiErrorMessage } from "../api/client";
import { DashboardMetrics } from "../types";
import { PageHeader, Card, LoadingState, Modal, Button } from "../components/ui";

type MetricDetail = { title: string; columns: string[]; rows: (string | number | null)[][] };

/** Area clicavel que abre o detalhe de um marcador. */
function Clickable({ onClick, children, className = "" }: { onClick: () => void; children: ReactNode; className?: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      title="Clique para ver a lista"
      className={`block w-full rounded-xl text-left transition-shadow hover:shadow-md focus:outline-none focus-visible:ring-2 focus-visible:ring-ink-400 ${className}`}
    >
      {children}
    </button>
  );
}

function MetricDetailModal({ metric, label, onClose }: { metric: string | null; label: string; onClose: () => void }) {
  const [downloading, setDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const { data, isLoading, error } = useQuery({
    queryKey: ["dashboard-metric-detail", metric],
    queryFn: async () => (await api.get<MetricDetail>(`/dashboard/metrics/${encodeURIComponent(metric!)}/details`)).data,
    enabled: Boolean(metric),
  });

  async function downloadXlsx() {
    if (!metric) return;
    setDownloading(true);
    setDownloadError(null);
    try {
      const res = await api.get(`/dashboard/metrics/${encodeURIComponent(metric)}/details`, {
        params: { format: "xlsx" },
        responseType: "blob",
      });
      const url = URL.createObjectURL(
        new Blob([res.data], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" })
      );
      const a = document.createElement("a");
      a.href = url;
      a.download = `${(data?.title ?? label).normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^A-Za-z0-9]+/g, "-")}.xlsx`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setDownloadError(getApiErrorMessage(err));
    } finally {
      setDownloading(false);
    }
  }

  return (
    <Modal open={Boolean(metric)} onClose={onClose} title={data?.title ?? label} wide>
      {isLoading && <LoadingState />}
      {error && <p className="text-sm text-red-700">{getApiErrorMessage(error)}</p>}
      {data && (
        <>
          <div className="mb-3 flex items-center justify-between gap-3">
            <p className="text-sm text-ink-500">
              {data.rows.length} {data.rows.length === 1 ? "registro" : "registros"}
            </p>
            <Button variant="secondary" onClick={downloadXlsx} loading={downloading} disabled={data.rows.length === 0}>
              <Download size={14} />
              Exportar para Excel
            </Button>
          </div>
          {downloadError && <p className="mb-3 text-sm text-red-700">{downloadError}</p>}
          {data.rows.length === 0 ? (
            <p className="py-6 text-center text-sm text-ink-400">Nenhum registro neste marcador.</p>
          ) : (
            <div className="max-h-[60vh] overflow-auto rounded-lg border border-ink-100">
              <table className="min-w-full text-left text-sm">
                <thead className="sticky top-0 bg-ink-50 text-xs uppercase tracking-wide text-ink-500">
                  <tr>
                    {data.columns.map((col) => (
                      <th key={col} className="whitespace-nowrap px-3 py-2 font-medium">
                        {col}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-ink-100">
                  {data.rows.map((row, i) => (
                    <tr key={i} className="hover:bg-ink-50/60">
                      {row.map((cell, j) => (
                        <td key={j} className="whitespace-nowrap px-3 py-2 text-ink-800">
                          {cell ?? ""}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </Modal>
  );
}

function StatTile({
  icon: Icon,
  label,
  value,
  tone,
  onClick,
}: {
  icon: any;
  label: string;
  value: string | number;
  tone: string;
  onClick?: () => void;
}) {
  const tile = (
    <Card className="p-5">
      <div className="flex items-center gap-3">
        <div className={`flex h-10 w-10 items-center justify-center rounded-lg ${tone}`}>
          <Icon size={18} />
        </div>
        <div>
          <p className="text-xs font-medium uppercase tracking-wide text-ink-500">{label}</p>
          <p className="text-2xl font-semibold text-ink-950">{value}</p>
        </div>
      </div>
    </Card>
  );
  return onClick ? <Clickable onClick={onClick}>{tile}</Clickable> : tile;
}

function formatCurrency(value: number): string {
  return value.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

export function Dashboard() {
  const [detail, setDetail] = useState<{ metric: string; label: string } | null>(null);
  const open = (metric: string, label: string) => () => setDetail({ metric, label });
  const { data, isLoading } = useQuery({
    queryKey: ["dashboard-metrics"],
    queryFn: async () => (await api.get<DashboardMetrics>("/dashboard/metrics")).data,
  });

  if (isLoading || !data) return <LoadingState />;

  const maxStageCount = Math.max(1, ...data.clientsByStage.map((s) => s.count));
  const maxServiceCount = Math.max(1, ...data.topServices.map((s) => s.count));
  const leadsByInterestPlan = data.leadsByInterestPlan ?? [];
  const maxInterestCount = Math.max(1, ...leadsByInterestPlan.map((p) => p.count));
  const totalInterested = leadsByInterestPlan.reduce((sum, p) => sum + p.count, 0);

  return (
    <div>
      <PageHeader title="Dashboard" subtitle="Visão geral da operação · clique em um marcador para ver a lista" />
      <MetricDetailModal metric={detail?.metric ?? null} label={detail?.label ?? ""} onClose={() => setDetail(null)} />
      <div className="p-4 lg:p-8">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <StatTile icon={MessageCircle} label="Conversas abertas" onClick={open("openConversations", "Conversas abertas")} value={data.openConversations} tone="bg-ink-100 text-ink-700" />
          <StatTile icon={Clock} label="Conversas pendentes" onClick={open("pendingConversations", "Conversas pendentes")} value={data.pendingConversations} tone="bg-gold-200 text-gold-700" />
          <StatTile icon={UserPlus} label="Novos clientes no mês" onClick={open("newClientsThisMonth", "Novos clientes no mês")} value={data.newClientsThisMonth} tone="bg-ink-100 text-ink-700" />
          <StatTile
            icon={TrendingUp}
            label="Taxa de resposta" onClick={open("responseRate", "Taxa de resposta")}
            value={`${Math.round(data.responseRate * 100)}%`}
            tone="bg-ink-100 text-ink-700"
          />
        </div>

        <h2 className="mb-3 mt-8 text-sm font-semibold uppercase tracking-wide text-ink-500">Cobrança</h2>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <StatTile
            icon={Wallet}
            label="Receita mensal recorrente" onClick={open("monthlyRecurringRevenue", "Receita mensal recorrente")}
            value={formatCurrency(data.monthlyRecurringRevenue)}
            tone="bg-ink-100 text-ink-700"
          />
          <StatTile icon={Package} label="Assinaturas ativas" onClick={open("activeSubscriptions", "Assinaturas ativas")} value={data.activeSubscriptions} tone="bg-ink-100 text-ink-700" />
          <StatTile
            icon={CalendarClock}
            label="Vencendo em 7 dias" onClick={open("upcomingDuesNext7Days", "Vencendo em 7 dias")}
            value={data.upcomingDuesNext7Days}
            tone="bg-gold-200 text-gold-700"
          />
          <StatTile
            icon={AlertTriangle}
            label="Inadimplentes / vencidos" onClick={open("overdueSubscriptions", "Inadimplentes / vencidos")}
            value={data.overdueSubscriptions}
            tone="bg-red-100 text-red-700"
          />
        </div>

        <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-3">
          <Card className="p-6 lg:col-span-2">
            <h2 className="text-sm font-semibold text-ink-950">Clientes por etapa do funil</h2>
            <div className="mt-5 space-y-4">
              {data.clientsByStage.length === 0 && <p className="text-sm text-ink-400">Nenhuma etapa configurada ainda.</p>}
              {data.clientsByStage.map((stage) => (
                <Clickable key={stage.id} onClick={open(`stage:${stage.id}`, stage.name)} className="-mx-2 px-2 py-1 hover:bg-ink-50 hover:shadow-none">
                  <div className="mb-1 flex items-center justify-between text-sm">
                    <span className="font-medium text-ink-800">{stage.name}</span>
                    <span className="text-ink-500">{stage.count}</span>
                  </div>
                  <div className="h-2 w-full overflow-hidden rounded-full bg-ink-100">
                    <div
                      className="h-full rounded-full"
                      style={{ width: `${(stage.count / maxStageCount) * 100}%`, backgroundColor: stage.color }}
                    />
                  </div>
                </Clickable>
              ))}
            </div>
          </Card>

          <div className="space-y-6">
            <Clickable onClick={open("totalClients", "Clientes cadastrados")}>
              <Card className="p-6">
                <div className="flex items-center gap-2">
                  <Users size={16} className="text-ink-500" />
                  <h2 className="text-sm font-semibold text-ink-950">Clientes cadastrados</h2>
                </div>
                <p className="mt-4 text-3xl font-semibold text-ink-950">{data.totalClients}</p>
                <p className="mt-1 text-sm text-ink-500">Total de clientes na base.</p>
              </Card>
            </Clickable>

            <Card className="p-6">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <CheckCircle2 size={16} className="text-ink-700" />
                  <h2 className="text-sm font-semibold text-ink-950">Lembretes de cobrança (mês)</h2>
                </div>
              </div>
              <div className="mt-4 flex items-center gap-6">
                <Clickable onClick={open("billingRemindersSent", "Lembretes enviados")} className="w-auto px-2 py-1 hover:bg-ink-50 hover:shadow-none">
                  <p className="text-2xl font-semibold text-ink-950">{data.billingRemindersSentThisMonth}</p>
                  <p className="text-xs text-ink-500">enviados</p>
                </Clickable>
                <Clickable onClick={open("billingRemindersFailed", "Lembretes que falharam")} className="w-auto px-2 py-1 hover:bg-ink-50 hover:shadow-none">
                  <p className="text-2xl font-semibold text-red-600">{data.billingRemindersFailedThisMonth}</p>
                  <p className="text-xs text-ink-500">falharam</p>
                </Clickable>
              </div>
            </Card>
          </div>
        </div>

        <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-3">
          <Card className="p-6 lg:col-span-2">
            <h2 className="text-sm font-semibold text-ink-950">Top serviços por assinaturas ativas</h2>
            <div className="mt-5 space-y-4">
              {data.topServices.length === 0 && <p className="text-sm text-ink-400">Nenhum serviço com vínculos ainda.</p>}
              {data.topServices.map((service) => (
                <Clickable key={service.id} onClick={open(`service:${service.id}`, service.name)} className="-mx-2 px-2 py-1 hover:bg-ink-50 hover:shadow-none">
                  <div className="mb-1 flex items-center justify-between text-sm">
                    <span className="font-medium text-ink-800">{service.name}</span>
                    <span className="text-ink-500">{service.count}</span>
                  </div>
                  <div className="h-2 w-full overflow-hidden rounded-full bg-ink-100">
                    <div className="h-full rounded-full bg-gold-500" style={{ width: `${(service.count / maxServiceCount) * 100}%` }} />
                  </div>
                </Clickable>
              ))}
            </div>
          </Card>

          <div className="space-y-6">
            <Card className="p-6">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <ShoppingBag size={16} className="text-ink-500" />
                  <h2 className="text-sm font-semibold text-ink-950">Planos que os leads querem</h2>
                </div>
                <span className="text-xs text-ink-500">{totalInterested} em negociação</span>
              </div>
              <p className="mt-1 text-xs text-ink-500">Leads que já disseram o plano e ainda não aderiram.</p>
              <div className="mt-4 space-y-3">
                {leadsByInterestPlan.length === 0 && <p className="text-sm text-ink-400">Nenhum lead escolheu plano ainda.</p>}
                {leadsByInterestPlan.map((plan) => (
                  <Clickable key={plan.id} onClick={open(`interest:${plan.id}`, plan.name)} className="-mx-2 px-2 py-1 hover:bg-ink-50 hover:shadow-none">
                    <div className="mb-1 flex items-center justify-between text-sm">
                      <span className="font-medium text-ink-800">{plan.name}</span>
                      <span className="text-ink-500">{plan.count}</span>
                    </div>
                    <div className="h-2 w-full overflow-hidden rounded-full bg-ink-100">
                      <div className="h-full rounded-full bg-ink-700" style={{ width: `${(plan.count / maxInterestCount) * 100}%` }} />
                    </div>
                  </Clickable>
                ))}
              </div>
            </Card>
            <StatTile icon={Repeat} label="Follow-ups em andamento" onClick={open("pendingFollowUps", "Follow-ups em andamento")} value={data.pendingFollowUps} tone="bg-ink-100 text-ink-700" />
            <StatTile icon={Send} label="Mensagens agendadas pendentes" onClick={open("pendingScheduledMessages", "Mensagens agendadas pendentes")} value={data.pendingScheduledMessages} tone="bg-ink-100 text-ink-700" />
          </div>
        </div>
      </div>
    </div>
  );
}
