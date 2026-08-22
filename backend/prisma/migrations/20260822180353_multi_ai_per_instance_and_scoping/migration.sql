-- AlterTable
ALTER TABLE "ai_settings" ADD COLUMN     "name" TEXT NOT NULL DEFAULT 'IA',
ADD COLUMN     "whatsapp_instance_id" TEXT;

-- AlterTable
ALTER TABLE "conversations" ADD COLUMN     "instance_id" TEXT;

-- CreateTable
CREATE TABLE "knowledge_document_ai" (
    "knowledge_document_id" TEXT NOT NULL,
    "ai_settings_id" TEXT NOT NULL,

    CONSTRAINT "knowledge_document_ai_pkey" PRIMARY KEY ("knowledge_document_id","ai_settings_id")
);

-- CreateTable
CREATE TABLE "ai_sendable_file_ai" (
    "ai_sendable_file_id" TEXT NOT NULL,
    "ai_settings_id" TEXT NOT NULL,

    CONSTRAINT "ai_sendable_file_ai_pkey" PRIMARY KEY ("ai_sendable_file_id","ai_settings_id")
);

-- CreateIndex
CREATE INDEX "ai_settings_whatsapp_instance_id_idx" ON "ai_settings"("whatsapp_instance_id");

-- CreateIndex
CREATE INDEX "conversations_instance_id_idx" ON "conversations"("instance_id");

-- AddForeignKey
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_instance_id_fkey" FOREIGN KEY ("instance_id") REFERENCES "whatsapp_instances"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_settings" ADD CONSTRAINT "ai_settings_whatsapp_instance_id_fkey" FOREIGN KEY ("whatsapp_instance_id") REFERENCES "whatsapp_instances"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "knowledge_document_ai" ADD CONSTRAINT "knowledge_document_ai_knowledge_document_id_fkey" FOREIGN KEY ("knowledge_document_id") REFERENCES "knowledge_documents"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "knowledge_document_ai" ADD CONSTRAINT "knowledge_document_ai_ai_settings_id_fkey" FOREIGN KEY ("ai_settings_id") REFERENCES "ai_settings"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_sendable_file_ai" ADD CONSTRAINT "ai_sendable_file_ai_ai_sendable_file_id_fkey" FOREIGN KEY ("ai_sendable_file_id") REFERENCES "ai_sendable_files"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_sendable_file_ai" ADD CONSTRAINT "ai_sendable_file_ai_ai_settings_id_fkey" FOREIGN KEY ("ai_settings_id") REFERENCES "ai_settings"("id") ON DELETE CASCADE ON UPDATE CASCADE;
