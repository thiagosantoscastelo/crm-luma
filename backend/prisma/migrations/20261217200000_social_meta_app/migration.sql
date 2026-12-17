-- Credenciais do app da Meta para o botao "Conectar com Facebook"
ALTER TABLE "social_agent_settings" ADD COLUMN "meta_app_id" TEXT;
ALTER TABLE "social_agent_settings" ADD COLUMN "meta_app_secret_encrypted" TEXT;
