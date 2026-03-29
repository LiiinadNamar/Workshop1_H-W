import type { NextFunction, Request, Response } from "express";
import { prisma } from "../prisma.js";
import { hashToken } from "../lib/tokens.js";

export type AuthedUser = { id: string; email: string; username: string };

declare global {
  namespace Express {
    interface Request {
      user?: AuthedUser | null;
    }
  }
}

export async function loadUser(req: Request, _res: Response, next: NextFunction) {
  req.user = null;
  const raw = req.cookies?.worsh_session as string | undefined;
  if (!raw) return next();
  const tokenHash = hashToken(raw);
  const session = await prisma.session.findFirst({
    where: { tokenHash, expiresAt: { gt: new Date() } },
    include: { user: true },
  });
  if (!session) return next();
  req.user = {
    id: session.user.id,
    email: session.user.email,
    username: session.user.username,
  };
  next();
}

export function requireAuth(req: Request, res: Response, next: NextFunction) {
  if (!req.user) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  next();
}
