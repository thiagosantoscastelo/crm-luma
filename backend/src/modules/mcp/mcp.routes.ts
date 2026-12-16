// Servidor MCP (Model Context Protocol) do CRM Luma, transporte "Streamable HTTP" sem sessao:
// cada POST /mcp traz uma mensagem JSON-RPC e recebe a resposta em JSON.
// Exige o token OAuth emitido por oauth.routes.ts (login com um usuario do CRM).
import { Request, Response, Router } from "express";
import { ZodError } from "zod";
import { prisma } from "../../config/prisma";
import { env } from "../../config/env";
import { logger } from "../../config/logger";
import { McpTokenPayload, protectedResourceMetadataUrl } from "./oauth.routes";
import { passwordFingerprint, verifyOAuthToken } from "./oauthTokens";
import { mcpTools } from "./tools";

const SUPPORTED_PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

function unauthorized(req: Request, res: Response, hasToken: boolean) {
  const parts = [`resource_metadata="${protectedResourceMetadataUrl(req)}"`];
  if (hasToken) parts.unshift('error="invalid_token"');
  res.status(401).set("WWW-Authenticate", `Bearer ${parts.join(", ")}`).json({ error: "Nao autorizado" });
}

async function authenticateMcp(req: Request): Promise<{ userId: string } | null> {
  const header = req.headers.authorization;
  if (!header?.startsWith("Bearer ")) return null;
  const token = verifyOAuthToken<McpTokenPayload>(env.jwtSecret, "access", header.slice(7));
  if (!token) return null;
  const user = await prisma.user.findUnique({ where: { id: token.sub } });
  if (!user || !user.active || passwordFingerprint(user.passwordHash) !== token.pf) return null;
  return { userId: user.id };
}

const rpcError = (id: JsonRpcRequest["id"], code: number, message: string) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });
const rpcResult = (id: JsonRpcRequest["id"], result: unknown) => ({ jsonrpc: "2.0", id, result });

async function handle(message: JsonRpcRequest, userId: string) {
  if (!message || message.jsonrpc !== "2.0" || typeof message.method !== "string") {
    return rpcError(message?.id, -32600, "Requisicao JSON-RPC invalida");
  }
  const isNotification = message.id === undefined;
  if (isNotification) return null; // notifications/initialized e afins nao tem resposta

  switch (message.method) {
    case "initialize": {
      const requested = typeof message.params?.protocolVersion === "string" ? message.params.protocolVersion : "";
      return rpcResult(message.id, {
        protocolVersion: SUPPORTED_PROTOCOL_VERSIONS.includes(requested) ? requested : SUPPORTED_PROTOCOL_VERSIONS[1],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "crm-luma", title: "CRM Luma Beneficios", version: "1.0.0" },
        instructions:
          "CRM de WhatsApp da Luma Beneficios (corretora de seguros). Use as ferramentas para analisar as conversas da IA com os leads, " +
          "mover leads entre etapas do funil, colocar quem parou de responder em follow-up e acompanhar adesoes a planos. " +
          "colocar_em_followup envia mensagem ao lead pelo WhatsApp.",
      });
    }
    case "ping":
      return rpcResult(message.id, {});
    case "tools/list":
      return rpcResult(message.id, {
        tools: mcpTools.map(({ name, title, description, inputSchema, annotations }) => ({ name, title, description, inputSchema, annotations })),
      });
    case "tools/call": {
      const name = message.params?.name;
      const tool = mcpTools.find((t) => t.name === name);
      if (!tool) return rpcError(message.id, -32602, `Ferramenta desconhecida: ${String(name)}`);
      try {
        const output = await tool.run(message.params?.arguments ?? {}, { userId });
        const structured = Array.isArray(output) ? { itens: output } : (output as Record<string, unknown>);
        return rpcResult(message.id, {
          content: [{ type: "text", text: JSON.stringify(output, null, 2) }],
          structuredContent: structured,
          isError: false,
        });
      } catch (err) {
        const text =
          err instanceof ZodError
            ? `Argumentos invalidos: ${err.issues.map((i) => `${i.path.join(".") || "(raiz)"}: ${i.message}`).join("; ")}`
            : err instanceof Error
              ? err.message
              : "Erro ao executar a ferramenta";
        if (!(err instanceof ZodError)) logger.warn({ err, tool: tool.name }, "Ferramenta MCP falhou");
        return rpcResult(message.id, { content: [{ type: "text", text }], isError: true });
      }
    }
    default:
      return rpcError(message.id, -32601, `Metodo nao suportado: ${message.method}`);
  }
}

export const mcpRouter = Router();

mcpRouter.post("/", async (req, res) => {
  const auth = await authenticateMcp(req);
  if (!auth) return unauthorized(req, res, Boolean(req.headers.authorization));

  const body = req.body as JsonRpcRequest | JsonRpcRequest[];
  const batch = Array.isArray(body);
  const messages = batch ? body : [body];
  if (messages.length === 0 || messages.length > 20) {
    return res.status(400).json(rpcError(null, -32600, "Lote vazio ou grande demais"));
  }

  const responses = (await Promise.all(messages.map((m) => handle(m, auth.userId)))).filter((r) => r !== null);
  if (responses.length === 0) return res.status(202).end();
  res.json(batch ? responses : responses[0]);
});

// Sem fluxo SSE nem sessoes: GET e DELETE nao sao usados neste servidor.
mcpRouter.get("/", (_req, res) => res.status(405).set("Allow", "POST").end());
mcpRouter.delete("/", (_req, res) => res.status(405).set("Allow", "POST").end());
