-- Estilo das imagens geradas por IA no LUMA SOCIAL AI
ALTER TABLE "social_agent_settings" ADD COLUMN "image_style" TEXT NOT NULL DEFAULT 'PROFESSIONAL';
ALTER TABLE "social_posts" ADD COLUMN "image_style" TEXT;
