import { FormEvent, useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FlaskConical, Paperclip, RotateCcw, Send, BookOpen, Loader2, Pencil, CheckCircle2, Package } from "lucide-react";
import { api, getApiErrorMessage } from "../api/client";
import { AISettings, WhatsAppInstance } from "../types";
import { PageHeader, Button, Card, Label, Select, Textarea, Badge, LoadingState, EmptyState, Switch } from "../components/ui";

// Ambiente de teste da IA: mesma geracao do atendimento (prompt, base de conhecimento e arquivos),
// sem enviar nada pelo WhatsApp e sem gravar mensagens no CRM.

interface TestMessage {
  role: "user" | "assistant";
  content: string;
  attachments?: string[];
  knowledgeUsed?: string[];
  elapsedMs?: number;
  /** Plano que a IA marcaria no lead com esta resposta */
  markedPlan?: { id: string; name: string } | null;
  /** Resposta corrigida e salva na base de conhecimento */
  savedToKnowledge?: boolean;
}

interface TestReply {
  text: string;
  attachments: { id: string; fileName: string }[];
  knowledgeUsed: string[];
  sendableFilesAvailable: number;
  model: string;
  elapsedMs: number;
  markedPlan: { id: string; name: string } | null;
}

export function TestarIA() {
  const { data: instances, isLoading } = useQuery<WhatsAppInstance[]>({
    queryKey: ["whatsapp-instances"],
    queryFn: async () => (await api.get("/settings/whatsapp-instances")).data,
  });

  // Instancia escolhida ("" = sem numero especifico, IA padrao). A IA testada e a mesma que atende esse numero.
  const [instanceKey, setInstanceKey] = useState<string | null>(null);
  const { data: selected, error: resolveError, isFetching: resolving } = useQuery<AISettings>({
    queryKey: ["ai-for-instance", instanceKey],
    queryFn: async () => (await api.get("/ai-settings/for-instance", { params: instanceKey ? { instanceId: instanceKey } : {} })).data,
    enabled: instanceKey !== null,
    retry: false,
  });
  const aiId = selected?.id ?? "";
  const [messages, setMessages] = useState<TestMessage[]>([]);
  const [draft, setDraft] = useState("");
  const [usePromptOverride, setUsePromptOverride] = useState(false);
  const [promptOverride, setPromptOverride] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [editingIndex, setEditingIndex] = useState<number | null>(null);
  const [editText, setEditText] = useState("");
  const [editError, setEditError] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const queryClient = useQueryClient();

  useEffect(() => {
    if (instanceKey !== null || !instances) return;
    const first = instances.find((i) => i.active && i.purpose === "ATENDIMENTO") ?? instances.find((i) => i.active);
    setInstanceKey(first?.id ?? "");
  }, [instances, instanceKey]);

  useEffect(() => {
    if (selected) {
      setPromptOverride(selected.systemPrompt);
      setUsePromptOverride(false);
    }
  }, [selected?.id, selected?.systemPrompt]); // eslint-disable-line react-hooks/exhaustive-deps

  const promptChanged = !!selected && promptOverride.trim() !== selected.systemPrompt.trim();

  // Grava o prompt testado na IA que faz o atendimento desse numero (a mesma do teste)
  const savePrompt = useMutation({
    mutationFn: async () => api.put(`/ai-settings/${aiId}`, { systemPrompt: promptOverride.trim() }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["ai-for-instance"] });
      queryClient.invalidateQueries({ queryKey: ["ai-settings"] });
      setUsePromptOverride(false);
    },
  });

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages.length]);

  const ask = useMutation({
    mutationFn: async (history: TestMessage[]) =>
      (
        await api.post<TestReply>(`/ai-settings/${aiId}/test`, {
          messages: history.map(({ role, content }) => ({ role, content })),
          // Ultimo plano marcado neste teste: simula o plano ja salvo no cadastro do lead.
          currentPlanId: [...history].reverse().find((m) => m.markedPlan)?.markedPlan?.id ?? null,
          ...(usePromptOverride && promptOverride.trim() ? { systemPromptOverride: promptOverride } : {}),
        })
      ).data,
    onSuccess: (reply) => {
      setError(null);
      setMessages((prev) => [
        ...prev,
        {
          role: "assistant",
          content: reply.text,
          attachments: reply.attachments.map((a) => a.fileName),
          knowledgeUsed: reply.knowledgeUsed,
          elapsedMs: reply.elapsedMs,
          markedPlan: reply.markedPlan,
        },
      ]);
    },
    onError: (err) => setError(getApiErrorMessage(err)),
  });

  function send(e: FormEvent) {
    e.preventDefault();
    const text = draft.trim();
    if (!text || !aiId || ask.isPending) return;
    const next = [...messages, { role: "user" as const, content: text }];
    setMessages(next);
    setDraft("");
    ask.mutate(next);
  }

  function retryLast() {
    // Gera de novo a resposta para a ultima mensagem do cliente
    const lastUser = messages.map((m) => m.role).lastIndexOf("user");
    if (lastUser < 0) return;
    const history = messages.slice(0, lastUser + 1);
    setMessages(history);
    ask.mutate(history);
  }

  function reset() {
    setMessages([]);
    setError(null);
    setEditingIndex(null);
  }

  // Salva a resposta corrigida como exemplo na base de conhecimento da IA testada
  const saveApproved = useMutation({
    mutationFn: async ({ index, text }: { index: number; text: string }) => {
      const before = messages.slice(0, index);
      const questionIndex = before.map((m) => m.role).lastIndexOf("user");
      if (questionIndex < 0) throw new Error("Não há mensagem do cliente antes desta resposta");
      await api.post(`/ai-settings/${aiId}/approved-replies`, {
        question: before[questionIndex].content,
        answer: text,
        context: before.slice(Math.max(0, questionIndex - 4), questionIndex).map(({ role, content }) => ({ role, content })),
        attachments: messages[index].attachments ?? [],
      });
    },
    onSuccess: (_data, { index, text }) => {
      setMessages((prev) => prev.map((m, i) => (i === index ? { ...m, content: text, savedToKnowledge: true } : m)));
      setEditingIndex(null);
      setEditError(null);
      queryClient.invalidateQueries({ queryKey: ["knowledge-documents"] });
    },
    onError: (err) => setEditError(getApiErrorMessage(err)),
    meta: { skipGlobalErrorToast: true },
  });

  function startEdit(index: number) {
    setEditingIndex(index);
    setEditText(messages[index].content);
    setEditError(null);
  }

  function applyEditOnlyHere() {
    if (editingIndex === null || !editText.trim()) return;
    const text = editText.trim();
    setMessages((prev) => prev.map((m, i) => (i === editingIndex ? { ...m, content: text } : m)));
    setEditingIndex(null);
  }

  if (isLoading) return <LoadingState />;

  return (
    <div>
      <PageHeader
        title="Testar IA"
        subtitle="Converse com a IA como se fosse um cliente. Nada é enviado pelo WhatsApp. Corrija uma resposta em “Editar resposta” e salve na base de conhecimento para a IA responder assim nas próximas vezes."
        action={
          <Button variant="secondary" onClick={reset} disabled={messages.length === 0}>
            <RotateCcw size={16} /> Nova conversa
          </Button>
        }
      />

      {!instances ? (
        <EmptyState title="Não foi possível carregar os números" subtitle="Atualize a página." icon={<FlaskConical size={28} />} />
      ) : (
        <div className="grid gap-4 lg:grid-cols-[1fr_320px]">
          <Card className="flex h-[70vh] flex-col">
            <div className="flex-1 space-y-3 overflow-y-auto p-4">
              {messages.length === 0 && (
                <p className="mt-10 text-center text-sm text-ink-400">Escreva abaixo a mensagem que um cliente mandaria no WhatsApp.</p>
              )}
              {messages.map((m, i) => (
                <div key={i} className={`flex ${m.role === "user" ? "justify-start" : "justify-end"}`}>
                  <div
                    className={`max-w-[80%] whitespace-pre-wrap rounded-2xl px-4 py-2 text-sm ${
                      m.role === "user" ? "bg-ink-100 text-ink-900" : "bg-ink-800 text-white"
                    }`}
                  >
                    <p className="mb-1 text-[10px] font-semibold uppercase tracking-wide opacity-60">{m.role === "user" ? "Cliente (teste)" : "IA"}</p>
                    {editingIndex === i ? (
                      <div className="space-y-2">
                        <textarea
                          value={editText}
                          onChange={(e) => setEditText(e.target.value)}
                          rows={Math.min(14, Math.max(4, editText.split("\n").length + 1))}
                          className="w-full rounded-lg border border-white/30 bg-white p-2 text-sm text-ink-950 focus:outline-none"
                          autoFocus
                        />
                        {editError && <p className="rounded bg-red-50 p-2 text-xs text-red-700">{editError}</p>}
                        <div className="flex flex-wrap gap-2">
                          <button
                            onClick={() => saveApproved.mutate({ index: i, text: editText.trim() })}
                            disabled={!editText.trim() || saveApproved.isPending}
                            className="inline-flex items-center gap-1 rounded-lg bg-white px-3 py-1.5 text-xs font-semibold text-ink-900 hover:bg-ink-50 disabled:opacity-60"
                          >
                            {saveApproved.isPending ? <Loader2 size={12} className="animate-spin" /> : <BookOpen size={12} />}
                            Salvar na base de conhecimento
                          </button>
                          <button onClick={applyEditOnlyHere} className="rounded-lg border border-white/40 px-3 py-1.5 text-xs hover:bg-white/10">
                            Só neste teste
                          </button>
                          <button onClick={() => setEditingIndex(null)} className="rounded-lg px-3 py-1.5 text-xs opacity-80 hover:bg-white/10">
                            Cancelar
                          </button>
                        </div>
                      </div>
                    ) : (
                      m.content
                    )}
                    {m.attachments?.map((name) => (
                      <p key={name} className="mt-2 flex items-center gap-1 text-xs opacity-80">
                        <Paperclip size={12} /> Enviaria o arquivo: {name}
                      </p>
                    ))}
                    {m.markedPlan && (
                      <p className="mt-2 flex items-center gap-1 text-xs opacity-80">
                        <Package size={12} /> Marcaria no lead o plano: {m.markedPlan.name}
                      </p>
                    )}
                    {m.role === "assistant" && (
                      <p className="mt-2 flex flex-wrap items-center gap-1 text-[11px] opacity-70">
                        <BookOpen size={11} />
                        {m.knowledgeUsed?.length ? `Base de conhecimento: ${m.knowledgeUsed.join(", ")}` : "Sem trechos da base de conhecimento"}
                        {m.elapsedMs != null && ` · ${(m.elapsedMs / 1000).toFixed(1)}s`}
                      </p>
                    )}
                    {m.role === "assistant" && editingIndex !== i && (
                      <div className="mt-2 flex flex-wrap items-center gap-3 text-[11px]">
                        <button onClick={() => startEdit(i)} className="inline-flex items-center gap-1 underline opacity-80 hover:opacity-100">
                          <Pencil size={11} /> Editar resposta
                        </button>
                        {m.savedToKnowledge && (
                          <span className="inline-flex items-center gap-1 text-emerald-300">
                            <CheckCircle2 size={11} /> Salva na base de conhecimento
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              ))}
              {ask.isPending && (
                <div className="flex justify-end">
                  <div className="flex items-center gap-2 rounded-2xl bg-ink-100 px-4 py-2 text-sm text-ink-500">
                    <Loader2 size={14} className="animate-spin" /> IA pensando...
                  </div>
                </div>
              )}
              {error && (
                <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">
                  {error}
                  <button className="ml-2 underline" onClick={retryLast}>
                    Tentar de novo
                  </button>
                </div>
              )}
              <div ref={endRef} />
            </div>
            <form onSubmit={send} className="flex gap-2 border-t border-ink-100 p-3">
              <Textarea
                rows={2}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) send(e);
                }}
                placeholder="Mensagem do cliente... (Enter envia, Shift+Enter quebra linha)"
                className="flex-1"
              />
              <Button type="submit" disabled={!draft.trim() || ask.isPending}>
                <Send size={16} /> Enviar
              </Button>
            </form>
          </Card>

          <div className="space-y-4">
            <Card className="p-4">
              <Label>Número (instância) do atendimento</Label>
              <Select value={instanceKey ?? ""} onChange={(e) => { setInstanceKey(e.target.value); reset(); }}>
                {instances?.map((i) => (
                  <option key={i.id} value={i.id}>
                    {i.label} {i.active ? "" : "(inativa)"}
                  </option>
                ))}
                <option value="">Sem número específico (IA padrão)</option>
              </Select>
              {resolving && <p className="mt-2 text-xs text-ink-400">Buscando a IA desse número...</p>}
              {resolveError && <p className="mt-2 text-xs text-red-600">{getApiErrorMessage(resolveError)}</p>}
              {selected && (
                <>
                  <p className="mt-3 text-xs text-ink-600">
                    Testando a IA <strong>{selected.name}</strong>, a mesma que responde esse número{selected.whatsAppInstance ? "" : " (IA padrão)"}.
                  </p>
                  <div className="mt-2 flex flex-wrap gap-2 text-xs">
                    <Badge>{selected.provider}</Badge>
                    <Badge>{selected.model}</Badge>
                    <Badge>temp. {selected.temperature}</Badge>
                  </div>
                </>
              )}
              <button className="mt-3 text-xs text-ink-500 underline" onClick={retryLast} disabled={ask.isPending || !messages.some((m) => m.role === "user")}>
                Gerar outra resposta para a última mensagem
              </button>
            </Card>

            <Card className="p-4">
              <div className="flex items-center justify-between">
                <Label>Prompt da IA de atendimento</Label>
                <Switch checked={usePromptOverride} onChange={() => setUsePromptOverride((v) => !v)} />
              </div>
              <p className="mb-2 text-xs text-ink-500">
                Ligue para editar e testar o prompt aqui. O atendimento só muda quando você clicar em “Salvar no atendimento”.
              </p>
              <Textarea rows={12} value={promptOverride} onChange={(e) => setPromptOverride(e.target.value)} disabled={!usePromptOverride} />
              {promptChanged && (
                <p className="mt-2 text-xs text-amber-700">Alterações ainda não salvas: o atendimento continua com o prompt anterior.</p>
              )}
              {savePrompt.isSuccess && !promptChanged && (
                <p className="mt-2 flex items-center gap-1 text-xs text-emerald-700">
                  <CheckCircle2 size={12} /> Prompt salvo: o atendimento desse número já usa esta versão.
                </p>
              )}
              <div className="mt-3 flex gap-2">
                <Button className="flex-1" onClick={() => savePrompt.mutate()} disabled={!promptChanged || !promptOverride.trim()} loading={savePrompt.isPending}>
                  Salvar no atendimento
                </Button>
                <Button variant="secondary" onClick={() => selected && setPromptOverride(selected.systemPrompt)} disabled={!promptChanged}>
                  Desfazer
                </Button>
              </div>
            </Card>
          </div>
        </div>
      )}
    </div>
  );
}
