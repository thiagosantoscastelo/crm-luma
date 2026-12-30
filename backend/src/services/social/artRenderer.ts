// Composicao das artes do LUMA SOCIAL AI.
// 1) A imagem de fundo e gerada por IA SEM nenhum texto (modelos de imagem erram ortografia).
// 2) O texto (ja revisado) e aplicado aqui, com as cores, fonte e logo oficiais da Luma.
// Saida em JPEG: e o formato aceito pela API de publicacao do Instagram para imagens.
import fs from "node:fs";
import path from "node:path";
import axios from "axios";
import sharp from "sharp";
import { SocialFormat } from "@prisma/client";
import { FORMAT_SPECS } from "./editorial";
import { UPLOADS_DIR } from "../mediaStorage";

export interface BrandStyle {
  primaryColor: string;
  secondaryColor: string;
  backgroundColor: string;
  fontFamily: string;
  logoUrl: string | null;
}

// ------------------------------------------------------------
// Geracao da imagem base (OpenAI Images)
// ------------------------------------------------------------

export const IMAGE_STYLES = ["PROFESSIONAL", "ANIMATION_3D", "REALISTIC"] as const;
export type ImageStyle = (typeof IMAGE_STYLES)[number];

export function normalizeImageStyle(value: string | null | undefined): ImageStyle {
  return (IMAGE_STYLES as readonly string[]).includes(value ?? "") ? (value as ImageStyle) : "PROFESSIONAL";
}

// Instrucoes de estilo acrescentadas ao prompt da imagem (sem citar marcas/estudios)
const STYLE_PROMPTS: Record<ImageStyle, string[]> = {
  PROFESSIONAL: [
    "Fotografia/ilustração profissional, iluminação natural, composição limpa com espaço livre na parte inferior para texto.",
    "Pessoas e animais devem parecer reais e respeitosos.",
  ],
  ANIMATION_3D: [
    "Estilo: ilustração 3D no estilo de filme de animação para toda a família — personagens expressivos e fofos, olhos grandes, formas arredondadas, cores vibrantes e acolhedoras, iluminação suave de estúdio, texturas macias, alto nível de detalhe.",
    "Personagens originais (não copie personagens ou marcas existentes). Composição limpa com espaço livre na parte inferior para texto.",
  ],
  REALISTIC: [
    "Estilo: fotografia ultrarrealista, como feita por câmera profissional full-frame com lente 50mm, luz natural, profundidade de campo rasa, cores naturais, pele, pelos e texturas detalhados, sem aparência de ilustração ou 3D.",
    "Momento espontâneo e autêntico. Composição limpa com espaço livre na parte inferior para texto.",
  ],
};

export function buildImagePrompt(prompt: string, style: ImageStyle): string {
  return [
    prompt,
    ...STYLE_PROMPTS[style],
    "IMPORTANTE: a imagem NÃO deve conter nenhum texto, letras, números, logotipos, marcas d'água ou marcas de terceiros.",
    "Tudo respeitoso; nada mórbido, sem caixões ou cenas de sofrimento explícito.",
  ].join(" ");
}

export async function generateBaseImage(apiKey: string, imageModel: string, prompt: string, format: SocialFormat, style: ImageStyle = "PROFESSIONAL"): Promise<Buffer> {
  const spec = FORMAT_SPECS[format];
  const size = spec.height > spec.width ? "1024x1536" : "1024x1024";
  const fullPrompt = buildImagePrompt(prompt, style);

  const headers = { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" };
  const request = (model: string) =>
    axios.post("https://api.openai.com/v1/images/generations", { model, prompt: fullPrompt, size, n: 1, quality: "high" }, { headers, timeout: 240_000 });

  let res;
  try {
    res = await request(imageModel);
  } catch (err) {
    // Modelo descontinuado/inexistente: tenta o modelo de imagem mais recente disponivel na chave
    const fallback = isUnknownModelError(err) ? await latestImageModel(apiKey, imageModel) : null;
    if (!fallback) throw new Error(openAIErrorMessage(err));
    try {
      res = await request(fallback);
    } catch (err2) {
      throw new Error(openAIErrorMessage(err2));
    }
  }
  const item = res.data?.data?.[0];
  if (item?.b64_json) return Buffer.from(item.b64_json, "base64");
  if (item?.url) {
    const img = await axios.get(item.url, { responseType: "arraybuffer", timeout: 60_000 });
    return Buffer.from(img.data);
  }
  throw new Error("Serviço de imagem não retornou imagem");
}

function isUnknownModelError(err: unknown): boolean {
  if (!axios.isAxiosError(err)) return false;
  const e = err.response?.data?.error;
  return (err.response?.status === 400 || err.response?.status === 404) && (e?.param === "model" || /model/i.test(e?.message ?? ""));
}

function openAIErrorMessage(err: unknown): string {
  if (axios.isAxiosError(err)) {
    const msg = err.response?.data?.error?.message;
    if (msg) return `${err.response?.status}: ${msg}`;
  }
  return (err as Error).message;
}

/** Escolhe o gpt-image estavel mais recente (ex.: gpt-image-2) disponivel para a chave. */
export function pickImageModel(ids: string[], exclude: string): string | null {
  const candidates = ids
    .map((id) => ({ id, m: /^gpt-image-(\d+)(?:\.(\d+))?$/.exec(id) }))
    .filter((c): c is { id: string; m: RegExpExecArray } => !!c.m && c.id !== exclude)
    .sort((a, b) => Number(b.m[1]) - Number(a.m[1]) || Number(b.m[2] ?? 0) - Number(a.m[2] ?? 0));
  return candidates[0]?.id ?? null;
}

async function latestImageModel(apiKey: string, exclude: string): Promise<string | null> {
  try {
    const res = await axios.get("https://api.openai.com/v1/models", { headers: { Authorization: `Bearer ${apiKey}` }, timeout: 30_000 });
    return pickImageModel((res.data?.data ?? []).map((m: { id: string }) => m.id), exclude);
  } catch {
    return null;
  }
}

// ------------------------------------------------------------
// Texto em SVG
// ------------------------------------------------------------

const escapeXml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function wrapText(text: string, maxChars: number, maxLines: number): string[] {
  const words = text.replace(/\s+/g, " ").trim().split(" ");
  const lines: string[] = [];
  let current = "";
  for (const word of words) {
    const next = current ? `${current} ${word}` : word;
    if (next.length > maxChars && current) {
      lines.push(current);
      current = word;
    } else {
      current = next;
    }
  }
  if (current) lines.push(current);
  if (lines.length > maxLines) {
    const kept = lines.slice(0, maxLines);
    kept[maxLines - 1] = kept[maxLines - 1].replace(/[\s,.;:]*$/, "") + "…";
    return kept;
  }
  return lines;
}

function textBlock(lines: string[], x: number, y: number, fontSize: number, color: string, font: string, weight = 700, lineHeight = 1.18): string {
  const tspans = lines
    .map((line, i) => `<tspan x="${x}" dy="${i === 0 ? 0 : Math.round(fontSize * lineHeight)}">${escapeXml(line)}</tspan>`)
    .join("");
  return `<text x="${x}" y="${y}" font-family="${escapeXml(font)}, DejaVu Sans, Arial, sans-serif" font-size="${fontSize}" font-weight="${weight}" fill="${color}">${tspans}</text>`;
}

// Tamanho de fonte que cabe: estimativa de largura media ~0.56em por caractere
function fitHeadline(text: string, width: number, maxLines: number, maxSize: number, minSize: number) {
  for (let size = maxSize; size >= minSize; size -= 4) {
    const maxChars = Math.floor(width / (size * 0.56));
    const lines = wrapText(text, maxChars, 99);
    if (lines.length <= maxLines) return { size, lines };
  }
  return { size: minSize, lines: wrapText(text, Math.floor(width / (minSize * 0.56)), maxLines) };
}

async function loadLogo(style: BrandStyle, maxWidth: number): Promise<Buffer | null> {
  if (!style.logoUrl?.startsWith("/uploads/")) return null;
  const file = path.join(UPLOADS_DIR, path.basename(style.logoUrl));
  if (!fs.existsSync(file)) return null;
  return sharp(file).resize({ width: maxWidth, height: Math.round(maxWidth * 0.6), fit: "inside" }).png().toBuffer();
}

function brandSignature(style: BrandStyle, x: number, y: number, color: string) {
  return textBlock(["Luma Benefícios"], x, y, 30, color, style.fontFamily, 600);
}

// ------------------------------------------------------------
// Slides
// ------------------------------------------------------------

export interface SlideInput {
  format: SocialFormat;
  headline: string;
  body?: string;
  base?: Buffer | null; // imagem de fundo (sem texto). Ausente = arte tipografica da marca
  index?: number; // 0-based (carrossel)
  total?: number;
}

export async function renderSlide(input: SlideInput, style: BrandStyle): Promise<Buffer> {
  const { width: W, height: H } = FORMAT_SPECS[input.format];
  const pad = 80;
  const vertical = H > 1400; // Reels/Stories: respeita a area segura da interface
  const safeBottom = vertical ? 340 : pad;
  const logo = await loadLogo(style, 200);
  const overlays: sharp.OverlayOptions[] = [];
  let svg: string;
  let canvas: sharp.Sharp;

  const counter =
    input.total && input.total > 1
      ? textBlock([`${(input.index ?? 0) + 1}/${input.total}`], W - pad - 70, pad + 24, 28, input.base ? "#FFFFFF" : style.primaryColor, style.fontFamily, 600)
      : "";

  if (input.base) {
    canvas = sharp(input.base).resize(W, H, { fit: "cover", position: "attention" });
    const { size, lines } = fitHeadline(input.headline, W - pad * 2, 4, 76, 44);
    const bodyLines = input.body ? wrapText(input.body, Math.floor((W - pad * 2) / (34 * 0.56)), 3) : [];
    const blockHeight = lines.length * size * 1.18 + (bodyLines.length ? bodyLines.length * 34 * 1.35 + 24 : 0);
    const textTop = H - safeBottom - blockHeight - 60;
    svg = `<svg width="${W}" height="${H}" xmlns="http://www.w3.org/2000/svg">
      <defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="${style.primaryColor}" stop-opacity="0"/>
        <stop offset="0.55" stop-color="${style.primaryColor}" stop-opacity="0.82"/>
        <stop offset="1" stop-color="${style.primaryColor}" stop-opacity="0.95"/>
      </linearGradient></defs>
      <rect x="0" y="${Math.max(0, textTop - 260)}" width="${W}" height="${H - Math.max(0, textTop - 260)}" fill="url(#g)"/>
      <rect x="${pad}" y="${textTop - 34}" width="90" height="8" rx="4" fill="${style.secondaryColor}"/>
      ${textBlock(lines, pad, textTop + size, size, "#FFFFFF", style.fontFamily)}
      ${bodyLines.length ? textBlock(bodyLines, pad, textTop + lines.length * size * 1.18 + 24 + 34, 34, "#F2F8F5", style.fontFamily, 400, 1.35) : ""}
      ${counter}
      ${logo ? "" : brandSignature(style, pad, pad + 24, "#FFFFFF")}
    </svg>`;
  } else {
    canvas = sharp({ create: { width: W, height: H, channels: 3, background: style.backgroundColor } });
    const { size, lines } = fitHeadline(input.headline, W - pad * 2, 6, 84, 48);
    const bodyLines = input.body ? wrapText(input.body, Math.floor((W - pad * 2) / (38 * 0.56)), 8) : [];
    const top = vertical ? 520 : 300;
    svg = `<svg width="${W}" height="${H}" xmlns="http://www.w3.org/2000/svg">
      <rect x="0" y="0" width="${W}" height="18" fill="${style.primaryColor}"/>
      <circle cx="${W - 60}" cy="${H - 60}" r="260" fill="${style.secondaryColor}" fill-opacity="0.18"/>
      <rect x="${pad}" y="${top - 70}" width="90" height="8" rx="4" fill="${style.secondaryColor}"/>
      ${textBlock(lines, pad, top + size * 0.2, size, style.primaryColor, style.fontFamily)}
      ${bodyLines.length ? textBlock(bodyLines, pad, top + lines.length * size * 1.18 + 70, 38, "#1A3A36", style.fontFamily, 400, 1.4) : ""}
      ${counter}
      ${logo ? "" : brandSignature(style, pad, H - safeBottom, style.primaryColor)}
    </svg>`;
  }

  overlays.push({ input: Buffer.from(svg), top: 0, left: 0 });
  if (logo) {
    const meta = await sharp(logo).metadata();
    const lw = meta.width ?? 200;
    const lh = meta.height ?? 80;
    overlays.push(input.base ? { input: logo, top: pad - 20, left: pad } : { input: logo, top: H - safeBottom - lh, left: W - pad - lw });
  }

  return canvas.composite(overlays).flatten({ background: style.backgroundColor }).jpeg({ quality: 92, mozjpeg: true }).toBuffer();
}
