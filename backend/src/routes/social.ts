import { Router } from "express";
import { prisma } from "../prisma.js";
import { loadUser, requireAuth } from "../middleware/loadUser.js";
import { orderedUserPair } from "../lib/pair.js";
import { isUserBlocked } from "../services/userBlock.js";

export const socialRouter = Router();
socialRouter.use(loadUser, requireAuth);

socialRouter.get("/friends", async (req, res) => {
  const uid = req.user!.id;
  const rows = await prisma.friendship.findMany({
    where: { OR: [{ userLowId: uid }, { userHighId: uid }] },
  });
  const ids = rows.map((r: (typeof rows)[number]) => (r.userLowId === uid ? r.userHighId : r.userLowId));
  const users = await prisma.user.findMany({
    where: { id: { in: ids } },
    select: { id: true, username: true },
  });
  res.json({ friends: users });
});

socialRouter.post("/friends/request", async (req, res) => {
  const { username, message } = req.body ?? {};
  if (typeof username !== "string") {
    res.status(400).json({ error: "username required" });
    return;
  }
  const uid = req.user!.id;
  const target = await prisma.user.findUnique({ where: { username: username.trim() } });
  if (!target) {
    res.status(404).json({ error: "User not found" });
    return;
  }
  if (target.id === uid) {
    res.status(400).json({ error: "Cannot add yourself" });
    return;
  }
  if (await isUserBlocked(uid, target.id)) {
    res.status(403).json({ error: "Blocked" });
    return;
  }
  const [low, high] = orderedUserPair(uid, target.id);
  const existing = await prisma.friendship.findUnique({
    where: { userLowId_userHighId: { userLowId: low, userHighId: high } },
  });
  if (existing) {
    res.status(409).json({ error: "Already friends" });
    return;
  }
  const pending = await prisma.friendRequest.findFirst({
    where: {
      fromId: uid,
      toId: target.id,
      status: "pending",
    },
  });
  if (pending) {
    res.status(409).json({ error: "Request already sent" });
    return;
  }
  const reqRow = await prisma.friendRequest.create({
    data: {
      fromId: uid,
      toId: target.id,
      message: typeof message === "string" ? message : null,
    },
  });
  res.status(201).json({ request: reqRow });
});

socialRouter.get("/friends/requests/incoming", async (req, res) => {
  const uid = req.user!.id;
  const list = await prisma.friendRequest.findMany({
    where: { toId: uid, status: "pending" },
    include: { fromUser: { select: { id: true, username: true } } },
  });
  res.json({ requests: list });
});

socialRouter.post("/friends/requests/:id/accept", async (req, res) => {
  const uid = req.user!.id;
  const fr = await prisma.friendRequest.findUnique({ where: { id: req.params.id } });
  if (!fr || fr.toId !== uid || fr.status !== "pending") {
    res.status(404).json({ error: "Not found" });
    return;
  }
  if (await isUserBlocked(fr.fromId, fr.toId)) {
    res.status(403).json({ error: "Blocked" });
    return;
  }
  const [low, high] = orderedUserPair(fr.fromId, fr.toId);
  await prisma.$transaction([
    prisma.friendRequest.update({
      where: { id: fr.id },
      data: { status: "accepted" },
    }),
    prisma.friendship.create({
      data: { userLowId: low, userHighId: high },
    }),
  ]);
  res.json({ ok: true });
});

socialRouter.post("/friends/requests/:id/decline", async (req, res) => {
  const uid = req.user!.id;
  const fr = await prisma.friendRequest.findUnique({ where: { id: req.params.id } });
  if (!fr || fr.toId !== uid) {
    res.status(404).json({ error: "Not found" });
    return;
  }
  await prisma.friendRequest.update({
    where: { id: fr.id },
    data: { status: "declined" },
  });
  res.json({ ok: true });
});

socialRouter.delete("/friends/:userId", async (req, res) => {
  const uid = req.user!.id;
  const other = req.params.userId;
  const [low, high] = orderedUserPair(uid, other);
  await prisma.friendship.deleteMany({
    where: { userLowId: low, userHighId: high },
  });
  res.json({ ok: true });
});

socialRouter.post("/user-bans", async (req, res) => {
  const { userId: targetId } = req.body ?? {};
  if (typeof targetId !== "string") {
    res.status(400).json({ error: "userId required" });
    return;
  }
  const uid = req.user!.id;
  if (targetId === uid) {
    res.status(400).json({ error: "Invalid" });
    return;
  }
  const [low, high] = orderedUserPair(uid, targetId);
  await prisma.$transaction([
    prisma.userBan.upsert({
      where: { bannerId_bannedId: { bannerId: uid, bannedId: targetId } },
      create: { bannerId: uid, bannedId: targetId },
      update: {},
    }),
    prisma.friendship.deleteMany({
      where: { userLowId: low, userHighId: high },
    }),
    prisma.friendRequest.deleteMany({
      where: {
        OR: [
          { fromId: uid, toId: targetId },
          { fromId: targetId, toId: uid },
        ],
      },
    }),
  ]);
  await prisma.directThread.updateMany({
    where: { userLowId: low, userHighId: high },
    data: { frozenAt: new Date() },
  });
  res.json({ ok: true });
});

socialRouter.delete("/user-bans/:userId", async (req, res) => {
  const uid = req.user!.id;
  await prisma.userBan.deleteMany({
    where: { bannerId: uid, bannedId: req.params.userId },
  });
  const [low, high] = orderedUserPair(uid, req.params.userId);
  await prisma.directThread.updateMany({
    where: { userLowId: low, userHighId: high },
    data: { frozenAt: null },
  });
  res.json({ ok: true });
});

socialRouter.get("/direct", async (req, res) => {
  const uid = req.user!.id;
  const threads = await prisma.directThread.findMany({
    where: { OR: [{ userLowId: uid }, { userHighId: uid }] },
  });
  const out = await Promise.all(
    threads.map(async (th: (typeof threads)[number]) => {
      const otherId = th.userLowId === uid ? th.userHighId : th.userLowId;
      const u = await prisma.user.findUniqueOrThrow({
        where: { id: otherId },
        select: { id: true, username: true },
      });
      const last = await prisma.message.findFirst({
        where: { directThreadId: th.id, deletedAt: null },
        orderBy: { createdAt: "desc" },
      });
      return {
        threadId: th.id,
        other: u,
        frozen: Boolean(th.frozenAt),
        lastMessageAt: last?.createdAt ?? th.createdAt,
      };
    }),
  );
  out.sort((a, b) => b.lastMessageAt.getTime() - a.lastMessageAt.getTime());
  res.json({ threads: out });
});

socialRouter.post("/direct/open", async (req, res) => {
  const { username } = req.body ?? {};
  if (typeof username !== "string") {
    res.status(400).json({ error: "username required" });
    return;
  }
  const uid = req.user!.id;
  const friend = await prisma.user.findUnique({ where: { username: username.trim() } });
  if (!friend) {
    res.status(404).json({ error: "User not found" });
    return;
  }
  if (friend.id === uid) {
    res.status(400).json({ error: "Invalid" });
    return;
  }
  if (await isUserBlocked(uid, friend.id)) {
    res.status(403).json({ error: "Blocked" });
    return;
  }
  const [low, high] = orderedUserPair(uid, friend.id);
  const fship = await prisma.friendship.findUnique({
    where: { userLowId_userHighId: { userLowId: low, userHighId: high } },
  });
  if (!fship) {
    res.status(403).json({ error: "Must be friends to message" });
    return;
  }
  const th = await prisma.directThread.upsert({
    where: { userLowId_userHighId: { userLowId: low, userHighId: high } },
    create: { userLowId: low, userHighId: high },
    update: {},
  });
  res.json({ threadId: th.id, frozen: Boolean(th.frozenAt), other: { id: friend.id, username: friend.username } });
});
