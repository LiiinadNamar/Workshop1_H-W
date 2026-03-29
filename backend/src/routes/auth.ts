import { Router } from "express";
import { prisma } from "../prisma.js";
import { hashPassword, verifyPassword } from "../lib/password.js";
import { hashToken, newSessionToken, newResetToken } from "../lib/tokens.js";
import { loadUser, requireAuth } from "../middleware/loadUser.js";

const SESSION_MS = 365 * 24 * 60 * 60 * 1000;

function setSessionCookie(res: import("express").Response, rawToken: string) {
  res.cookie("worsh_session", rawToken, {
    httpOnly: true,
    sameSite: "lax",
    maxAge: SESSION_MS,
    path: "/",
  });
}

export const authRouter = Router();

authRouter.post("/register", async (req, res) => {
  const { email, password, username } = req.body ?? {};
  if (typeof email !== "string" || typeof password !== "string" || typeof username !== "string") {
    res.status(400).json({ error: "email, password, username required" });
    return;
  }
  const u = username.trim();
  const em = email.trim().toLowerCase();
  if (u.length < 2 || u.length > 32) {
    res.status(400).json({ error: "username length 2-32" });
    return;
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(em)) {
    res.status(400).json({ error: "invalid email" });
    return;
  }
  if (password.length < 8) {
    res.status(400).json({ error: "password min 8 characters" });
    return;
  }
  try {
    const passwordHash = await hashPassword(password);
    const user = await prisma.user.create({
      data: { email: em, username: u, passwordHash },
      select: { id: true, email: true, username: true },
    });
    const raw = newSessionToken();
    await prisma.session.create({
      data: {
        userId: user.id,
        tokenHash: hashToken(raw),
        userAgent: req.headers["user-agent"] ?? null,
        ip: req.ip,
        expiresAt: new Date(Date.now() + SESSION_MS),
      },
    });
    setSessionCookie(res, raw);
    res.status(201).json({ user });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : "";
    if (msg.includes("Unique constraint")) {
      res.status(409).json({ error: "email or username already taken" });
      return;
    }
    throw e;
  }
});

authRouter.post("/login", async (req, res) => {
  const { email, password } = req.body ?? {};
  if (typeof email !== "string" || typeof password !== "string") {
    res.status(400).json({ error: "email and password required" });
    return;
  }
  const em = email.trim().toLowerCase();
  const user = await prisma.user.findUnique({ where: { email: em } });
  if (!user || !(await verifyPassword(password, user.passwordHash))) {
    res.status(401).json({ error: "Invalid credentials" });
    return;
  }
  const raw = newSessionToken();
  await prisma.session.create({
    data: {
      userId: user.id,
      tokenHash: hashToken(raw),
      userAgent: req.headers["user-agent"] ?? null,
      ip: req.ip,
      expiresAt: new Date(Date.now() + SESSION_MS),
    },
  });
  setSessionCookie(res, raw);
  res.json({ user: { id: user.id, email: user.email, username: user.username } });
});

authRouter.post("/logout", loadUser, async (req, res) => {
  const raw = req.cookies?.worsh_session as string | undefined;
  if (raw) {
    await prisma.session.deleteMany({ where: { tokenHash: hashToken(raw) } });
  }
  res.clearCookie("worsh_session", { path: "/" });
  res.json({ ok: true });
});

authRouter.get("/me", loadUser, (req, res) => {
  if (!req.user) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  res.json({ user: req.user });
});

authRouter.post("/password", loadUser, requireAuth, async (req, res) => {
  const { currentPassword, newPassword } = req.body ?? {};
  if (typeof currentPassword !== "string" || typeof newPassword !== "string") {
    res.status(400).json({ error: "currentPassword and newPassword required" });
    return;
  }
  if (newPassword.length < 8) {
    res.status(400).json({ error: "new password min 8 characters" });
    return;
  }
  const user = await prisma.user.findUniqueOrThrow({ where: { id: req.user!.id } });
  if (!(await verifyPassword(currentPassword, user.passwordHash))) {
    res.status(403).json({ error: "Current password incorrect" });
    return;
  }
  await prisma.user.update({
    where: { id: user.id },
    data: { passwordHash: await hashPassword(newPassword) },
  });
  res.json({ ok: true });
});

authRouter.post("/forgot-password", async (req, res) => {
  const { email } = req.body ?? {};
  if (typeof email !== "string") {
    res.status(400).json({ error: "email required" });
    return;
  }
  const em = email.trim().toLowerCase();
  const user = await prisma.user.findUnique({ where: { email: em } });
  if (!user) {
    res.json({ ok: true });
    return;
  }
  const raw = newResetToken();
  const expiresAt = new Date(Date.now() + 60 * 60 * 1000);
  await prisma.passwordResetToken.create({
    data: { userId: user.id, tokenHash: hashToken(raw), expiresAt },
  });
  console.info(`[password reset] user=${user.email} token=${raw} (use POST /api/auth/reset-password)`);
  res.json({ ok: true });
});

authRouter.post("/reset-password", async (req, res) => {
  const { token, newPassword } = req.body ?? {};
  if (typeof token !== "string" || typeof newPassword !== "string") {
    res.status(400).json({ error: "token and newPassword required" });
    return;
  }
  if (newPassword.length < 8) {
    res.status(400).json({ error: "password min 8 characters" });
    return;
  }
  const row = await prisma.passwordResetToken.findFirst({
    where: { tokenHash: hashToken(token), expiresAt: { gt: new Date() } },
  });
  if (!row) {
    res.status(400).json({ error: "Invalid or expired token" });
    return;
  }
  await prisma.$transaction([
    prisma.user.update({
      where: { id: row.userId },
      data: { passwordHash: await hashPassword(newPassword) },
    }),
    prisma.passwordResetToken.deleteMany({ where: { userId: row.userId } }),
    prisma.session.deleteMany({ where: { userId: row.userId } }),
  ]);
  res.json({ ok: true });
});
