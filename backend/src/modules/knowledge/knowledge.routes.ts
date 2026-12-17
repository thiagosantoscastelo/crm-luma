import { Router } from "express";
import multer from "multer";
import { z } from "zod";
import { prisma } from "../../config/prisma";
import { authenticate, requireRole } from "../../middlewares/auth";
import { AppError } from "../../middlewares/errorHandler";
import { saveBufferToUploads, fixUploadedFileName } from "../../services/mediaStorage";
import { processDocument } from "../../services/knowledgeBase";
import { logAudit } from "../../services/auditLog";

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 20 * 1024 * 1024 },
});

export const knowledgeRouter = Router();
knowledgeRouter.use(authenticate, requireRole("ADMIN"));

function parseAiSettingsIds(raw: unknown): string[] {
  if (!raw) return [];
  try {
    const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

async function setAiLinks(knowledgeDocumentId: string, aiSettingsIds: string[]) {
  await prisma.knowledgeDocumentAI.deleteMany({ where: { knowledgeDocumentId } });
  if (aiSettingsIds.length > 0) {
    await prisma.knowledgeDocumentAI.createMany({
      data: aiSettingsIds.map((aiSettingsId) => ({ knowledgeDocumentId, aiSettingsId })),
      skipDuplicates: true,
    });
  }
}

knowledgeRouter.get("/", async (_req, res) => {
  const documents = await prisma.knowledgeDocument.findMany({
    orderBy: { createdAt: "desc" },
    include: { _count: { select: { chunks: true } }, aiLinks: { select: { aiSettingsId: true } } },
  });
  res.json(documents);
});

knowledgeRouter.post("/", upload.single("file"), async (req, res) => {
  if (!req.file) throw new AppError("Nenhum arquivo enviado", 400);
  const description = typeof req.body.description === "string" ? req.body.description : undefined;
  const aiSettingsIds = parseAiSettingsIds(req.body.aiSettingsIds);

  const saved = saveBufferToUploads(req.file.buffer, req.file.mimetype, fixUploadedFileName(req.file.originalname));

  const document = await prisma.knowledgeDocument.create({
    data: {
      fileName: fixUploadedFileName(req.file.originalname),
      mimeType: req.file.mimetype,
      fileUrl: saved.relativeUrl,
      sizeBytes: req.file.size,
      description,
      status: "PROCESSING",
    },
  });
  if (aiSettingsIds.length > 0) await setAiLinks(document.id, aiSettingsIds);

  await logAudit(req.user!.sub, "create", "KnowledgeDocument", document.id, { fileName: document.fileName });

  // Processa antes de responder: arquivos da base de conhecimento sao pequenos e o admin
  // precisa ver o status (READY/FAILED) refletido logo na resposta, sem fila separada.
  await processDocument(document.id);

  const updated = await prisma.knowledgeDocument.findUnique({
    where: { id: document.id },
    include: { aiLinks: { select: { aiSettingsId: true } } },
  });
  res.status(201).json(updated);
});

const updateSchema = z.object({ description: z.string().optional(), aiSettingsIds: z.array(z.string()).optional() });

knowledgeRouter.patch("/:id", async (req, res) => {
  const data = updateSchema.parse(req.body);
  const existing = await prisma.knowledgeDocument.findUnique({ where: { id: req.params.id } });
  if (!existing) throw new AppError("Documento não encontrado", 404);

  await prisma.knowledgeDocument.update({
    where: { id: req.params.id },
    data: { description: data.description, status: "PROCESSING" },
  });
  if (data.aiSettingsIds !== undefined) await setAiLinks(req.params.id, data.aiSettingsIds);
  await processDocument(req.params.id);

  const updated = await prisma.knowledgeDocument.findUnique({
    where: { id: req.params.id },
    include: { aiLinks: { select: { aiSettingsId: true } } },
  });
  res.json(updated);
});

knowledgeRouter.patch("/:id/toggle", async (req, res) => {
  const existing = await prisma.knowledgeDocument.findUnique({ where: { id: req.params.id } });
  if (!existing) throw new AppError("Documento não encontrado", 404);

  const updated = await prisma.knowledgeDocument.update({ where: { id: existing.id }, data: { active: !existing.active } });
  await logAudit(req.user!.sub, "toggle", "KnowledgeDocument", updated.id, { active: updated.active });
  res.json(updated);
});

knowledgeRouter.delete("/:id", async (req, res) => {
  await prisma.knowledgeDocument.delete({ where: { id: req.params.id } });
  await logAudit(req.user!.sub, "delete", "KnowledgeDocument", req.params.id);
  res.status(204).send();
});
