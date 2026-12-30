import { ReactNode, useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, CheckCircle2, ChevronLeft, ChevronRight, ExternalLink, Pencil, RefreshCw, Send, ThumbsDown, Upload, Wand2, X } from "lucide-react";
import { api, getApiErrorMessage } from "../../api/client";
import { toastError, toastSuccess } from "../Toast";
import { Badge, Button, Input, Label, LoadingState, Modal, Select, Textarea } from "../ui";
import { FORMATS, IMAGE_STYLES, NETWORKS, SEGMENTS, SocialPost, StatusBadge, fmtDateTime, mediaUrl } from "./shared";

function toLocalInput(iso: string | null) {
  if (!iso) return "";
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

const ACTION_LABELS: Record<string, string> = {
  GENERATED: "Criado pelo agente",
  NOTIFIED: "Aprovação solicitada",
  APPROVED: "Aprovado",
  CHANGES_REQUESTED: "Alterações solicitadas",
  REJECTED: "Reprovado",
  EDITED: "Editado",
  PUBLISHED: "Publicação",
  FAILED: "Falha",
};

export function PostReview({ postId, onClose }: { postId: string; onClose: () => void }) {
  const qc = useQueryClient();
  const [slide, setSlide] = useState(0);
  const [mode, setMode] = useState<"view" | "approve" | "changes" | "reject" | "edit">("view");

  const { data: post, isLoading } = useQuery({
    queryKey: ["social-ai", "post", postId],
    queryFn: async () => (await api.get<SocialPost>(`/social-ai/posts/${postId}`)).data,
    refetchInterval: (q) => (["GENERATING", "CHANGES_REQUESTED", "PUBLISHING"].includes(q.state.data?.status ?? "") ? 5000 : false),
  });

  useEffect(() => setSlide(0), [post?.version]);
  // Estilo da imagem desta peca ("" = padrao das configuracoes)
  const [imageStyle, setImageStyle] = useState("");
  useEffect(() => setImageStyle(post?.imageStyle ?? ""), [post?.imageStyle]);
  const styleBody = imageStyle !== (post?.imageStyle ?? "") ? { imageStyle: imageStyle || null } : {};
  const stylePicker = (
    <label className="flex items-center gap-2 text-xs text-ink-600">
      Estilo da imagem
      <Select className="!w-auto !py-1 !text-xs" value={imageStyle} onChange={(e) => setImageStyle(e.target.value)}>
        <option value="">Padrão das configurações</option>
        {Object.entries(IMAGE_STYLES).map(([k, label]) => (
          <option key={k} value={k}>
            {label}
          </option>
        ))}
      </Select>
    </label>
  );

  const done = (msg: string) => {
    toastSuccess(msg);
    setMode("view");
    qc.invalidateQueries({ queryKey: ["social-ai"] });
  };
  const action = useMutation({
    mutationFn: async ({ path, body }: { path: string; body?: unknown }) => (await api.post(`/social-ai/posts/${postId}/${path}`, body ?? {})).data,
    onError: (err) => toastError(getApiErrorMessage(err)),
  });
  const run = (path: string, msg: string, body?: unknown) => action.mutate({ path, body }, { onSuccess: () => done(msg) });

  if (isLoading || !post) {
    return (
      <Modal open onClose={onClose} title="Publicação" wide>
        <LoadingState />
      </Modal>
    );
  }

  const images = post.media.filter((m) => m.kind === "IMAGE");
  const video = post.media.find((m) => m.kind === "VIDEO");
  const blocking = post.reviewNotes.filter((n) => n.severity === "bloqueante");
  const canDecide = post.status === "PENDING_APPROVAL";

  return (
    <div className="fixed inset-0 z-50 flex items-stretch justify-center bg-ink-950/50 p-0 sm:items-center sm:p-4">
      <div className="flex max-h-full w-full max-w-6xl flex-col overflow-hidden bg-white shadow-2xl sm:max-h-[94vh] sm:rounded-xl">
        <div className="flex items-start justify-between gap-3 border-b border-ink-100 px-5 py-4">
          <div className="min-w-0">
            <div className="mb-1 flex flex-wrap items-center gap-2">
              <StatusBadge status={post.status} />
              <Badge>{SEGMENTS[post.segment]}</Badge>
              <Badge>{FORMATS[post.format]}</Badge>
              {post.version > 0 && <span className="text-xs text-ink-400">versão {post.version}</span>}
            </div>
            <h2 className="text-base font-semibold text-ink-950">{post.topic}</h2>
          </div>
          <button onClick={onClose} className="rounded-lg p-1 text-ink-400 hover:bg-ink-100" title="Fechar">
            <X size={20} />
          </button>
        </div>

        <div className="grid flex-1 gap-6 overflow-y-auto p-5 lg:grid-cols-[minmax(0,380px)_1fr]">
          {/* Previa */}
          <div className="space-y-3">
            <div className="overflow-hidden rounded-xl border border-ink-100 bg-white">
              <div className="flex items-center gap-2 border-b border-ink-100 px-3 py-2">
                <div className="h-7 w-7 rounded-full bg-ink-800" />
                <span className="text-sm font-semibold text-ink-900">lumabeneficios</span>
                <span className="ml-auto text-xs text-ink-400">{post.networks.map((n) => NETWORKS[n]).join(" + ")}</span>
              </div>
              <div className="relative bg-ink-50">
                {video && post.format === "REELS" ? (
                  <video src={mediaUrl(video.url)} controls className="mx-auto max-h-[560px] w-full" poster={images[0] ? mediaUrl(images[0].url) : undefined} />
                ) : images[slide] ? (
                  <img src={mediaUrl(images[slide].url)} alt="Prévia da arte" className="w-full" />
                ) : (
                  <div className="flex aspect-[4/5] items-center justify-center p-6 text-center text-sm text-ink-400">
                    {post.status === "GENERATING" || post.status === "CHANGES_REQUESTED" ? "O agente está criando esta peça..." : "Ainda sem arte"}
                  </div>
                )}
                {images.length > 1 && !(video && post.format === "REELS") && (
                  <>
                    <button disabled={slide === 0} onClick={() => setSlide((s) => s - 1)} className="absolute left-2 top-1/2 -translate-y-1/2 rounded-full bg-white/90 p-1.5 shadow disabled:opacity-30">
                      <ChevronLeft size={18} />
                    </button>
                    <button disabled={slide === images.length - 1} onClick={() => setSlide((s) => s + 1)} className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full bg-white/90 p-1.5 shadow disabled:opacity-30">
                      <ChevronRight size={18} />
                    </button>
                    <span className="absolute bottom-2 right-2 rounded-full bg-ink-950/70 px-2 py-0.5 text-xs text-white">
                      {slide + 1}/{images.length}
                    </span>
                  </>
                )}
              </div>
              {post.caption && (
                <p className="whitespace-pre-line px-3 py-3 text-sm text-ink-800">
                  <span className="font-semibold">lumabeneficios </span>
                  {post.caption}
                  {post.cta ? `\n\n${post.cta}` : ""}
                  {post.hashtags.length ? <span className="mt-2 block text-ink-600">{post.hashtags.join(" ")}</span> : null}
                </p>
              )}
            </div>

            {["PENDING_APPROVAL", "APPROVED", "FAILED"].includes(post.status) && post.version > 0 && <MediaUpload post={post} />}
          </div>

          {/* Detalhes */}
          <div className="space-y-5">
            <dl className="grid grid-cols-2 gap-3 text-sm">
              <div>
                <dt className="text-xs uppercase tracking-wide text-ink-400">Destino</dt>
                <dd className="font-medium text-ink-900">{post.networks.map((n) => NETWORKS[n]).join(" + ")}</dd>
              </div>
              <div>
                <dt className="text-xs uppercase tracking-wide text-ink-400">Data e horário sugeridos</dt>
                <dd className="font-medium text-ink-900">{fmtDateTime(post.scheduledAt)}</dd>
              </div>
              <div>
                <dt className="text-xs uppercase tracking-wide text-ink-400">Pilar</dt>
                <dd className="font-medium text-ink-900">{post.pillar}</dd>
              </div>
              <div>
                <dt className="text-xs uppercase tracking-wide text-ink-400">CTA</dt>
                <dd className="font-medium text-ink-900">{post.cta ?? "—"}</dd>
              </div>
            </dl>

            {post.rationale && (
              <section>
                <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-ink-500">Justificativa estratégica</h3>
                <p className="text-sm text-ink-800">{post.rationale}</p>
              </section>
            )}

            {post.reviewNotes.length > 0 && (
              <section>
                <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-ink-500">Revisão automática</h3>
                <ul className="space-y-1.5">
                  {post.reviewNotes.map((n, i) => (
                    <li
                      key={i}
                      className={`flex gap-2 rounded-lg px-3 py-2 text-sm ${
                        n.severity === "bloqueante" ? "bg-red-50 text-red-800" : n.severity === "atencao" ? "bg-gold-200/40 text-gold-700" : "bg-ink-50 text-ink-700"
                      }`}
                    >
                      {n.severity === "ok" ? <CheckCircle2 size={16} className="mt-0.5 flex-shrink-0" /> : <AlertTriangle size={16} className="mt-0.5 flex-shrink-0" />}
                      {n.message}
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {post.videoScript && (
              <section>
                <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-ink-500">Roteiro do Reels</h3>
                <p className="whitespace-pre-line rounded-lg bg-ink-50 p-3 text-sm text-ink-800">{post.videoScript}</p>
              </section>
            )}

            {post.researchRefs.length > 0 && (
              <section>
                <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-ink-500">Referências da pesquisa</h3>
                <ul className="space-y-1 text-sm">
                  {post.researchRefs.map((r, i) => (
                    <li key={i} className="text-ink-700">
                      {r.url ? (
                        <a href={r.url} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 text-ink-700 underline hover:text-ink-900">
                          {r.title} <ExternalLink size={12} />
                        </a>
                      ) : (
                        r.title
                      )}{" "}
                      <span className="text-ink-400">— {r.source}</span>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {post.publications.length > 0 && (
              <section>
                <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-ink-500">Publicações</h3>
                <ul className="space-y-1.5 text-sm">
                  {post.publications.map((p) => (
                    <li key={p.id} className="rounded-lg border border-ink-100 px-3 py-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium">{p.account.label}</span>
                        <Badge color={p.status === "PUBLISHED" ? "#1B7A4C" : p.status === "FAILED" ? "#B42318" : "#667085"}>{p.status}</Badge>
                        {p.permalink && (
                          <a href={p.permalink} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 text-ink-600 underline">
                            ver publicação <ExternalLink size={12} />
                          </a>
                        )}
                      </div>
                      {p.lastError && <p className="mt-1 text-xs text-red-700">{p.lastError}</p>}
                      {p.insights && (
                        <p className="mt-1 text-xs text-ink-500">
                          {Object.entries(p.insights)
                            .map(([k, v]) => `${k}: ${v}`)
                            .join(" · ")}
                        </p>
                      )}
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {post.lastError && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">{post.lastError}</p>}
            {post.rejectedReason && <p className="rounded-lg bg-ink-50 px-3 py-2 text-sm text-ink-700">Motivo da reprovação: {post.rejectedReason}</p>}

            {mode === "edit" && <EditForm post={post} onDone={() => done("Alterações salvas — revise e aprove a nova versão")} onCancel={() => setMode("view")} />}

            {post.revisions && post.revisions.length > 0 && (
              <details className="text-sm">
                <summary className="cursor-pointer text-xs font-semibold uppercase tracking-wide text-ink-500">Histórico ({post.revisions.length})</summary>
                <ul className="mt-2 space-y-1">
                  {post.revisions.map((r) => (
                    <li key={r.id} className="text-ink-600">
                      <span className="text-ink-400">{fmtDateTime(r.createdAt)}</span> · v{r.version} · {ACTION_LABELS[r.action] ?? r.action}
                      {r.userName ? ` por ${r.userName}` : ""}
                      {r.note ? <span className="block whitespace-pre-line pl-3 text-xs text-ink-500">{r.note}</span> : null}
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </div>
        </div>

        {/* Barra de decisao */}
        <div className="border-t border-ink-100 bg-ink-50/60 px-5 py-3">
          {mode === "approve" && <ApproveForm post={post} loading={action.isPending} onCancel={() => setMode("view")} onConfirm={(body) => run("approve", "Aprovado. A publicação foi agendada.", body)} />}
          {mode === "changes" && (
            <TextDecision
              label="O que deve mudar?"
              placeholder="Ex.: troque a imagem por um gato, deixe a legenda mais curta e mude o CTA para 'Chame no WhatsApp'"
              confirmLabel="Enviar para ajuste"
              minLength={5}
              extra={stylePicker}
              loading={action.isPending}
              onCancel={() => setMode("view")}
              onConfirm={(feedback) => run("request-changes", "Pedido enviado. O agente vai refazer e submeter de novo.", { version: post.version, feedback, ...styleBody })}
            />
          )}
          {mode === "reject" && (
            <TextDecision
              label="Motivo (opcional — ajuda o agente a aprender)"
              placeholder="Ex.: tema sensível para este período"
              confirmLabel="Reprovar"
              danger
              loading={action.isPending}
              onCancel={() => setMode("view")}
              onConfirm={(reason) => run("reject", "Publicação reprovada. Nada será publicado.", { version: post.version, reason: reason || undefined })}
            />
          )}
          {(mode === "view" || mode === "edit") && (
            <div className="flex flex-wrap items-center gap-2">
              {canDecide && (
                <>
                  <Button onClick={() => setMode("approve")} className="bg-[#1B7A4C] hover:bg-[#156440]">
                    <Send size={16} /> Aprovar e publicar
                  </Button>
                  <Button variant="secondary" onClick={() => setMode("changes")}>
                    <Wand2 size={16} /> Solicitar alterações
                  </Button>
                  <Button variant="danger" onClick={() => setMode("reject")}>
                    <ThumbsDown size={16} /> Reprovar
                  </Button>
                </>
              )}
              {["PENDING_APPROVAL", "APPROVED", "FAILED"].includes(post.status) && post.version > 0 && mode !== "edit" && (
                <Button variant="ghost" onClick={() => setMode("edit")}>
                  <Pencil size={16} /> Editar textos
                </Button>
              )}
              {post.status === "APPROVED" && (
                <Button variant="secondary" loading={action.isPending} onClick={() => run("revoke", "Aprovação revogada — voltou para análise")}>
                  Revogar aprovação
                </Button>
              )}
              {post.status === "PENDING_APPROVAL" && (
                <Button variant="ghost" loading={action.isPending} onClick={() => run("notify", "Aviso reenviado")}>
                  Reenviar aviso
                </Button>
              )}
              {["FAILED", "PARTIALLY_PUBLISHED"].includes(post.status) && post.approvedAt && (
                <Button loading={action.isPending} onClick={() => run("retry-publish", "Nova tentativa de publicação agendada")}>
                  <RefreshCw size={16} /> Tentar publicar de novo
                </Button>
              )}
              {["PLANNED", "FAILED"].includes(post.status) && !post.approvedAt && stylePicker}
              {["PLANNED", "FAILED"].includes(post.status) && !post.approvedAt && (
                <Button loading={action.isPending} onClick={() => run("regenerate", "O agente começou a criar esta peça", styleBody)}>
                  <Wand2 size={16} /> {post.status === "PLANNED" ? "Criar agora" : "Recriar"}
                </Button>
              )}
              {["PLANNED", "FAILED"].includes(post.status) && !post.approvedAt && (
                <Button variant="ghost" loading={action.isPending} onClick={() => run("cancel", "Pauta cancelada")}>
                  Cancelar pauta
                </Button>
              )}
              {canDecide && blocking.length > 0 && (
                <span className="flex items-center gap-1 text-xs text-red-700">
                  <AlertTriangle size={14} /> {blocking.length} pendência(s) apontada(s) pela revisão
                </span>
              )}
              <span className="ml-auto text-xs text-ink-400">Nada é publicado sem a sua aprovação expressa.</span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function ApproveForm({ post, loading, onCancel, onConfirm }: { post: SocialPost; loading: boolean; onCancel: () => void; onConfirm: (body: unknown) => void }) {
  const suggestedInFuture = post.scheduledAt && new Date(post.scheduledAt).getTime() > Date.now();
  const [when, setWhen] = useState<"scheduled" | "now">(suggestedInFuture ? "scheduled" : "now");
  const [at, setAt] = useState(toLocalInput(post.scheduledAt));
  const [checked, setChecked] = useState(false);
  const [ackBlocking, setAckBlocking] = useState(false);
  const blocking = post.reviewNotes.filter((n) => n.severity === "bloqueante");

  return (
    <div className="space-y-3">
      <p className="text-sm font-medium text-ink-900">Confirmar publicação em {post.networks.map((n) => NETWORKS[n]).join(" + ")}</p>
      <div className="flex flex-wrap items-center gap-4 text-sm">
        <label className="flex items-center gap-2">
          <input type="radio" checked={when === "scheduled"} onChange={() => setWhen("scheduled")} /> No horário
          <input type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} disabled={when !== "scheduled"} className="rounded-md border border-ink-200 px-2 py-1 text-sm" />
        </label>
        <label className="flex items-center gap-2">
          <input type="radio" checked={when === "now"} onChange={() => setWhen("now")} /> Publicar agora
        </label>
      </div>
      {blocking.length > 0 && (
        <label className="flex items-start gap-2 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">
          <input type="checkbox" className="mt-0.5" checked={ackBlocking} onChange={(e) => setAckBlocking(e.target.checked)} />
          Li as pendências apontadas pela revisão ({blocking.map((b) => b.message).join(" | ")}) e confirmo que estão resolvidas.
        </label>
      )}
      <label className="flex items-start gap-2 text-sm text-ink-800">
        <input type="checkbox" className="mt-0.5" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
        Revisei a arte, a legenda, as hashtags e o destino, e autorizo expressamente esta publicação (versão {post.version}).
      </label>
      <div className="flex gap-2">
        <Button
          loading={loading}
          disabled={!checked || (blocking.length > 0 && !ackBlocking) || (when === "scheduled" && !at)}
          className="bg-[#1B7A4C] hover:bg-[#156440]"
          onClick={() =>
            onConfirm({ version: post.version, confirm: true, publishNow: when === "now", scheduledAt: when === "scheduled" ? new Date(at).toISOString() : null })
          }
        >
          <Send size={16} /> Confirmar aprovação
        </Button>
        <Button variant="ghost" onClick={onCancel}>
          Voltar
        </Button>
      </div>
    </div>
  );
}

function TextDecision(props: {
  label: string;
  placeholder: string;
  confirmLabel: string;
  danger?: boolean;
  minLength?: number;
  extra?: ReactNode;
  loading: boolean;
  onCancel: () => void;
  onConfirm: (text: string) => void;
}) {
  const [text, setText] = useState("");
  return (
    <div className="space-y-2">
      <Label>{props.label}</Label>
      <Textarea rows={3} value={text} placeholder={props.placeholder} onChange={(e) => setText(e.target.value)} autoFocus />
      <div className="flex flex-wrap items-center gap-2">
        <Button variant={props.danger ? "danger" : "primary"} loading={props.loading} disabled={text.trim().length < (props.minLength ?? 0)} onClick={() => props.onConfirm(text.trim())}>
          {props.confirmLabel}
        </Button>
        <Button variant="ghost" onClick={props.onCancel}>
          Voltar
        </Button>
        {props.extra && <span className="ml-auto">{props.extra}</span>}
      </div>
    </div>
  );
}

function EditForm({ post, onDone, onCancel }: { post: SocialPost; onDone: () => void; onCancel: () => void }) {
  const [caption, setCaption] = useState(post.caption ?? "");
  const [cta, setCta] = useState(post.cta ?? "");
  const [hashtags, setHashtags] = useState(post.hashtags.join(" "));
  const [slides, setSlides] = useState(post.overlayTexts);
  const save = useMutation({
    mutationFn: async () =>
      (
        await api.patch(`/social-ai/posts/${post.id}`, {
          caption,
          cta,
          hashtags: hashtags.split(/[\s,]+/).filter(Boolean),
          overlayTexts: JSON.stringify(slides) !== JSON.stringify(post.overlayTexts) ? slides : undefined,
        })
      ).data,
    onSuccess: onDone,
    onError: (err) => toastError(getApiErrorMessage(err)),
  });

  return (
    <section className="space-y-3 rounded-xl border border-ink-200 p-4">
      <p className="text-sm text-ink-600">Editar cria uma nova versão, que precisa ser aprovada de novo.{post.status === "APPROVED" ? " A aprovação atual será cancelada." : ""}</p>
      <div>
        <Label>Legenda</Label>
        <Textarea rows={8} value={caption} onChange={(e) => setCaption(e.target.value)} maxLength={2200} />
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <Label>CTA</Label>
          <Input value={cta} onChange={(e) => setCta(e.target.value)} />
        </div>
        <div>
          <Label>Hashtags</Label>
          <Input value={hashtags} onChange={(e) => setHashtags(e.target.value)} />
        </div>
      </div>
      <div>
        <Label>Textos da arte (re-renderiza a imagem)</Label>
        <div className="space-y-2">
          {slides.map((s, i) => (
            <div key={i} className="grid gap-2 sm:grid-cols-[1fr_1.4fr]">
              <Input value={s.headline} onChange={(e) => setSlides(slides.map((x, j) => (j === i ? { ...x, headline: e.target.value } : x)))} placeholder={`Título ${i + 1}`} />
              <Input value={s.body ?? ""} onChange={(e) => setSlides(slides.map((x, j) => (j === i ? { ...x, body: e.target.value || undefined } : x)))} placeholder="Texto de apoio (opcional)" />
            </div>
          ))}
        </div>
      </div>
      <div className="flex gap-2">
        <Button loading={save.isPending} onClick={() => save.mutate()}>
          Salvar nova versão
        </Button>
        <Button variant="ghost" onClick={onCancel}>
          Cancelar
        </Button>
      </div>
    </section>
  );
}

function MediaUpload({ post }: { post: SocialPost }) {
  const qc = useQueryClient();
  const isReels = post.format === "REELS";
  const isCarousel = post.format === "CAROUSEL";
  const upload = useMutation({
    mutationFn: async (file: File) => {
      const form = new FormData();
      form.append("file", file);
      form.append("replaceImages", isReels || isCarousel ? "false" : "true");
      return (await api.post(`/social-ai/posts/${post.id}/media`, form, { headers: { "Content-Type": "multipart/form-data" } })).data;
    },
    onSuccess: () => {
      toastSuccess("Mídia anexada — revise a nova versão");
      qc.invalidateQueries({ queryKey: ["social-ai"] });
    },
    onError: (err) => toastError(getApiErrorMessage(err)),
  });
  return (
    <label className="flex cursor-pointer items-center justify-center gap-2 rounded-lg border border-dashed border-ink-200 px-3 py-2.5 text-sm text-ink-600 hover:bg-ink-50">
      <Upload size={16} />
      {upload.isPending ? "Enviando..." : isReels ? "Anexar vídeo do Reels (MP4/MOV)" : isCarousel ? "Adicionar imagem ao carrossel (JPG/PNG)" : "Substituir arte por imagem própria (JPG/PNG)"}
      <input type="file" className="hidden" accept={isReels ? "video/mp4,video/quicktime" : "image/jpeg,image/png"} onChange={(e) => e.target.files?.[0] && upload.mutate(e.target.files[0])} />
    </label>
  );
}
