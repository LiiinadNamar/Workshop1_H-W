import { Router } from "express";
import type { Prisma } from "@prisma/client";
import { prisma } from "../prisma.js";
import { loadUser, requireAuth } from "../middleware/loadUser.js";

export const roomsRouter = Router();
roomsRouter.use(loadUser, requireAuth);

function isOwner(room: { ownerId: string }, userId: string) {
  return room.ownerId === userId;
}

async function isRoomAdmin(roomId: string, userId: string, ownerId: string) {
  if (ownerId === userId) return true;
  const m = await prisma.roomMembership.findUnique({
    where: { roomId_userId: { roomId, userId } },
  });
  return m?.role === "admin";
}

roomsRouter.post("/", async (req, res) => {
  const { name, description, visibility } = req.body ?? {};
  if (typeof name !== "string" || !name.trim()) {
    res.status(400).json({ error: "name required" });
    return;
  }
  const vis = visibility === "private" ? "private" : "public";
  const uid = req.user!.id;
  try {
    const room = await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      const r = await tx.room.create({
        data: {
          name: name.trim(),
          description: typeof description === "string" ? description : "",
          visibility: vis,
          ownerId: uid,
        },
      });
      await tx.roomMembership.create({
        data: { roomId: r.id, userId: uid, role: "admin" },
      });
      return r;
    });
    res.status(201).json({ room });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : "";
    if (msg.includes("Unique constraint")) {
      res.status(409).json({ error: "Room name already taken" });
      return;
    }
    throw e;
  }
});

roomsRouter.get("/public", async (req, res) => {
  const q = typeof req.query.q === "string" ? req.query.q.trim() : "";
  const rooms = await prisma.room.findMany({
    where: {
      visibility: "public",
      ...(q
        ? {
            OR: [
              { name: { contains: q, mode: "insensitive" } },
              { description: { contains: q, mode: "insensitive" } },
            ],
          }
        : {}),
    },
    include: {
      _count: { select: { memberships: true } },
    },
  });
  res.json({
    rooms: rooms.map((r) => ({
      id: r.id,
      name: r.name,
      description: r.description,
      memberCount: r._count.memberships,
    })),
  });
});

roomsRouter.get("/mine", async (req, res) => {
  const uid = req.user!.id;
  const memberships = await prisma.roomMembership.findMany({
    where: { userId: uid },
    include: { room: true },
  });
  res.json({
    rooms: memberships.map((m: (typeof memberships)[number]) => ({
      ...m.room,
      role: m.room.ownerId === uid ? "owner" : m.role,
    })),
  });
});

roomsRouter.get("/:roomId", async (req, res) => {
  const room = await prisma.room.findUnique({
    where: { id: req.params.roomId },
    include: {
      memberships: { include: { user: { select: { id: true, username: true } } } },
      bans: { include: { bannedBy: { select: { id: true, username: true } } } },
    },
  });
  if (!room) {
    res.status(404).json({ error: "Not found" });
    return;
  }
  const uid = req.user!.id;
  const member = room.memberships.some((m: (typeof room.memberships)[number]) => m.userId === uid);
  const banned = await prisma.roomBan.findUnique({
    where: { roomId_userId: { roomId: room.id, userId: uid } },
  });
  if (!member || banned) {
    res.status(403).json({ error: "No access" });
    return;
  }
  const admin = await isRoomAdmin(room.id, uid, room.ownerId);
  res.json({
    room: {
      id: room.id,
      name: room.name,
      description: room.description,
      visibility: room.visibility,
      ownerId: room.ownerId,
      iAmOwner: isOwner(room, uid),
      iAmAdmin: admin,
      members: room.memberships.map((m: (typeof room.memberships)[number]) => ({
        userId: m.userId,
        username: m.user.username,
        role: room.ownerId === m.userId ? "owner" : m.role,
      })),
      bans: admin
        ? room.bans.map((b: (typeof room.bans)[number]) => ({
            userId: b.userId,
            bannedById: b.bannedById,
            bannedByUsername: b.bannedBy.username,
            createdAt: b.createdAt,
          }))
        : undefined,
    },
  });
});

roomsRouter.post("/:roomId/join", async (req, res) => {
  const roomId = req.params.roomId;
  const uid = req.user!.id;
  const room = await prisma.room.findUnique({ where: { id: roomId } });
  if (!room) {
    res.status(404).json({ error: "Not found" });
    return;
  }
  const ban = await prisma.roomBan.findUnique({
    where: { roomId_userId: { roomId, userId: uid } },
  });
  if (ban) {
    res.status(403).json({ error: "Banned from room" });
    return;
  }
  if (room.visibility === "private") {
    const inv = await prisma.roomInvitation.findFirst({
      where: { roomId, inviteeId: uid, status: "pending" },
    });
    if (!inv) {
      res.status(403).json({ error: "Private room — invitation required" });
      return;
    }
  }
  await prisma.roomMembership.upsert({
    where: { roomId_userId: { roomId, userId: uid } },
    create: { roomId, userId: uid, role: "member" },
    update: {},
  });
  res.json({ ok: true });
});

roomsRouter.post("/:roomId/leave", async (req, res) => {
  const roomId = req.params.roomId;
  const uid = req.user!.id;
  const room = await prisma.room.findUnique({ where: { id: roomId } });
  if (!room) {
    res.status(404).json({ error: "Not found" });
    return;
  }
  if (room.ownerId === uid) {
    res.status(400).json({ error: "Owner cannot leave; delete the room instead" });
    return;
  }
  await prisma.roomMembership.deleteMany({ where: { roomId, userId: uid } });
  res.json({ ok: true });
});

roomsRouter.delete("/:roomId", async (req, res) => {
  const roomId = req.params.roomId;
  const uid = req.user!.id;
  const room = await prisma.room.findUnique({
    where: { id: roomId },
    include: { messages: { include: { attachments: true } } },
  });
  if (!room || room.ownerId !== uid) {
    res.status(403).json({ error: "Forbidden" });
    return;
  }
  const fs = await import("node:fs/promises");
  const path = await import("node:path");
  const uploadDir = process.env.UPLOAD_DIR || "./uploads";
  await prisma.$transaction([prisma.room.delete({ where: { id: roomId } })]);
  for (const msg of room.messages) {
    for (const a of msg.attachments) {
      try {
        await fs.unlink(path.join(uploadDir, a.storedPath));
      } catch {
        /* ignore */
      }
    }
  }
  res.json({ ok: true });
});

roomsRouter.post("/:roomId/invite", async (req, res) => {
  const roomId = req.params.roomId;
  const { username, message } = req.body ?? {};
  if (typeof username !== "string") {
    res.status(400).json({ error: "username required" });
    return;
  }
  const room = await prisma.room.findUnique({ where: { id: roomId } });
  if (!room || room.visibility !== "private") {
    res.status(400).json({ error: "Invites only for private rooms" });
    return;
  }
  const uid = req.user!.id;
  if (!(await isRoomAdmin(roomId, uid, room.ownerId))) {
    res.status(403).json({ error: "Forbidden" });
    return;
  }
  const invitee = await prisma.user.findUnique({ where: { username: username.trim() } });
  if (!invitee) {
    res.status(404).json({ error: "User not found" });
    return;
  }
  await prisma.roomInvitation.create({
    data: {
      roomId,
      inviterId: uid,
      inviteeId: invitee.id,
      message: typeof message === "string" ? message : null,
    },
  });
  res.status(201).json({ ok: true });
});

roomsRouter.get("/invitations/incoming", async (req, res) => {
  const uid = req.user!.id;
  const list = await prisma.roomInvitation.findMany({
    where: { inviteeId: uid, status: "pending" },
    include: { room: true, inviter: { select: { username: true, id: true } } },
  });
  res.json({ invitations: list });
});

roomsRouter.post("/invitations/:id/accept", async (req, res) => {
  const uid = req.user!.id;
  const inv = await prisma.roomInvitation.findUnique({ where: { id: req.params.id } });
  if (!inv || inv.inviteeId !== uid) {
    res.status(404).json({ error: "Not found" });
    return;
  }
  const ban = await prisma.roomBan.findUnique({
    where: { roomId_userId: { roomId: inv.roomId, userId: uid } },
  });
  if (ban) {
    res.status(403).json({ error: "Banned from room" });
    return;
  }
  await prisma.$transaction([
    prisma.roomInvitation.update({
      where: { id: inv.id },
      data: { status: "accepted" },
    }),
    prisma.roomMembership.upsert({
      where: { roomId_userId: { roomId: inv.roomId, userId: uid } },
      create: { roomId: inv.roomId, userId: uid, role: "member" },
      update: {},
    }),
  ]);
  res.json({ ok: true });
});

roomsRouter.post("/:roomId/ban", async (req, res) => {
  const roomId = req.params.roomId;
  const { userId: targetId } = req.body ?? {};
  if (typeof targetId !== "string") {
    res.status(400).json({ error: "userId required" });
    return;
  }
  const room = await prisma.room.findUnique({ where: { id: roomId } });
  if (!room) {
    res.status(404).json({ error: "Not found" });
    return;
  }
  const uid = req.user!.id;
  if (!(await isRoomAdmin(roomId, uid, room.ownerId))) {
    res.status(403).json({ error: "Forbidden" });
    return;
  }
  if (targetId === room.ownerId) {
    res.status(400).json({ error: "Cannot ban owner" });
    return;
  }
  await prisma.$transaction([
    prisma.roomBan.upsert({
      where: { roomId_userId: { roomId, userId: targetId } },
      create: { roomId, userId: targetId, bannedById: uid },
      update: { bannedById: uid },
    }),
    prisma.roomMembership.deleteMany({ where: { roomId, userId: targetId } }),
  ]);
  res.json({ ok: true });
});

roomsRouter.delete("/:roomId/ban/:userId", async (req, res) => {
  const { roomId, userId: targetId } = req.params;
  const room = await prisma.room.findUnique({ where: { id: roomId } });
  if (!room) {
    res.status(404).json({ error: "Not found" });
    return;
  }
  const uid = req.user!.id;
  if (!(await isRoomAdmin(roomId, uid, room.ownerId))) {
    res.status(403).json({ error: "Forbidden" });
    return;
  }
  await prisma.roomBan.deleteMany({ where: { roomId, userId: targetId } });
  res.json({ ok: true });
});

roomsRouter.post("/:roomId/remove-member", async (req, res) => {
  const roomId = req.params.roomId;
  const { userId: targetId } = req.body ?? {};
  if (typeof targetId !== "string") {
    res.status(400).json({ error: "userId required" });
    return;
  }
  const room = await prisma.room.findUnique({ where: { id: roomId } });
  if (!room) {
    res.status(404).json({ error: "Not found" });
    return;
  }
  const uid = req.user!.id;
  if (!(await isRoomAdmin(roomId, uid, room.ownerId))) {
    res.status(403).json({ error: "Forbidden" });
    return;
  }
  if (targetId === room.ownerId) {
    res.status(400).json({ error: "Cannot remove owner" });
    return;
  }
  await prisma.$transaction([
    prisma.roomBan.upsert({
      where: { roomId_userId: { roomId, userId: targetId } },
      create: { roomId, userId: targetId, bannedById: uid },
      update: { bannedById: uid },
    }),
    prisma.roomMembership.deleteMany({ where: { roomId, userId: targetId } }),
  ]);
  res.json({ ok: true });
});

roomsRouter.post("/:roomId/admins", async (req, res) => {
  const roomId = req.params.roomId;
  const { userId: targetId, promote } = req.body ?? {};
  if (typeof targetId !== "string" || typeof promote !== "boolean") {
    res.status(400).json({ error: "userId and promote boolean required" });
    return;
  }
  const room = await prisma.room.findUnique({ where: { id: roomId } });
  if (!room) {
    res.status(404).json({ error: "Not found" });
    return;
  }
  const uid = req.user!.id;
  if (!(await isRoomAdmin(roomId, uid, room.ownerId))) {
    res.status(403).json({ error: "Forbidden" });
    return;
  }
  if (targetId === room.ownerId && !promote) {
    res.status(400).json({ error: "Cannot demote owner" });
    return;
  }
  const m = await prisma.roomMembership.findUnique({
    where: { roomId_userId: { roomId, userId: targetId } },
  });
  if (!m) {
    res.status(404).json({ error: "Not a member" });
    return;
  }
  await prisma.roomMembership.update({
    where: { roomId_userId: { roomId, userId: targetId } },
    data: { role: promote ? "admin" : "member" },
  });
  res.json({ ok: true });
});
