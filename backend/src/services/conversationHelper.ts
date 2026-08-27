import { prisma } from "../config/prisma";

// Retorna a conversa aberta/pendente do cliente; se não houver, reabre a mais recente
// (mesmo RESOLVIDA) em vez de criar uma nova — criar uma nova aqui reseta aiEnabled,
// assignedUserId e fragmenta o histórico toda vez que o cliente volta a falar depois de
// uma conversa marcada como resolvida (ex: depois de um follow-up). `wasCreated` distingue
// esse caso de um cliente genuinamente novo, sem nenhuma conversa anterior.
export async function findOrCreateOpenConversation(
  clientId: string,
  whatsappNumber: string,
  instanceId?: string | null
) {
  const open = await prisma.conversation.findFirst({
    where: { clientId, status: { in: ["ABERTA", "PENDENTE"] } },
    orderBy: { createdAt: "desc" },
  });
  if (open) return { conversation: open, wasCreated: false };

  const mostRecent = await prisma.conversation.findFirst({ where: { clientId }, orderBy: { createdAt: "desc" } });
  if (mostRecent) {
    const reopened = await prisma.conversation.update({ where: { id: mostRecent.id }, data: { status: "ABERTA" } });
    return { conversation: reopened, wasCreated: false };
  }

  const created = await prisma.conversation.create({
    data: { clientId, whatsappNumber, status: "ABERTA", instanceId: instanceId ?? undefined },
  });
  return { conversation: created, wasCreated: true };
}
