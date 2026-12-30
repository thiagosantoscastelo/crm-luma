-- Pagamento de boletos (contas da empresa) com integracao bancaria. So cria tabelas novas.
CREATE TABLE "bank_integrations" (
    "id" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "environment" TEXT NOT NULL DEFAULT 'SANDBOX',
    "client_id" TEXT,
    "client_secret_encrypted" TEXT,
    "certificate_encrypted" TEXT,
    "private_key_encrypted" TEXT,
    "account_number" TEXT,
    "last_test_at" TIMESTAMP(3),
    "last_test_ok" BOOLEAN,
    "last_test_message" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "bank_integrations_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "bank_integrations_provider_key" ON "bank_integrations"("provider");

CREATE TABLE "bill_payments" (
    "id" TEXT NOT NULL,
    "barcode" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'BOLETO',
    "amount" DECIMAL(12,2) NOT NULL,
    "due_date" DATE,
    "payment_date" DATE,
    "beneficiary_name" TEXT,
    "beneficiary_document" TEXT,
    "description" TEXT,
    "file_url" TEXT,
    "file_name" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PENDENTE',
    "bank_status" TEXT,
    "bank_transaction_id" TEXT,
    "bank_response" JSONB,
    "error_message" TEXT,
    "created_by_id" TEXT,
    "approved_by_id" TEXT,
    "sent_at" TIMESTAMP(3),
    "paid_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "bill_payments_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "bill_payments_status_idx" ON "bill_payments"("status");
CREATE INDEX "bill_payments_barcode_idx" ON "bill_payments"("barcode");
