// ETAPA 1 — PESQUISA. Tres fontes, todas rastreaveis:
//  - Datas comemorativas (lista interna fixa)
//  - Duvidas reais dos clientes (mensagens recebidas no CRM, anonimizadas)
//  - Pesquisa web nativa do provedor de IA, mantendo SOMENTE itens cuja URL veio da ferramenta de busca
import { prisma } from "../../config/prisma";
import { logger } from "../../config/logger";
import { Prisma } from "@prisma/client";
import { brandSystemPrompt, getSocialSettings, todayInTz } from "./context";
import { seasonalDatesBetween } from "./editorial";
import { generateStructured, resolveAgentModel, webResearch } from "./llm";

export interface ResearchItem {
  type: "TENDENCIA" | "FORMATO" | "REFERENCIA" | "DATA" | "FAQ" | "OPORTUNIDADE";
  title: string;
  insight: string;
  segment: "FUNERAL" | "PET" | "INSTITUCIONAL";
  sourceName: string;
  sourceUrl?: string;
}

const ITEMS_SCHEMA = {
  type: "object",
  properties: {
    items: {
      type: "array",
      items: {
        type: "object",
        properties: {
          type: { type: "string", enum: ["TENDENCIA", "FORMATO", "REFERENCIA", "OPORTUNIDADE", "FAQ"] },
          title: { type: "string" },
          insight: { type: "string", description: "Como a Luma pode adaptar (sem copiar)" },
          segment: { type: "string", enum: ["FUNERAL", "PET", "INSTITUCIONAL"] },
          sourceUrl: { type: "string", description: "URL exata de uma das fontes listadas; vazio para FAQ" },
          sourceName: { type: "string" },
        },
        required: ["type", "title", "insight", "segment", "sourceName"],
      },
    },
    summary: { type: "string" },
  },
  required: ["items", "summary"],
};

// Remove telefones, CPFs, e-mails e numeros longos antes de mandar texto de cliente para a IA
export function anonymize(text: string): string {
  return text
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, "[email]")
    .replace(/\d[\d.\-\s/()]{6,}\d/g, "[número]")
    .slice(0, 300);
}

async function customerQuestions(): Promise<string[]> {
  const since = new Date(Date.now() - 30 * 86400000);
  const msgs = await prisma.message.findMany({
    where: { direction: "INBOUND", type: "TEXT", createdAt: { gte: since } },
    select: { content: true },
    orderBy: { createdAt: "desc" },
    take: 400,
  });
  // Prioriza mensagens com cara de duvida
  return msgs
    .map((m) => m.content.trim())
    .filter((c) => c.length > 15 && (c.includes("?") || /\b(como|quanto|qual|cobre|funciona|posso|preciso|carência|carencia)\b/i.test(c)))
    .slice(0, 150)
    .map(anonymize);
}

export async function runResearch() {
  const settings = await getSocialSettings();
  const model = await resolveAgentModel(settings.aiSettingsId);
  const system = brandSystemPrompt(settings);
  const items: ResearchItem[] = [];
  const errors: string[] = [];
  let summary = "";

  // 1) Datas comemorativas proximas
  for (const d of seasonalDatesBetween(todayInTz(settings.timezone), 21)) {
    items.push({ type: "DATA", title: `${d.name} (${d.date.split("-").reverse().join("/")})`, insight: d.note, segment: d.segment, sourceName: "Calendário de datas comemorativas" });
  }

  // 2) Duvidas frequentes reais
  try {
    const questions = await customerQuestions();
    if (questions.length >= 5) {
      const res = await generateStructured<{ items: ResearchItem[]; summary: string }>(model, {
        system,
        toolName: "registrar_duvidas",
        toolDescription: "Registra as dúvidas mais frequentes dos clientes",
        schema: ITEMS_SCHEMA,
        maxTokens: 4000,
        prompt: `Abaixo estão mensagens reais (anonimizadas) enviadas por clientes e leads da Luma nos últimos 30 dias.
Agrupe em no máximo 6 DÚVIDAS FREQUENTES que renderiam bons conteúdos educativos. Use type "FAQ", sourceName "Conversas do CRM", sem sourceUrl.
Não exponha nenhum dado pessoal.

${questions.map((q) => `- ${q}`).join("\n")}`,
      });
      items.push(...res.items.filter((i) => i.type === "FAQ").map((i) => ({ ...i, sourceName: "Conversas do CRM", sourceUrl: undefined })));
    }
  } catch (err) {
    errors.push(`Dúvidas do CRM: ${(err as Error).message}`);
  }

  // 3) Pesquisa web com fontes
  if (settings.webResearchEnabled) {
    try {
      const today = todayInTz(settings.timezone).toISOString().slice(0, 10);
      const web = await webResearch(
        model,
        "Você é um pesquisador de marketing digital no Brasil. Pesquise na web e relate apenas o que encontrar nas fontes, citando-as. Não invente números nem tendências.",
        `Data de hoje: ${today}. Pesquise na web (fontes de ${new Date().getFullYear()}, de preferência dos últimos 30 dias):
1) Formatos e tendências de conteúdo em alta no Instagram no Brasil (Reels, carrosséis, trends de áudio/formato) que possam ser adaptados por uma marca de proteção familiar e pet.
2) Assuntos em alta sobre pets (cães e gatos) no Brasil: saúde, comportamento, legislação, curiosidades.
3) Assuntos sobre planejamento familiar, luto, assistência funeral e proteção da família que estão em discussão.
4) Campanhas de marcas de referência (seguros, saúde, pet) elogiadas recentemente — apenas o conceito, para inspiração.
5) Oportunidades sazonais das próximas 3 semanas.
Para cada achado, diga claramente qual fonte o sustenta.`
      );

      if (!web) {
        errors.push("Pesquisa web indisponível para o provedor de IA configurado (use OpenAI ou Anthropic).");
      } else if (web.sources.length === 0) {
        errors.push("A pesquisa web não retornou fontes — nenhuma tendência foi registrada.");
      } else {
        const allowed = new Set(web.sources.map((s) => s.url));
        const structured = await generateStructured<{ items: ResearchItem[]; summary: string }>(model, {
          system,
          toolName: "registrar_pesquisa",
          toolDescription: "Registra os achados da pesquisa de tendências",
          schema: ITEMS_SCHEMA,
          maxTokens: 6000,
          prompt: `Transforme o relatório de pesquisa abaixo em itens objetivos (máximo 12). Cada item DEVE ter sourceUrl igual a uma URL da lista de fontes; se não houver fonte, descarte o item. Escreva em "insight" como a Luma pode ADAPTAR a ideia à sua identidade, sem copiar.

FONTES:
${web.sources.map((s) => `- ${s.url} — ${s.title}`).join("\n")}

RELATÓRIO:
${web.text.slice(0, 20000)}`,
        });
        const verified = structured.items.filter((i) => i.sourceUrl && allowed.has(i.sourceUrl) && i.type !== "FAQ");
        const dropped = structured.items.length - verified.length;
        if (dropped > 0) logger.info({ dropped }, "LUMA SOCIAL AI: itens de pesquisa sem fonte verificável descartados");
        items.push(...verified);
        summary = structured.summary;
      }
    } catch (err) {
      errors.push(`Pesquisa web: ${(err as Error).message}`);
    }
  }

  const run = await prisma.socialResearchRun.create({
    data: {
      status: errors.length === 0 ? "OK" : items.length > 0 ? "PARTIAL" : "FAILED",
      summary: summary || null,
      items: items as unknown as Prisma.InputJsonValue,
      error: errors.length ? errors.join("\n") : null,
    },
  });
  return run;
}

export async function latestResearch() {
  return prisma.socialResearchRun.findFirst({ orderBy: { createdAt: "desc" } });
}
