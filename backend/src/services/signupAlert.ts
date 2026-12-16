// Aviso por WhatsApp para o dono do CRM sempre que um cliente adere a um plano.
// Liga com a variavel SIGNUP_ALERT_PHONE. Nunca derruba a requisicao: falhas so vao para o log.
import { env } from "../config/env";
import { logger } from "../config/logger";
import { sendTextMessage } from "./evolution";
import { resolveInstanceByPurpose } from "./whatsappInstances";
import { buildSignupAlertText, isNewSignup, SubscriptionStatusSnapshot } from "./signupAlertMessage";

interface SubscriptionWithDetails extends SubscriptionStatusSnapshot {
  value: { toString(): string } | number;
  client: { name: string; phone: string };
  service: { name: string };
}

export function notifyPlanSignup(before: SubscriptionStatusSnapshot | null, after: SubscriptionWithDetails): void {
  if (env.signupAlertPhones.length === 0 || !isNewSignup(before, after)) return;

  const text = buildSignupAlertText({
    clientName: after.client.name,
    clientPhone: after.client.phone,
    planName: after.service.name,
    value: after.value,
    activatedOnUpdate: before !== null,
  });

  void (async () => {
    const instance = await resolveInstanceByPurpose("ATENDIMENTO");
    if (!instance) {
      logger.warn("Aviso de adesao: nenhuma instancia de WhatsApp configurada");
      return;
    }
    for (const phone of env.signupAlertPhones) {
      const result = await sendTextMessage(instance, phone, text);
      if (!result.success) logger.warn({ phone, error: result.errorMessage }, "Aviso de adesao nao enviado");
    }
  })().catch((err) => logger.error({ err }, "Falha no aviso de adesao"));
}
