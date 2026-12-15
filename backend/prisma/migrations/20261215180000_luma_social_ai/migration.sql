-- CreateEnum
CREATE TYPE "SocialNetwork" AS ENUM ('INSTAGRAM', 'FACEBOOK');

-- CreateEnum
CREATE TYPE "SocialPostStatus" AS ENUM ('PLANNED', 'GENERATING', 'PENDING_APPROVAL', 'CHANGES_REQUESTED', 'APPROVED', 'PUBLISHING', 'PUBLISHED', 'PARTIALLY_PUBLISHED', 'FAILED', 'REJECTED', 'CANCELED');

-- CreateEnum
CREATE TYPE "SocialFormat" AS ENUM ('FEED_4_5', 'FEED_1_1', 'CAROUSEL', 'REELS', 'STORY');

-- CreateEnum
CREATE TYPE "SocialSegment" AS ENUM ('FUNERAL', 'PET', 'INSTITUCIONAL');

-- CreateEnum
CREATE TYPE "SocialPublicationStatus" AS ENUM ('PENDING', 'PUBLISHING', 'PUBLISHED', 'FAILED', 'SKIPPED');

-- CreateTable
CREATE TABLE "social_agent_settings" (
    "id" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "ai_settings_id" TEXT,
    "image_model" TEXT NOT NULL DEFAULT 'gpt-image-1',
    "timezone" TEXT NOT NULL DEFAULT 'America/Sao_Paulo',
    "daily_run_hour" INTEGER NOT NULL DEFAULT 6,
    "lead_days" INTEGER NOT NULL DEFAULT 1,
    "planning_days" INTEGER NOT NULL DEFAULT 7,
    "default_networks" TEXT[] DEFAULT ARRAY['INSTAGRAM']::TEXT[],
    "enabled_formats" TEXT[] DEFAULT ARRAY['FEED_4_5', 'FEED_1_1', 'CAROUSEL', 'REELS']::TEXT[],
    "brand_guidelines" TEXT NOT NULL DEFAULT '',
    "forbidden_topics" TEXT NOT NULL DEFAULT '',
    "primary_color" TEXT NOT NULL DEFAULT '#123E3B',
    "secondary_color" TEXT NOT NULL DEFAULT '#C9A24B',
    "background_color" TEXT NOT NULL DEFAULT '#F2F8F5',
    "font_family" TEXT NOT NULL DEFAULT 'Sora',
    "logo_url" TEXT,
    "approver_phone" TEXT,
    "notify_whatsapp" BOOLEAN NOT NULL DEFAULT true,
    "max_offers_per_week" INTEGER NOT NULL DEFAULT 1,
    "web_research_enabled" BOOLEAN NOT NULL DEFAULT true,
    "last_daily_run_at" TIMESTAMP(3),
    "last_daily_run_status" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "social_agent_settings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "social_accounts" (
    "id" TEXT NOT NULL,
    "network" "SocialNetwork" NOT NULL,
    "label" TEXT NOT NULL,
    "external_id" TEXT NOT NULL,
    "page_id" TEXT,
    "username" TEXT,
    "access_token_encrypted" TEXT NOT NULL,
    "token_expires_at" TIMESTAMP(3),
    "scopes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "capabilities" JSONB NOT NULL DEFAULT '{}',
    "active" BOOLEAN NOT NULL DEFAULT true,
    "last_check_at" TIMESTAMP(3),
    "last_check_ok" BOOLEAN,
    "last_check_message" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "social_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "social_posts" (
    "id" TEXT NOT NULL,
    "planned_date" DATE NOT NULL,
    "scheduled_at" TIMESTAMP(3),
    "status" "SocialPostStatus" NOT NULL DEFAULT 'PLANNED',
    "version" INTEGER NOT NULL DEFAULT 0,
    "segment" "SocialSegment" NOT NULL,
    "pillar" TEXT NOT NULL,
    "format" "SocialFormat" NOT NULL,
    "networks" "SocialNetwork"[] DEFAULT ARRAY['INSTAGRAM']::"SocialNetwork"[],
    "topic" TEXT NOT NULL,
    "angle" TEXT,
    "title" TEXT,
    "caption" TEXT,
    "cta" TEXT,
    "hashtags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "overlayTexts" JSONB NOT NULL DEFAULT '[]',
    "visual_brief" TEXT,
    "video_script" TEXT,
    "rationale" TEXT,
    "research_refs" JSONB NOT NULL DEFAULT '[]',
    "review_notes" JSONB NOT NULL DEFAULT '[]',
    "pending_feedback" TEXT,
    "approved_by_id" TEXT,
    "approved_at" TIMESTAMP(3),
    "approved_version" INTEGER,
    "rejected_reason" TEXT,
    "last_error" TEXT,
    "notified_at" TIMESTAMP(3),
    "content_hash" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "social_posts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "social_post_media" (
    "id" TEXT NOT NULL,
    "post_id" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,
    "kind" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "mime_type" TEXT NOT NULL,
    "width" INTEGER,
    "height" INTEGER,
    "source" TEXT NOT NULL DEFAULT 'AI',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "social_post_media_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "social_post_revisions" (
    "id" TEXT NOT NULL,
    "post_id" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "action" TEXT NOT NULL,
    "user_id" TEXT,
    "note" TEXT,
    "snapshot" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "social_post_revisions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "social_publications" (
    "id" TEXT NOT NULL,
    "post_id" TEXT NOT NULL,
    "account_id" TEXT NOT NULL,
    "network" "SocialNetwork" NOT NULL,
    "post_version" INTEGER NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "status" "SocialPublicationStatus" NOT NULL DEFAULT 'PENDING',
    "container_id" TEXT,
    "external_id" TEXT,
    "permalink" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "last_error" TEXT,
    "published_at" TIMESTAMP(3),
    "insights" JSONB,
    "insights_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "social_publications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "social_research_runs" (
    "id" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "summary" TEXT,
    "items" JSONB NOT NULL DEFAULT '[]',
    "error" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "social_research_runs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "social_accounts_network_external_id_key" ON "social_accounts"("network", "external_id");

-- CreateIndex
CREATE INDEX "social_posts_planned_date_idx" ON "social_posts"("planned_date");

-- CreateIndex
CREATE INDEX "social_posts_status_idx" ON "social_posts"("status");

-- CreateIndex
CREATE INDEX "social_post_media_post_id_version_idx" ON "social_post_media"("post_id", "version");

-- CreateIndex
CREATE INDEX "social_post_revisions_post_id_idx" ON "social_post_revisions"("post_id");

-- CreateIndex
CREATE UNIQUE INDEX "social_publications_idempotency_key_key" ON "social_publications"("idempotency_key");

-- CreateIndex
CREATE INDEX "social_publications_post_id_idx" ON "social_publications"("post_id");

-- CreateIndex
CREATE INDEX "social_publications_status_idx" ON "social_publications"("status");

-- CreateIndex
CREATE INDEX "social_research_runs_created_at_idx" ON "social_research_runs"("created_at");

-- AddForeignKey
ALTER TABLE "social_post_media" ADD CONSTRAINT "social_post_media_post_id_fkey" FOREIGN KEY ("post_id") REFERENCES "social_posts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "social_post_revisions" ADD CONSTRAINT "social_post_revisions_post_id_fkey" FOREIGN KEY ("post_id") REFERENCES "social_posts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "social_publications" ADD CONSTRAINT "social_publications_post_id_fkey" FOREIGN KEY ("post_id") REFERENCES "social_posts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "social_publications" ADD CONSTRAINT "social_publications_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "social_accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

