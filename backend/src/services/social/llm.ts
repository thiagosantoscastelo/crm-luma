// Camada de IA do LUMA SOCIAL AI: saida estruturada (JSON) e pesquisa web com fontes verificaveis.
// Reaproveita a configuracao de IA do CRM (provider/chave/modelo em AISettings), com prompt proprio.
//
// Compatibilidade: modelos Claude recentes (Opus 5.5, Sonnet 5.5, Fable 5.x) rejeitam tool_choice
// forcado e o parametro temperature. Por isso usamos tool_choice "auto" + instrucao explicita, com
// fallback para JSON em texto, e nao enviamos temperature.
import axios from "axios";
import { prisma } from "../../config/prisma";
import { logger } from "../../config/logger";
import { decryptSecret } from "../crypto";

export interface AgentModel {
  provider: string; // OPENAI | ANTHROPIC | CUSTOM
  apiKey: string;
  model: string;
  baseUrl: string | null;
}

export async function resolveAgentModel(aiSettingsId: string | null): Promise<AgentModel> {
  const row = aiSettingsId
    ? await prisma.aISettings.findUnique({ where: { id: aiSettingsId } })
    : await prisma.aISettings.findFirst({ where: { active: true, whatsAppInstanceId: null }, orderBy: { updatedAt: "desc" } });
  if (!row) throw new Error("Nenhuma IA configurada. Cadastre uma em Configurações → IA e selecione-a no LUMA SOCIAL AI.");
  return { provider: row.provider, apiKey: decryptSecret(row.apiKeyEncrypted), model: row.model, baseUrl: row.baseUrl };
}

const TIMEOUT_MS = 180_000;

function extractJson(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const candidate = fenced ? fenced[1] : text;
  const start = candidate.search(/[[{]/);
  if (start < 0) throw new Error("Resposta da IA sem JSON");
  const end = Math.max(candidate.lastIndexOf("}"), candidate.lastIndexOf("]"));
  return JSON.parse(candidate.slice(start, end + 1));
}

function describeAxiosError(err: unknown): string {
  if (axios.isAxiosError(err)) {
    const data = err.response?.data;
    return `${err.response?.status ?? ""} ${typeof data === "string" ? data : JSON.stringify(data ?? err.message)}`.trim();
  }
  return String(err);
}

/**
 * Pede a IA um objeto JSON que siga `schema`. Lanca erro se nao conseguir.
 */
export async function generateStructured<T>(
  model: AgentModel,
  opts: { system: string; prompt: string; toolName: string; toolDescription: string; schema: Record<string, unknown>; maxTokens?: number }
): Promise<T> {
  const maxTokens = opts.maxTokens ?? 16000;
  const system = `${opts.system}\n\nResponda OBRIGATORIAMENTE chamando a ferramenta "${opts.toolName}" com os dados completos. Não escreva nada fora da ferramenta.`;

  try {
    if (model.provider === "ANTHROPIC") {
      const res = await axios.post(
        "https://api.anthropic.com/v1/messages",
        {
          model: model.model,
          max_tokens: maxTokens,
          system,
          messages: [{ role: "user", content: opts.prompt }],
          tools: [{ name: opts.toolName, description: opts.toolDescription, input_schema: opts.schema }],
          tool_choice: { type: "auto" },
        },
        { headers: { "x-api-key": model.apiKey, "anthropic-version": "2023-06-01", "content-type": "application/json" }, timeout: TIMEOUT_MS }
      );
      if (res.data?.stop_reason === "refusal") throw new Error("A IA recusou gerar este conteúdo");
      const blocks: Array<{ type: string; name?: string; input?: unknown; text?: string }> = res.data?.content ?? [];
      const tool = blocks.find((b) => b.type === "tool_use" && b.name === opts.toolName);
      if (tool?.input) return tool.input as T;
      return extractJson(blocks.filter((b) => b.type === "text").map((b) => b.text).join("\n")) as T;
    }

    const isOpenAI = model.provider === "OPENAI";
    if (!isOpenAI && !model.baseUrl) throw new Error("Provedor de IA customizado sem baseUrl");
    const url = isOpenAI ? "https://api.openai.com/v1/chat/completions" : `${model.baseUrl!.replace(/\/$/, "")}/chat/completions`;
    const res = await axios.post(
      url,
      {
        model: model.model,
        ...(isOpenAI ? { max_completion_tokens: maxTokens } : { max_tokens: maxTokens }),
        messages: [
          { role: "system", content: system },
          { role: "user", content: opts.prompt },
        ],
        tools: [{ type: "function", function: { name: opts.toolName, description: opts.toolDescription, parameters: opts.schema } }],
        tool_choice: { type: "function", function: { name: opts.toolName } },
      },
      { headers: { Authorization: `Bearer ${model.apiKey}`, "Content-Type": "application/json" }, timeout: TIMEOUT_MS }
    );
    const message = res.data?.choices?.[0]?.message;
    const args = message?.tool_calls?.[0]?.function?.arguments;
    if (args) return (typeof args === "string" ? JSON.parse(args) : args) as T;
    return extractJson(message?.content ?? "") as T;
  } catch (err) {
    const detail = describeAxiosError(err);
    logger.error({ detail, tool: opts.toolName }, "LUMA SOCIAL AI: falha na chamada de IA");
    throw new Error(`Falha na IA (${opts.toolName}): ${detail.slice(0, 500)}`);
  }
}

// ------------------------------------------------------------
// Pesquisa web com fontes reais
// ------------------------------------------------------------

export interface WebResearchResult {
  text: string;
  sources: Array<{ url: string; title: string }>; // URLs efetivamente retornadas pela ferramenta de busca
}

function anthropicWebSearchType(modelName: string): string {
  // Variante com filtragem dinamica: Claude 4.6+ (inclui 5.x, Fable, Mythos). Demais: variante basica.
  return /claude-(opus|sonnet|haiku)-(4-[6-9]|[5-9])|claude-(fable|mythos)/.test(modelName) ? "web_search_20260318" : "web_search_20250305";
}

/**
 * Pesquisa na web usando a ferramenta nativa do provedor. Retorna null se o provedor nao suporta.
 * As fontes vem dos resultados da ferramenta (nao do texto do modelo) — nao da para "inventar" URL.
 */
export async function webResearch(model: AgentModel, system: string, prompt: string, maxUses = 6): Promise<WebResearchResult | null> {
  if (model.provider === "ANTHROPIC") {
    const sources = new Map<string, string>();
    const messages: Array<{ role: string; content: unknown }> = [{ role: "user", content: prompt }];
    let toolType = anthropicWebSearchType(model.model);
    let text = "";

    for (let turn = 0; turn < 4; turn++) {
      let res;
      try {
        res = await axios.post(
          "https://api.anthropic.com/v1/messages",
          {
            model: model.model,
            max_tokens: 16000,
            system,
            messages,
            tools: [{ type: toolType, name: "web_search", max_uses: maxUses, user_location: { type: "approximate", country: "BR", timezone: "America/Sao_Paulo" } }],
          },
          { headers: { "x-api-key": model.apiKey, "anthropic-version": "2023-06-01", "content-type": "application/json" }, timeout: TIMEOUT_MS }
        );
      } catch (err) {
        // Modelo antigo sem a variante nova: tenta a basica uma vez
        if (axios.isAxiosError(err) && err.response?.status === 400 && toolType !== "web_search_20250305") {
          toolType = "web_search_20250305";
          turn--;
          continue;
        }
        throw new Error(`Falha na pesquisa web: ${describeAxiosError(err).slice(0, 500)}`);
      }

      const blocks: Array<any> = res.data?.content ?? [];
      for (const b of blocks) {
        if (b.type === "web_search_tool_result" && Array.isArray(b.content)) {
          for (const r of b.content) if (r?.type === "web_search_result" && r.url) sources.set(r.url, r.title ?? r.url);
        }
        if (b.type === "text" && b.text) text += b.text;
      }
      if (res.data?.stop_reason !== "pause_turn") break;
      messages.push({ role: "assistant", content: blocks });
    }
    return { text, sources: [...sources].map(([url, title]) => ({ url, title })) };
  }

  if (model.provider === "OPENAI") {
    try {
      const res = await axios.post(
        "https://api.openai.com/v1/responses",
        { model: model.model, instructions: system, input: prompt, tools: [{ type: "web_search" }] },
        { headers: { Authorization: `Bearer ${model.apiKey}`, "Content-Type": "application/json" }, timeout: TIMEOUT_MS }
      );
      const sources = new Map<string, string>();
      let text = "";
      for (const item of res.data?.output ?? []) {
        if (item.type !== "message") continue;
        for (const c of item.content ?? []) {
          if (c.type !== "output_text") continue;
          text += c.text ?? "";
          for (const a of c.annotations ?? []) if (a.type === "url_citation" && a.url) sources.set(a.url, a.title ?? a.url);
        }
      }
      return { text, sources: [...sources].map(([url, title]) => ({ url, title })) };
    } catch (err) {
      throw new Error(`Falha na pesquisa web: ${describeAxiosError(err).slice(0, 500)}`);
    }
  }

  return null; // provedor customizado: sem pesquisa web nativa
}
