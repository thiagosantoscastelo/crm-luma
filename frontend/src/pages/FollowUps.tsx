import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, Trash2, Pencil, History, Pause, Play, Download, UserMinus } from "lucide-react";
import { api, getApiErrorMessage } from "../api/client";
import { toastError } from "../components/Toast";
import { FollowUp, FollowUpRun, FollowUpStep, FollowUpTimeUnit, FollowUpTriggerConfig, FunnelStage, Tag } from "../types";
import { PageHeader, Button, Modal, Input, Select, Label, Switch, Textarea, LoadingState, EmptyState, Card, Badge } from "../components/ui";

const TRIGGER_TYPE_LABELS: Record<FollowUpTriggerConfig["type"], string> = {
  NO_RESPONSE: "Sem resposta do cliente",
  STUCK_IN_STAGE: "Parado numa etapa do funil",
  AFTER_TAG: "Após receber uma etiqueta",
};

const RUN_STATUS_LABELS: Record<FollowUpRun["status"], { label: string; color: string }> = {
  RUNNING: { label: "Em andamento", color: "#226B63" },
  PAUSED: { label: "Pausado", color: "#A8822E" },
  COMPLETED: { label: "Concluído", color: "#1B7A4C" },
  STOPPED: { label: "Interrompido", color: "#A8822E" },
  FAILED: { label: "Falhou", color: "#8A2B2B" },
};

const TIME_UNIT_LABELS: Record<"minutes" | "hours" | "days", string> = {
  minutes: "minutos",
  hours: "horas",
  days: "dias",
};

function defaultTriggerConfig(type: FollowUpTriggerConfig["type"], stages: FunnelStage[], tags: Tag[]): FollowUpTriggerConfig {
  if (type === "NO_RESPONSE") return { type, amount: 24, unit: "hours" };
  if (type === "STUCK_IN_STAGE") return { type, funnelStageId: stages[0]?.id ?? "", days: 3 };
  return { type, tagId: tags[0]?.id ?? "" };
}

export function FollowUps() {
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState<FollowUp | "new" | null>(null);
  const [historyId, setHistoryId] = useState<string | null>(null);

  const { data: followUps, isLoading } = useQuery({
    queryKey: ["followups"],
    queryFn: async () => (await api.get<FollowUp[]>("/followups")).data,
  });
  const { data: stages } = useQuery({ queryKey: ["funnel-stages"], queryFn: async () => (await api.get<FunnelStage[]>("/funnel-stages")).data });
  const { data: tags } = useQuery({ queryKey: ["tags"], queryFn: async () => (await api.get<Tag[]>("/tags")).data });

  const toggleMutation = useMutation({
    mutationFn: async (id: string) => api.patch(`/followups/${id}/toggle`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["followups"] }),
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => api.delete(`/followups/${id}`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["followups"] }),
  });

  const saveMutation = useMutation({
    mutationFn: async (payload: Partial<FollowUp> & { id?: string }) => {
      const { id, ...rest } = payload;
      return id ? api.put(`/followups/${id}`, rest) : api.post("/followups", rest);
    },
    onSuccess: () => {
      setEditing(null);
      queryClient.invalidateQueries({ queryKey: ["followups"] });
    },
  });

  return (
    <div>
      <PageHeader
        title="Follow-ups"
        subtitle="Sequências automáticas de mensagens para reengajar clientes"
        action={
          <Button onClick={() => setEditing("new")}>
            <Plus size={16} />
            Novo follow-up
          </Button>
        }
      />

      <div className="p-4 lg:p-8">
        {isLoading ? (
          <LoadingState />
        ) : followUps?.length === 0 ? (
          <EmptyState title="Nenhum follow-up criado" />
        ) : (
          <div className="space-y-3">
            {followUps?.map((fu) => (
              <Card key={fu.id} className="flex items-center justify-between p-4">
                <div>
                  <p className="font-medium text-ink-950">{fu.name}</p>
                  <p className="mt-0.5 text-sm text-ink-500">
                    {TRIGGER_TYPE_LABELS[fu.triggerType]} · {fu.steps.length} passo(s) · {fu._count?.runs ?? 0} execuções
                  </p>
                  {fu.createdAt && (
                    <p className="mt-0.5 text-xs text-ink-400">
                      Só para leads que entraram a partir de {new Date(fu.createdAt).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" })}
                    </p>
                  )}
                </div>
                <div className="flex items-center gap-3">
                  <Switch checked={fu.active} onChange={() => toggleMutation.mutate(fu.id)} />
                  <button onClick={() => downloadFollowUpContacts(fu)} className="rounded-lg p-2 text-ink-500 hover:bg-ink-100" title="Baixar números deste follow-up">
                    <Download size={16} />
                  </button>
                  <button onClick={() => setHistoryId(fu.id)} className="rounded-lg p-2 text-ink-500 hover:bg-ink-100" title="Histórico de execuções">
                    <History size={16} />
                  </button>
                  <button onClick={() => setEditing(fu)} className="rounded-lg p-2 text-ink-500 hover:bg-ink-100">
                    <Pencil size={16} />
                  </button>
                  <button onClick={() => deleteMutation.mutate(fu.id)} className="rounded-lg p-2 text-red-600 hover:bg-red-50">
                    <Trash2 size={16} />
                  </button>
                </div>
              </Card>
            ))}
          </div>
        )}
      </div>

      {editing && (
        <FollowUpForm
          followUp={editing === "new" ? null : editing}
          stages={stages ?? []}
          tags={tags ?? []}
          onClose={() => setEditing(null)}
          onSave={(payload) => saveMutation.mutate(payload)}
          saving={saveMutation.isPending}
        />
      )}

      {historyId && (
        <FollowUpRunsModal
          followUpId={historyId}
          followUpName={followUps?.find((f) => f.id === historyId)?.name ?? "follow-up"}
          onClose={() => setHistoryId(null)}
        />
      )}
    </div>
  );
}

/** Baixa a planilha (CSV) com os numeros dos contatos de um follow-up. */
async function downloadFollowUpContacts(followUp: { id: string; name: string }) {
  try {
    const res = await api.get(`/followups/${followUp.id}/contacts/export`, { responseType: "blob" });
    const url = URL.createObjectURL(new Blob([res.data], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `follow-up-${followUp.name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^A-Za-z0-9]+/g, "-")}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  } catch (err) {
    toastError(getApiErrorMessage(err));
  }
}

const DELAY_UNIT_MINUTES: Record<FollowUpTimeUnit, number> = { minutes: 1, hours: 60, days: 1440 };

/** Unidade do passo: a escolhida na tela ou, em passos antigos, a maior que divide o valor certinho. */
function stepDelayUnit(step: FollowUpStep): FollowUpTimeUnit {
  if (step.delayUnit) return step.delayUnit;
  if (step.delayMinutes > 0 && step.delayMinutes % 1440 === 0) return "days";
  if (step.delayMinutes > 0 && step.delayMinutes % 60 === 0) return "hours";
  return "minutes";
}

function FollowUpRunsModal({ followUpId, followUpName, onClose }: { followUpId: string; followUpName: string; onClose: () => void }) {
  const queryClient = useQueryClient();
  const { data: runs, isLoading } = useQuery({
    queryKey: ["followup-runs", followUpId],
    queryFn: async () => (await api.get<FollowUpRun[]>(`/followups/${followUpId}/runs`)).data,
  });

  const pauseMutation = useMutation({
    mutationFn: async (runId: string) => api.patch(`/followups/runs/${runId}/pause`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["followup-runs", followUpId] }),
  });

  const resumeMutation = useMutation({
    mutationFn: async (runId: string) => api.patch(`/followups/runs/${runId}/resume`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["followup-runs", followUpId] }),
  });

  // Excluir pede um segundo clique de confirmacao no proprio botao
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);
  const removeMutation = useMutation({
    mutationFn: async (clientId: string) => api.delete(`/followups/${followUpId}/contacts/${clientId}`),
    onSuccess: () => {
      setConfirmRemove(null);
      queryClient.invalidateQueries({ queryKey: ["followup-runs", followUpId] });
      queryClient.invalidateQueries({ queryKey: ["followups"] });
    },
  });

  return (
    <Modal open onClose={onClose} title="Contatos do follow-up" wide>
      <div className="mb-3 flex items-center justify-between gap-3">
        <p className="text-xs text-ink-500">Excluir tira o contato deste follow-up: o envio para e ele não entra de novo nele.</p>
        <Button variant="secondary" onClick={() => downloadFollowUpContacts({ id: followUpId, name: followUpName })}>
          <Download size={14} /> Baixar números
        </Button>
      </div>
      {isLoading ? (
        <LoadingState />
      ) : runs?.length === 0 ? (
        <EmptyState title="Nenhuma execução registrada ainda" />
      ) : (
        <div className="space-y-2">
          {runs?.map((run) => (
            <div key={run.id} className="flex items-center justify-between rounded-lg border border-ink-100 px-3 py-2 text-sm">
              <div>
                <p className="font-medium text-ink-900">{run.client.name}</p>
                <p className="text-xs text-ink-500">
                  {run.client.phone} · passo {run.currentStep}
                  {run.nextRunAt && run.status === "RUNNING" ? ` · próximo envio ${new Date(run.nextRunAt).toLocaleString("pt-BR")}` : ""}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <Badge color={RUN_STATUS_LABELS[run.status].color}>{RUN_STATUS_LABELS[run.status].label}</Badge>
                {run.status === "RUNNING" && (
                  <button
                    onClick={() => pauseMutation.mutate(run.id)}
                    disabled={pauseMutation.isPending}
                    title="Pausar este lead"
                    className="rounded-lg p-1.5 text-ink-500 hover:bg-ink-100"
                  >
                    <Pause size={14} />
                  </button>
                )}
                {run.status === "PAUSED" && (
                  <button
                    onClick={() => resumeMutation.mutate(run.id)}
                    disabled={resumeMutation.isPending}
                    title="Retomar este lead"
                    className="rounded-lg p-1.5 text-ink-500 hover:bg-ink-100"
                  >
                    <Play size={14} />
                  </button>
                )}
                {confirmRemove === run.clientId ? (
                  <button
                    onClick={() => removeMutation.mutate(run.clientId)}
                    disabled={removeMutation.isPending}
                    className="rounded-lg bg-red-600 px-2 py-1 text-xs font-medium text-white hover:bg-red-700"
                  >
                    Confirmar exclusão
                  </button>
                ) : (
                  <button
                    onClick={() => setConfirmRemove(run.clientId)}
                    title="Excluir contato deste follow-up"
                    className="rounded-lg p-1.5 text-red-600 hover:bg-red-50"
                  >
                    <UserMinus size={14} />
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </Modal>
  );
}

function FollowUpForm({
  followUp,
  stages,
  tags,
  onClose,
  onSave,
  saving,
}: {
  followUp: FollowUp | null;
  stages: FunnelStage[];
  tags: Tag[];
  onClose: () => void;
  onSave: (payload: Partial<FollowUp> & { id?: string }) => void;
  saving: boolean;
}) {
  const [name, setName] = useState(followUp?.name ?? "");
  const [triggerType, setTriggerType] = useState<FollowUpTriggerConfig["type"]>(followUp?.triggerType ?? "NO_RESPONSE");
  const [triggerConfig, setTriggerConfig] = useState<FollowUpTriggerConfig>(
    followUp?.triggerConfig ?? defaultTriggerConfig("NO_RESPONSE", stages, tags)
  );
  const [steps, setSteps] = useState<FollowUpStep[]>(followUp?.steps ?? [{ message: "", delayMinutes: 0 }]);
  const [stopOnReply, setStopOnReply] = useState(followUp?.stopCondition?.onReply ?? true);

  function handleTriggerTypeChange(type: FollowUpTriggerConfig["type"]) {
    setTriggerType(type);
    setTriggerConfig(defaultTriggerConfig(type, stages, tags));
  }

  function updateStep(index: number, patch: Partial<FollowUpStep>) {
    setSteps((prev) => prev.map((s, i) => (i === index ? { ...s, ...patch } : s)));
  }

  function handleSubmit() {
    onSave({ id: followUp?.id, name, triggerType, triggerConfig, steps, stopCondition: { onReply: stopOnReply } });
  }

  return (
    <Modal open onClose={onClose} title={followUp ? "Editar follow-up" : "Novo follow-up"} wide>
      <div className="space-y-5">
        <div>
          <Label>Nome</Label>
          <Input value={name} onChange={(e) => setName(e.target.value)} required />
        </div>

        <div>
          <Label>Gatilho</Label>
          <Select value={triggerType} onChange={(e) => handleTriggerTypeChange(e.target.value as FollowUpTriggerConfig["type"])}>
            {Object.entries(TRIGGER_TYPE_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </Select>
        </div>

        {triggerConfig.type === "NO_RESPONSE" && (
          <div>
            <Label>Tempo sem resposta do cliente</Label>
            <div className="flex gap-2">
              <Input
                type="number"
                min={1}
                value={triggerConfig.amount}
                onChange={(e) => setTriggerConfig({ ...triggerConfig, amount: Number(e.target.value) })}
                className="!w-28"
              />
              <Select
                value={triggerConfig.unit}
                onChange={(e) => setTriggerConfig({ ...triggerConfig, unit: e.target.value as "minutes" | "hours" | "days" })}
              >
                {Object.entries(TIME_UNIT_LABELS).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </Select>
            </div>
          </div>
        )}

        {triggerConfig.type === "STUCK_IN_STAGE" && (
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label>Etapa do funil</Label>
              <Select
                value={triggerConfig.funnelStageId}
                onChange={(e) => setTriggerConfig({ ...triggerConfig, funnelStageId: e.target.value })}
              >
                {stages.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </Select>
            </div>
            <div>
              <Label>Dias parado na etapa</Label>
              <Input
                type="number"
                min={1}
                value={triggerConfig.days}
                onChange={(e) => setTriggerConfig({ ...triggerConfig, days: Number(e.target.value) })}
              />
            </div>
          </div>
        )}

        {triggerConfig.type === "AFTER_TAG" && (
          <div>
            <Label>Etiqueta</Label>
            <Select value={triggerConfig.tagId} onChange={(e) => setTriggerConfig({ type: "AFTER_TAG", tagId: e.target.value })}>
              {tags.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </Select>
          </div>
        )}

        <div>
          <div className="mb-2 flex items-center justify-between">
            <Label>Sequência de mensagens</Label>
            <button
              type="button"
              onClick={() => setSteps((prev) => [...prev, { message: "", delayMinutes: 60, delayUnit: "hours" }])}
              className="text-xs font-medium text-ink-700 hover:underline"
            >
              + adicionar passo
            </button>
          </div>
          <div className="space-y-3">
            {steps.map((step, i) => (
              <div key={i} className="rounded-lg border border-ink-100 p-3">
                <div className="mb-2 flex items-center justify-between">
                  <span className="text-xs font-semibold text-ink-500">Passo {i + 1}</span>
                  <button type="button" onClick={() => setSteps((prev) => prev.filter((_, idx) => idx !== i))} className="text-red-600">
                    <Trash2 size={14} />
                  </button>
                </div>
                <div className="space-y-2">
                  <Textarea
                    value={step.message}
                    onChange={(e) => updateStep(i, { message: e.target.value })}
                    placeholder="Mensagem"
                    rows={3}
                  />
                  <div className="flex flex-wrap items-center gap-2 text-xs text-ink-500">
                    <span>Aguardar</span>
                    <Input
                      type="number"
                      min={0}
                      step="any"
                      value={Number((step.delayMinutes / DELAY_UNIT_MINUTES[stepDelayUnit(step)]).toFixed(2))}
                      onChange={(e) => {
                        const amount = Math.max(0, Number(e.target.value) || 0);
                        updateStep(i, { delayUnit: stepDelayUnit(step), delayMinutes: Math.round(amount * DELAY_UNIT_MINUTES[stepDelayUnit(step)]) });
                      }}
                      className="!w-24"
                    />
                    <Select
                      value={stepDelayUnit(step)}
                      onChange={(e) => {
                        // Troca so a unidade mantendo o numero digitado (2 horas -> 2 dias)
                        const unit = e.target.value as FollowUpTimeUnit;
                        const amount = step.delayMinutes / DELAY_UNIT_MINUTES[stepDelayUnit(step)];
                        updateStep(i, { delayUnit: unit, delayMinutes: Math.round(amount * DELAY_UNIT_MINUTES[unit]) });
                      }}
                      className="!w-28"
                    >
                      <option value="minutes">minutos</option>
                      <option value="hours">horas</option>
                      <option value="days">dias</option>
                    </Select>
                    <span>{i === 0 ? "depois do gatilho antes de enviar" : "depois do passo anterior"}</span>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="flex items-center justify-between rounded-lg border border-ink-100 px-3 py-2.5">
          <span className="text-sm text-ink-700">Parar sequência se o cliente responder</span>
          <Switch checked={stopOnReply} onChange={() => setStopOnReply((v) => !v)} />
        </div>

        <Button onClick={handleSubmit} loading={saving} className="w-full" disabled={!name.trim() || steps.length === 0}>
          Salvar follow-up
        </Button>
      </div>
    </Modal>
  );
}
