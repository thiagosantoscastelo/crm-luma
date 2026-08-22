import { Router } from "express";
import multer from "multer";
import { z } from "zod";
import { prisma } from "../../config/prisma";
import { authenticate, requireRole } from "../../middlewares/auth";
import { AppError } from "../../middlewares/errorHandler";
import { saveBufferToUploads } from "../../services/mediaStorage";
import { logAudit } from "../../services/auditLog";

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 20 * 1024 * 1024 },
});

export const aiFilesRouter = Router();
aiFilesRouter.use(authenticate, requireRole("ADMIN"));

function parseAiSettingsIds(raw: unknown): string[] {
  if (!raw) return [];
  try {
    const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

async function setAiLinks(aiSendableFileId: string, aiSettingsIds: string[]) {
  await prisma.aISendableFileAI.deleteMany({ where: { aiSendableFileId } });
  if (aiSettingsIds.length > 0) {
    await prisma.aISendableFileAI.createMany({
      data: aiSettingsIds.map((aiSettingsId) => ({ aiSendableFileId, aiSettingsId })),
      skipDuplicates: true,
    });
  }
}

aiFilesRouter.get("/", async (_req, res) => {
  const files = await prisma.aISendableFile.findMany({
    orderBy: { createdAt: "desc" },
    include: { aiLinks: { select: { aiSettingsId: true } } },
  });
  res.json(files);
});

const uploadSchema = z.object({ description: z.string().min(1) });

aiFilesRouter.post("/", upload.single("file"), async (req, res) => {
  if (!req.file) throw new AppError("Nenhum arquivo enviado", 400);
  const { description } = uploadSchema.parse(req.body);
  const aiSettingsIds = parseAiSettingsIds(req.body.aiSettingsIds);

  const saved = saveBufferToUploads(req.file.buffer, req.file.mimetype, req.file.originalname);

  const file = await prisma.aISendableFile.create({
    data: {
      fileName: req.file.originalname,
      mimeType: req.file.mimetype,
      fileUrl: saved.relativeUrl,
      sizeBytes: req.file.size,
      description,
    },
  });
  if (aiSettingsIds.length > 0) await setAiLinks(file.id, aiSettingsIds);

  await logAudit(req.user!.sub, "create", "AISendableFile", file.id, { fileName: file.fileName });
  const created = await prisma.aISendableFile.findUnique({ where: { id: file.id }, include: { aiLinks: { select: { aiSettingsId: true } } } });
  res.status(201).json(created);
});

const updateSchema = z.object({ description: z.string().min(1).optional(), aiSettingsIds: z.array(z.string()).optional() });

aiFilesRouter.patch("/:id", async (req, res) => {
  const data = updateSchema.parse(req.body);
  const { aiSettingsIds, ...rest } = data;
  const existing = await prisma.aISendableFile.findUnique({ where: { id: req.params.id } });
  if (!existing) throw new AppError("Arquivo não encontrado", 404);

  const updated = await prisma.aISendableFile.update({ where: { id: req.params.id }, data: rest });
  if (aiSettingsIds !== undefined) await setAiLinks(req.params.id, aiSettingsIds);
  await logAudit(req.user!.sub, "update", "AISendableFile", updated.id);
  const result = await prisma.aISendableFile.findUnique({ where: { id: req.params.id }, include: { aiLinks: { select: { aiSettingsId: true } } } });
  res.json(result);
});

aiFilesRouter.patch("/:id/toggle", async (req, res) => {
  const existing = await prisma.aISendableFile.findUnique({ where: { id: req.params.id } });
  if (!existing) throw new AppError("Arquivo não encontrado", 404);

  const updated = await prisma.aISendableFile.update({ where: { id: existing.id }, data: { active: !existing.active } });
  await logAudit(req.user!.sub, "toggle", "AISendableFile", updated.id, { active: updated.active });
  res.json(updated);
});

aiFilesRouter.delete("/:id", async (req, res) => {
  await prisma.aISendableFile.delete({ where: { id: req.params.id } });
  await logAudit(req.user!.sub, "delete", "AISendableFile", req.params.id);
  res.status(204).send();
});
