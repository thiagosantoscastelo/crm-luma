-- gpt-image-1 foi descontinuado pela OpenAI
ALTER TABLE "social_agent_settings" ALTER COLUMN "image_model" SET DEFAULT 'gpt-image-2';
UPDATE "social_agent_settings" SET "image_model" = 'gpt-image-2' WHERE "image_model" = 'gpt-image-1';
