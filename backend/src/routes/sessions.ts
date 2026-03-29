import { Router } from "express";
import { prisma } from "../prisma.js";
import { hashToken } from "../lib/tokens.js";
import { loadUser, requireAuth } from "../middleware/loadUser.js";

export const sessionsRouter = Router();
sessionsRouter.use(loadUser, requireAuth);

sessionsRouter.get("/", async (req, res) => {
  const list = await prisma.session.findMany({
    where: { userId: req.user!.id, expiresAt: { gt: new Date() } },
    orderBy: { createdAt: "desc" },
    select: { id: true, userAgent: true, ip: true, createdAt: true, expiresAt: true },
  });
  const currentRaw = req.cookies?.worsh_session as string | undefined;
  const currentHash = currentRaw ? hashToken(currentRaw) : null;
  const enriched = await Promise.all(
    list.map(async (s: (typeof list)[number]) => {
      const full = await prisma.session.findUnique({ where: { id: s.id } });
      const isCurrent = full && currentHash && full.tokenHash === currentHash;
      return { ...s, isCurrent: Boolean(isCurrent) };
    }),
  );
  res.json({ sessions: enriched });
});

sessionsRouter.delete("/:id", async (req, res) => {
  const { id } = req.params;
  const s = await prisma.session.findFirst({
    where: { id, userId: req.user!.id },
  });
  if (!s) {
    res.status(404).json({ error: "Session not found" });
    return;
  }
  await prisma.session.delete({ where: { id: s.id } });
  const currentRaw = req.cookies?.worsh_session as string | undefined;
  if (currentRaw && hashToken(currentRaw) === s.tokenHash) {
    res.clearCookie("worsh_session", { path: "/" });
  }
  res.json({ ok: true });
});
