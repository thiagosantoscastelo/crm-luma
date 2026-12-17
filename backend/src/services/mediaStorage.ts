import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

export const UPLOADS_DIR = path.join(__dirname, "..", "..", "uploads");

if (!fs.existsSync(UPLOADS_DIR)) {
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
}

const EXTENSION_BY_MIMETYPE: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
  "audio/ogg": "ogg",
  "audio/mpeg": "mp3",
  "audio/mp4": "m4a",
  "video/mp4": "mp4",
  "application/pdf": "pdf",
};

const MIMETYPE_BY_EXTENSION: Record<string, string> = {
  ...Object.fromEntries(Object.entries(EXTENSION_BY_MIMETYPE).map(([mime, ext]) => [ext, mime])),
  jpeg: "image/jpeg",
  mov: "video/quicktime",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
};

export function mimeTypeForFileName(fileName: string): string {
  const ext = fileName.split(".").pop()?.toLowerCase() ?? "";
  return MIMETYPE_BY_EXTENSION[ext] ?? "application/octet-stream";
}

/**
 * Nome para o WhatsApp: sem acentos e sempre com a extensao do tipo do arquivo. A Evolution recalcula o
 * mimetype pela extensao do nome ("Carencia" sem extensao vira "false" e o celular nao exibe a midia).
 */
export function whatsAppFileName(fileName: string, mimetype?: string): string {
  const safe = toSafeFileName(fileName);
  const type = mimetype || mimeTypeForFileName(safe);
  const ext = EXTENSION_BY_MIMETYPE[type] ?? Object.entries(MIMETYPE_BY_EXTENSION).find(([, m]) => m === type)?.[0];
  if (!ext) return safe;
  return mimeTypeForFileName(safe) === type ? safe : `${safe}.${ext}`;
}

function extensionFor(mimetype: string, fallbackName?: string): string {
  if (EXTENSION_BY_MIMETYPE[mimetype]) return EXTENSION_BY_MIMETYPE[mimetype];
  const fromName = fallbackName?.split(".").pop();
  return fromName || "bin";
}

/**
 * O multer entrega o nome original do arquivo em latin1; nomes com acento chegavam como "CarÃªncia.jpg".
 * Reinterpreta como UTF-8 so quando o resultado e valido (nomes ja corretos ficam como estao).
 */
export function fixUploadedFileName(name: string): string {
  if (!/[\u00c0-\u00ff]/.test(name)) return name;
  const decoded = Buffer.from(name, "latin1").toString("utf8");
  return decoded.includes("\ufffd") ? name : decoded;
}

/** Nome seguro para o WhatsApp: sem acentos nem caracteres especiais ("Cópia (5).jpg" -> "Copia (5).jpg"). */
export function toSafeFileName(name: string): string {
  const safe = fixUploadedFileName(name)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^A-Za-z0-9._() -]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return safe.replace(/^\.+/, "") || "arquivo";
}

export function saveBase64ToUploads(base64: string, mimetype: string, fileName?: string): { relativeUrl: string; fileName: string } {
  const buffer = Buffer.from(base64, "base64");
  const ext = extensionFor(mimetype, fileName);
  const generatedName = `${Date.now()}-${crypto.randomBytes(6).toString("hex")}.${ext}`;
  fs.writeFileSync(path.join(UPLOADS_DIR, generatedName), buffer);
  return { relativeUrl: `/uploads/${generatedName}`, fileName: fileName ?? generatedName };
}

export function saveBufferToUploads(buffer: Buffer, mimetype: string, fileName?: string): { relativeUrl: string; fileName: string } {
  return saveBase64ToUploads(buffer.toString("base64"), mimetype, fileName);
}
