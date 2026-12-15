-- Integracao Meta Ads: somente adicoes (nenhuma tabela ou coluna existente e removida)

-- CreateEnum
CREATE TYPE "MetaEventKind" AS ENUM ('LEAD', 'QUALIFIED_LEAD', 'PLAN_CONTRACTED', 'PAYMENT_CONFIRMED', 'PLAN_CANCELED');

-- CreateEnum
CREATE TYPE "MetaEventStatus" AS ENUM ('PENDING', 'SENT', 'FAILED', 'SKIPPED');

-- AlterTable
ALTER TABLE "clients" ADD COLUMN     "meta_opt_out" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "meta_opt_out_at" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "meta_integration" (
    "id" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "pixel_id" TEXT,
    "access_token_encrypted" TEXT,
    "test_event_code" TEXT,
    "test_mode" BOOLEAN NOT NULL DEFAULT true,
    "ad_account_id" TEXT,
    "qualified_stage_id" TEXT,
    "enabled_events" TEXT[] DEFAULT ARRAY['PLAN_CONTRACTED']::TEXT[],
    "audiences_enabled" BOOLEAN NOT NULL DEFAULT false,
    "legal_basis_note" TEXT,
    "last_test_at" TIMESTAMP(3),
    "last_test_ok" BOOLEAN,
    "last_test_message" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "meta_integration_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "meta_conversion_events" (
    "id" TEXT NOT NULL,
    "event_id" TEXT NOT NULL,
    "kind" "MetaEventKind" NOT NULL,
    "event_name" TEXT NOT NULL,
    "client_id" TEXT,
    "client_service_id" TEXT,
    "service_id" TEXT,
    "value" DECIMAL(10,2),
    "occurred_at" TIMESTAMP(3) NOT NULL,
    "status" "MetaEventStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "last_error" TEXT,
    "fbtrace_id" TEXT,
    "test_event_code" TEXT,
    "sent_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "meta_conversion_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "meta_audiences" (
    "id" TEXT NOT NULL,
    "service_id" TEXT NOT NULL,
    "audience_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "last_synced_at" TIMESTAMP(3),
    "last_sync_count" INTEGER,
    "last_sync_status" TEXT,
    "last_sync_error" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "meta_audiences_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "meta_conversion_events_event_id_key" ON "meta_conversion_events"("event_id");
CREATE INDEX "meta_conversion_events_status_idx" ON "meta_conversion_events"("status");
CREATE INDEX "meta_conversion_events_occurred_at_idx" ON "meta_conversion_events"("occurred_at");
CREATE INDEX "meta_conversion_events_client_id_idx" ON "meta_conversion_events"("client_id");
CREATE INDEX "meta_conversion_events_service_id_idx" ON "meta_conversion_events"("service_id");
CREATE UNIQUE INDEX "meta_audiences_service_id_key" ON "meta_audiences"("service_id");

-- AddForeignKey
ALTER TABLE "meta_conversion_events" ADD CONSTRAINT "meta_conversion_events_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "clients"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "meta_conversion_events" ADD CONSTRAINT "meta_conversion_events_client_service_id_fkey" FOREIGN KEY ("client_service_id") REFERENCES "client_services"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "meta_conversion_events" ADD CONSTRAINT "meta_conversion_events_service_id_fkey" FOREIGN KEY ("service_id") REFERENCES "services"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "meta_audiences" ADD CONSTRAINT "meta_audiences_service_id_fkey" FOREIGN KEY ("service_id") REFERENCES "services"("id") ON DELETE CASCADE ON UPDATE CASCADE;
