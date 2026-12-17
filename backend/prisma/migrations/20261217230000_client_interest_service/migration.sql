-- Plano/servico de interesse do lead (marcado pela IA na conversa ou pela equipe). So adiciona colunas opcionais.
ALTER TABLE "clients" ADD COLUMN "interest_service_id" TEXT;
ALTER TABLE "clients" ADD COLUMN "interest_service_at" TIMESTAMP(3);
ALTER TABLE "clients" ADD COLUMN "interest_service_source" TEXT;

CREATE INDEX "clients_interest_service_id_idx" ON "clients"("interest_service_id");

ALTER TABLE "clients" ADD CONSTRAINT "clients_interest_service_id_fkey" FOREIGN KEY ("interest_service_id") REFERENCES "services"("id") ON DELETE SET NULL ON UPDATE CASCADE;
