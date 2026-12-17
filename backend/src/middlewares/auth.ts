import { NextFunction, Request, Response } from "express";
import jwt from "jsonwebtoken";
import { env } from "../config/env";
import { AppError } from "./errorHandler";
import { UserRole } from "@prisma/client";

export interface AuthPayload {
  sub: string;
  email: string;
  role: UserRole;
  // true quando o login foi feito com a senha padrao antiga: so as rotas /auth ficam liberadas
  pwc?: boolean;
}

export const PASSWORD_CHANGE_REQUIRED = "Troque a senha padrao antes de continuar";

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthPayload;
    }
  }
}

export function authenticate(req: Request, _res: Response, next: NextFunction) {
  const header = req.headers.authorization;
  if (!header?.startsWith("Bearer ")) {
    throw new AppError("Token de autenticacao ausente", 401);
  }

  const token = header.slice("Bearer ".length);
  let payload: AuthPayload;
  try {
    payload = jwt.verify(token, env.jwtSecret) as AuthPayload;
  } catch {
    throw new AppError("Token invalido ou expirado", 401);
  }
  if (payload.pwc && req.baseUrl !== "/auth") {
    throw new AppError(PASSWORD_CHANGE_REQUIRED, 403);
  }
  req.user = payload;
  next();
}

export function requireRole(...roles: UserRole[]) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.user || !roles.includes(req.user.role)) {
      throw new AppError("Voce nao tem permissao para executar esta acao", 403);
    }
    next();
  };
}
