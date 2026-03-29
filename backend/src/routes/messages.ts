import fs from "node:fs/promises";
import path from "node:path";
import type { Server } from "socket.io";
import { Router } from "express";
import { prisma } from "../prisma.js";
import { loadUser, requireAuth } from "../middleware/loadUser.js";
import type { Prisma } from "@prisma/client";
import { validateMessageText } from "../lib/messageLimits.js";
import { roomContextKey, dmContextKey } from "../lib/readContext.js";
import { isUserBlocked } from "../services/userBlock.js";
import { orderedUserPair } from "../lib/pair.js";

const uploadDir = () => process.env.UPLOAD_DIR || "./uploads";

function getIo(req: import("express").Request): Server {
  return req.app.get("io") as Server;
}

async function isRoomAdmin(roomId: string, userId: string, ownerId: string) {
  if (ownerId === userId) return true;
  const m = await prisma.roomMembership.findUnique({
    where: { roomId_userId: { roomId, userId } },
  });
  return m?.role === "admin";
}

export const messagesRouter = Router();
messagesRouter.use(loadUser, requireAuth);

function serializeMessage(m: {
  id: string;
  roomId: string | null;
  directThreadId: string | null;
  authorId: string | null;
  text: string;
  replyToId: string | null;
  editedAt: Date | null;
  deletedAt: Date | null;
  createdAt: Date;
  author: { username: string } | null;
  replyTo: { id: string; text: string; author: { username: string } | null } | null;
  attachments: { id: string; originalName: string; mimeType: string; size: number; comment: string | null }[];
}) {
  return {
    id: m.id,
    roomId: m.roomId,
    directThreadId: m.directThreadId,
    authorId: m.authorId,
    authorUsername: m.author?.username ?? null,
    text: m.text,
    replyToId: m.replyToId,
    replyTo: m.replyTo
      ? {
          id: m.replyTo.id,
          text: m.replyTo.text,
          authorUsername: m.replyTo.author?.username ?? null,
        }
      : null,
    editedAt: m.editedAt,
    deletedAt: m.deletedAt,
    createdAt: m.createdAt,
    attachments: m.attachments,
  };
}

messagesRouter.get("/room/:roomId", async (req, res) => {
  const { roomId } = req.params;
  const uid = req.user!.id;
  const room = await prisma.room.findUnique({ where: { id: roomId } });
  if (!room) {
    res.status(404).json({ error: "Not found" });
    return;
  }
  const member = await prisma.roomMembership.findUnique({
    where: { roomId_userId: { roomId, userId: uid } },
  });
  const banned = await prisma.roomBan.findUnique({
    where: { roomId_userId: { roomId, userId: uid } },
  });
  if (!member || banned) {
    res.status(403).json({ error: "No access" });
    return;
  }
  const limit = Math.min(Number(req.query.limit) || 50, 100);
  const cursor = typeof req.query.cursor === "string" ? req.query.cursor : undefined;
  const where = { roomId, deletedAt: null as Date | null };
  const list = await prisma.message.findMany({
    where,
    take: limit + 1,
    ...(cursor
      ? {
          skip: 1,
          cursor: { id: cursor },
        }
      : {}),
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    include: {
      author: { select: { username: true } },
      replyTo: { include: { author: { select: { username: true } } } },
      attachments: true,
    },
  });
  let nextCursor: string | null = null;
  let items = list;
  if (list.length > limit) {
    const last = list.pop();
    nextCursor = last?.id ?? null;
    items = list;
  }
  res.json({
    messages: items.reverse().map(serializeMessage),
    nextCursor,
  });
});

messagesRouter.post("/room/:roomId", async (req, res) => {
  const { roomId } = req.params;
  const uid = req.user!.id;
  const { text, replyToId, attachments } = req.body ?? {};
  const t = typeof text === "string" ? text : "";
  const err = validateMessageText(t);
  if (err) {
    res.status(400).json({ error: err });
    return;
  }
  const room = await prisma.room.findUnique({ where: { id: roomId } });
  if (!room) {
    res.status(404).json({ error: "Not found" });
    return;
  }
  const member = await prisma.roomMembership.findUnique({
    where: { roomId_userId: { roomId, userId: uid } },
  });
  const banned = await prisma.roomBan.findUnique({
    where: { roomId_userId: { roomId, userId: uid } },
  });
  if (!member || banned) {
    res.status(403).json({ error: "No access" });
    return;
  }
  const atts = Array.isArray(attachments) ? attachments : [];
  for (const a of atts) {
    if (!a?.draftPath || typeof a.draftPath !== "string") {
      res.status(400).json({ error: "Invalid attachments" });
      return;
    }
    if (!a.draftPath.startsWith(`${uid}/`)) {
      res.status(403).json({ error: "Invalid draft path" });
      return;
    }
  }
  const msg = await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
    const m = await tx.message.create({
      data: {
        roomId,
        authorId: uid,
        text: t,
        replyToId: typeof replyToId === "string" ? replyToId : undefined,
      },
    });
    for (const a of atts) {
      const full = path.join(uploadDir(), a.draftPath);
      try {
        const stat = await fs.stat(full);
        await tx.attachment.create({
          data: {
            messageId: m.id,
            storedPath: a.draftPath,
            originalName: String(a.originalName || "file"),
            mimeType: String(a.mimeType || "application/octet-stream"),
            size: stat.size,
            comment: typeof a.comment === "string" ? a.comment : null,
          },
        });
      } catch {
        /* skip missing file */
      }
    }
    return tx.message.findUniqueOrThrow({
      where: { id: m.id },
      include: {
        author: { select: { username: true } },
        replyTo: { include: { author: { select: { username: true } } } },
        attachments: true,
      },
    });
  });
  const payload = serializeMessage(msg);
  getIo(req).to(`room:${roomId}`).emit("message:new", payload);
  res.status(201).json({ message: payload });
});

messagesRouter.patch("/:messageId", async (req, res) => {
  const { messageId } = req.params;
  const uid = req.user!.id;
  const { text } = req.body ?? {};
  if (typeof text !== "string") {
    res.status(400).json({ error: "text required" });
    return;
  }
  const err = validateMessageText(text);
  if (err) {
    res.status(400).json({ error: err });
    return;
  }
  const msg = await prisma.message.findUnique({ where: { id: messageId } });
  if (!msg || msg.deletedAt) {
    res.status(404).json({ error: "Not found" });
    return;
  }
  if (msg.roomId) {
    if (msg.authorId !== uid) {
      res.status(403).json({ error: "Only author can edit" });
      return;
    }
  } else if (msg.directThreadId) {
    if (msg.authorId !== uid) {
      res.status(403).json({ error: "Only author can edit" });
      return;
    }
    const th = await prisma.directThread.findUniqueOrThrow({
      where: { id: msg.directThreadId },
    });
    if (th.frozenAt) {
      res.status(403).json({ error: "Thread frozen" });
      return;
    }
  }
  const updated = await prisma.message.update({
    where: { id: messageId },
    data: { text, editedAt: new Date() },
    include: {
      author: { select: { username: true } },
      replyTo: { include: { author: { select: { username: true } } } },
      attachments: true,
    },
  });
  const payload = serializeMessage(updated);
  if (updated.roomId) getIo(req).to(`room:${updated.roomId}`).emit("message:updated", payload);
  if (updated.directThreadId)
    getIo(req).to(`dm:${updated.directThreadId}`).emit("message:updated", payload);
  res.json({ message: payload });
});

messagesRouter.delete("/:messageId", async (req, res) => {
  const { messageId } = req.params;
  const uid = req.user!.id;
  const msg = await prisma.message.findUnique({
    where: { id: messageId },
    include: { attachments: true },
  });
  if (!msg || msg.deletedAt) {
    res.status(404).json({ error: "Not found" });
    return;
  }
  if (msg.roomId) {
    const room = await prisma.room.findUniqueOrThrow({ where: { id: msg.roomId } });
    const canAuthor = msg.authorId === uid;
    const canMod =
      !canAuthor && (await isRoomAdmin(room.id, uid, room.ownerId));
    if (!canAuthor && !canMod) {
      res.status(403).json({ error: "Forbidden" });
      return;
    }
  } else if (msg.directThreadId) {
    if (msg.authorId !== uid) {
      res.status(403).json({ error: "Only author can delete" });
      return;
    }
  }
  await prisma.message.delete({ where: { id: messageId } });
  for (const a of msg.attachments) {
    try {
      await fs.unlink(path.join(uploadDir(), a.storedPath));
    } catch {
      /* ignore */
    }
  }
  if (msg.roomId) getIo(req).to(`room:${msg.roomId}`).emit("message:removed", { id: messageId });
  if (msg.directThreadId)
    getIo(req).to(`dm:${msg.directThreadId}`).emit("message:removed", { id: messageId });
  res.json({ ok: true });
});

messagesRouter.get("/dm/:threadId", async (req, res) => {
  const { threadId } = req.params;
  const uid = req.user!.id;
  const th = await prisma.directThread.findUnique({ where: { id: threadId } });
  if (!th || (th.userLowId !== uid && th.userHighId !== uid)) {
    res.status(403).json({ error: "No access" });
    return;
  }
  const limit = Math.min(Number(req.query.limit) || 50, 100);
  const cursor = typeof req.query.cursor === "string" ? req.query.cursor : undefined;
  const list = await prisma.message.findMany({
    where: { directThreadId: threadId, deletedAt: null },
    take: limit + 1,
    ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}),
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    include: {
      author: { select: { username: true } },
      replyTo: { include: { author: { select: { username: true } } } },
      attachments: true,
    },
  });
  let nextCursor: string | null = null;
  let items = list;
  if (list.length > limit) {
    const last = list.pop();
    nextCursor = last?.id ?? null;
    items = list;
  }
  res.json({ messages: items.reverse().map(serializeMessage), nextCursor });
});

messagesRouter.post("/dm/:threadId", async (req, res) => {
  const { threadId } = req.params;
  const uid = req.user!.id;
  const { text, replyToId, attachments } = req.body ?? {};
  const t = typeof text === "string" ? text : "";
  const err = validateMessageText(t);
  if (err) {
    res.status(400).json({ error: err });
    return;
  }
  const th = await prisma.directThread.findUnique({ where: { id: threadId } });
  if (!th || (th.userLowId !== uid && th.userHighId !== uid)) {
    res.status(403).json({ error: "No access" });
    return;
  }
  if (th.frozenAt) {
    res.status(403).json({ error: "Thread frozen (ban)" });
    return;
  }
  const other = th.userLowId === uid ? th.userHighId : th.userLowId;
  const [low, high] = orderedUserPair(uid, other);
  const friends = await prisma.friendship.findUnique({
    where: { userLowId_userHighId: { userLowId: low, userHighId: high } },
  });
  if (!friends) {
    res.status(403).json({ error: "Not friends" });
    return;
  }
  if (await isUserBlocked(uid, other)) {
    res.status(403).json({ error: "Blocked" });
    return;
  }
  const atts = Array.isArray(attachments) ? attachments : [];
  for (const a of atts) {
    if (!a?.draftPath || typeof a.draftPath !== "string" || !a.draftPath.startsWith(`${uid}/`)) {
      res.status(400).json({ error: "Invalid attachments" });
      return;
    }
  }
  const msg = await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
    const m = await tx.message.create({
      data: {
        directThreadId: threadId,
        authorId: uid,
        text: t,
        replyToId: typeof replyToId === "string" ? replyToId : undefined,
      },
    });
    for (const a of atts) {
      const full = path.join(uploadDir(), a.draftPath);
      try {
        const stat = await fs.stat(full);
        await tx.attachment.create({
          data: {
            messageId: m.id,
            storedPath: a.draftPath,
            originalName: String(a.originalName || "file"),
            mimeType: String(a.mimeType || "application/octet-stream"),
            size: stat.size,
            comment: typeof a.comment === "string" ? a.comment : null,
          },
        });
      } catch {
        /* skip */
      }
    }
    return tx.message.findUniqueOrThrow({
      where: { id: m.id },
      include: {
        author: { select: { username: true } },
        replyTo: { include: { author: { select: { username: true } } } },
        attachments: true,
      },
    });
  });
  const payload = serializeMessage(msg);
  getIo(req).to(`dm:${threadId}`).emit("message:new", payload);
  res.status(201).json({ message: payload });
});

messagesRouter.post("/read", async (req, res) => {
  const { roomId, threadId, lastReadMessageId } = req.body ?? {};
  const uid = req.user!.id;
  if (typeof lastReadMessageId !== "string") {
    res.status(400).json({ error: "lastReadMessageId required" });
    return;
  }
  if (typeof roomId === "string") {
    const member = await prisma.roomMembership.findUnique({
      where: { roomId_userId: { roomId, userId: uid } },
    });
    if (!member) {
      res.status(403).json({ error: "No access" });
      return;
    }
    await prisma.readState.upsert({
      where: { userId_contextKey: { userId: uid, contextKey: roomContextKey(roomId) } },
      create: { userId: uid, contextKey: roomContextKey(roomId), lastReadMessageId },
      update: { lastReadMessageId, lastReadAt: new Date() },
    });
  } else if (typeof threadId === "string") {
    const th = await prisma.directThread.findUnique({ where: { id: threadId } });
    if (!th || (th.userLowId !== uid && th.userHighId !== uid)) {
      res.status(403).json({ error: "No access" });
      return;
    }
    await prisma.readState.upsert({
      where: { userId_contextKey: { userId: uid, contextKey: dmContextKey(threadId) } },
      create: { userId: uid, contextKey: dmContextKey(threadId), lastReadMessageId },
      update: { lastReadMessageId, lastReadAt: new Date() },
    });
  } else {
    res.status(400).json({ error: "roomId or threadId" });
    return;
  }
  res.json({ ok: true });
});

messagesRouter.get("/unread/summary", async (req, res) => {
  const uid = req.user!.id;
  const rooms = await prisma.roomMembership.findMany({
    where: { userId: uid },
    include: { room: true },
  });
  const dms = await prisma.directThread.findMany({
    where: { OR: [{ userLowId: uid }, { userHighId: uid }] },
  });
  const readStates = await prisma.readState.findMany({ where: { userId: uid } });
  const readMap = new Map(
    readStates.map((r: (typeof readStates)[number]) => [r.contextKey, r.lastReadMessageId]),
  );

  const unreadRooms: { roomId: string; count: number }[] = [];
  for (const m of rooms) {
    const key = roomContextKey(m.roomId);
    const lastId = readMap.get(key);
    const lastMsg = lastId
      ? await prisma.message.findUnique({ where: { id: lastId } })
      : null;
    const cnt = await prisma.message.count({
      where: {
        roomId: m.roomId,
        deletedAt: null,
        ...(lastMsg
          ? { createdAt: { gt: lastMsg.createdAt } }
          : {}),
        NOT: { authorId: uid },
      },
    });
    if (cnt > 0) unreadRooms.push({ roomId: m.roomId, count: cnt });
  }

  const unreadDm: { threadId: string; count: number }[] = [];
  for (const th of dms) {
    const key = dmContextKey(th.id);
    const lastId = readMap.get(key);
    const lastMsg = lastId
      ? await prisma.message.findUnique({ where: { id: lastId } })
      : null;
    const cnt = await prisma.message.count({
      where: {
        directThreadId: th.id,
        deletedAt: null,
        ...(lastMsg ? { createdAt: { gt: lastMsg.createdAt } } : {}),
        NOT: { authorId: uid },
      },
    });
    if (cnt > 0) unreadDm.push({ threadId: th.id, count: cnt });
  }

  res.json({ unreadRooms, unreadDm });
});
