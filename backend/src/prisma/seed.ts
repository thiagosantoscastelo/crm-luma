import bcrypt from "bcryptjs";
import { prisma } from "../config/prisma";
import { generateRandomPassword, newPasswordProblem } from "../modules/auth/passwordPolicy";

async function main() {
  const stages = [
    { name: "Novo Lead", order: 0, color: "#1B4B4A" },
    { name: "Em Contato", order: 1, color: "#2A6F6D" },
    { name: "Proposta Enviada", order: 2, color: "#C9A24B" },
    { name: "Cliente Ativo", order: 3, color: "#1B7A4C" },
    { name: "Perdido", order: 4, color: "#8A2B2B" },
  ];

  for (const stage of stages) {
    const existing = await prisma.funnelStage.findFirst({ where: { name: stage.name } });
    if (!existing) {
      await prisma.funnelStage.create({ data: stage });
    }
  }

  // Primeiro administrador. A senha vem de SEED_ADMIN_PASSWORD; sem ela, e gerada uma aleatoria
  // e mostrada uma unica vez neste log. Nunca existe senha padrao fixa.
  const adminEmail = (process.env.SEED_ADMIN_EMAIL ?? "admin@lumabeneficios.com.br").trim().toLowerCase();
  const existingAdmin = await prisma.user.findUnique({ where: { email: adminEmail } });
  if (!existingAdmin) {
    const informed = process.env.SEED_ADMIN_PASSWORD;
    if (informed) {
      const problem = newPasswordProblem(informed);
      if (problem) throw new Error(`SEED_ADMIN_PASSWORD invalida: ${problem}`);
    }
    const password = informed || generateRandomPassword();
    const passwordHash = await bcrypt.hash(password, 10);
    await prisma.user.create({
      data: {
        name: "Administrador",
        email: adminEmail,
        passwordHash,
        role: "ADMIN",
      },
    });
    if (informed) {
      console.log(`Usuario admin criado: ${adminEmail} (senha de SEED_ADMIN_PASSWORD)`);
    } else {
      console.log(`Usuario admin criado: ${adminEmail} / senha gerada: ${password}`);
      console.log("Guarde essa senha agora: ela nao aparece de novo.");
    }
  }

  console.log("Seed concluido.");
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
