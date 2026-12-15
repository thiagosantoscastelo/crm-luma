-- Etapa do funil que dispara a conversao de plano contratado (ex.: Cliente Ativo)
ALTER TABLE "meta_integration" ADD COLUMN "contracted_stage_id" TEXT;
