import { Router } from "express";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import { prisma } from "../../config/prisma";
import { env } from "../../config/env";
import { AppError } from "../../middlewares/errorHandler";
import { authenticate } from "../../middlewares/auth";
import { logAudit } from "../../services/auditLog";
import { logger } from "../../config/logger";
import { passwordFingerprint } from "../mcp/oauthTokens";
import { isLegacyDefaultPassword, newPasswordProblem } from "./passwordPolicy";

export const authRouter = Router();

const loginRateLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Muitas tentativas de login. Tente novamente em alguns minutos." },
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

interface AccessTokenPayload {
  sub: string;
  email: string;
  role: string;
  pwc?: boolean;
}

interface RefreshTokenPayload {
  sub: string;
  type: "refresh";
  // "impressao digital" da senha: trocar a senha invalida todos os refresh tokens antigos
  pf: string;
  pwc?: boolean;
}

type TokenUser = { id: string; email: string; role: string; passwordHash: string };

function signAccessToken(user: TokenUser, mustChangePassword: boolean): string {
  const payload: AccessTokenPayload = { sub: user.id, email: user.email, role: user.role };
  if (mustChangePassword) payload.pwc = true;
  return jwt.sign(payload, env.jwtSecret, {
    expiresIn: env.jwtExpiresIn,
  } as jwt.SignOptions);
}

function signRefreshToken(user: TokenUser, mustChangePassword: boolean): string {
  const payload: RefreshTokenPayload = { sub: user.id, type: "refresh", pf: passwordFingerprint(user.passwordHash) };
  if (mustChangePassword) payload.pwc = true;
  return jwt.sign(payload, env.jwtSecret, {
    expiresIn: env.jwtRefreshExpiresIn,
  } as jwt.SignOptions);
}

function issueTokens(user: TokenUser, mustChangePassword: boolean) {
  return {
    token: signAccessToken(user, mustChangePassword),
    refreshToken: signRefreshToken(user, mustChangePassword),
  };
}

authRouter.post("/login", loginRateLimit, async (req, res) => {
  const { email, password } = loginSchema.parse(req.body);

  const user = await prisma.user.findUnique({ where: { email } });
  if (!user || !user.active) {
    throw new AppError("Credenciais invalidas", 401);
  }

  const validPassword = await bcrypt.compare(password, user.passwordHash);
  if (!validPassword) {
    throw new AppError("Credenciais invalidas", 401);
  }

  // Quem ainda usa a senha padrao publicada entra, mas so consegue trocar a senha.
  const mustChangePassword = isLegacyDefaultPassword(password);
  if (mustChangePassword) logger.warn({ userId: user.id }, "Login com a senha padrao: troca de senha exigida");
  await logAudit(user.id, "login", "User", user.id, mustChangePassword ? { defaultPassword: true } : undefined);

  res.json({
    ...issueTokens(user, mustChangePassword),
    user: {
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
      mustChangePassword,
    },
  });
});

const refreshSchema = z.object({ refreshToken: z.string().min(1) });

authRouter.post("/refresh", async (req, res) => {
  const { refreshToken } = refreshSchema.parse(req.body);

  let payload: RefreshTokenPayload;
  try {
    payload = jwt.verify(refreshToken, env.jwtSecret) as RefreshTokenPayload;
  } catch {
    throw new AppError("Refresh token invalido ou expirado", 401);
  }
  if (payload.type !== "refresh") {
    throw new AppError("Token invalido", 401);
  }

  const user = await prisma.user.findUnique({ where: { id: payload.sub } });
  if (!user || !user.active) {
    throw new AppError("Usuario nao encontrado ou inativo", 401);
  }
  // Tokens emitidos antes da ultima troca de senha (ou antes desta versao) nao valem mais.
  if (typeof payload.pf !== "string" || payload.pf !== passwordFingerprint(user.passwordHash)) {
    throw new AppError("Sessao encerrada. Entre de novo.", 401);
  }

  res.json(issueTokens(user, payload.pwc === true));
});

authRouter.get("/me", authenticate, async (req, res) => {
  const user = await prisma.user.findUnique({ where: { id: req.user!.sub } });
  if (!user) throw new AppError("Usuario nao encontrado", 404);

  res.json({
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    active: user.active,
    mustChangePassword: req.user!.pwc === true,
  });
});

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1),
  newPassword: z.string().min(1),
});

// Qualquer usuario logado troca a propria senha. Unica rota liberada enquanto a senha padrao estiver em uso.
authRouter.post("/change-password", loginRateLimit, authenticate, async (req, res) => {
  const { currentPassword, newPassword } = changePasswordSchema.parse(req.body);

  const user = await prisma.user.findUnique({ where: { id: req.user!.sub } });
  if (!user || !user.active) throw new AppError("Usuario nao encontrado ou inativo", 401);

  if (!(await bcrypt.compare(currentPassword, user.passwordHash))) {
    throw new AppError("Senha atual incorreta", 400);
  }
  const problem = newPasswordProblem(newPassword);
  if (problem) throw new AppError(problem, 400);
  if (newPassword === currentPassword) throw new AppError("A nova senha precisa ser diferente da atual", 400);

  const updated = await prisma.user.update({
    where: { id: user.id },
    data: { passwordHash: await bcrypt.hash(newPassword, 10) },
  });
  await logAudit(user.id, "change_password", "User", user.id);

  res.json({
    ...issueTokens(updated, false),
    user: { id: updated.id, name: updated.name, email: updated.email, role: updated.role, mustChangePassword: false },
  });
});
