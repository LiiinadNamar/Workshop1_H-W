import fs from "node:fs/promises";
import path from "node:path";
import { Router } from "express";
import type { Prisma } from "@prisma/client";
import { prisma } from "../prisma.js";
import { verifyPassword } from "../lib/password.js";
import { loadUser, requireAuth } from "../middleware/loadUser.js";

const uploadDir = () => process.env.UPLOAD_DIR || "./uploads";

export const accountRouter = Router();
accountRouter.use(loadUser, requireAuth);

accountRouter.delete("/", async (req, res) => {
  const { password } = req.body ?? {};
  if (typeof password !== "string") {
    res.status(400).json({ error: "password required" });
    return;
  }
  const uid = req.user!.id;
  const user = await prisma.user.findUniqueOrThrow({ where: { id: uid } });
  if (!(await verifyPassword(password, user.passwordHash))) {
    res.status(403).json({ error: "Invalid password" });
    return;
  }

  const ownedRooms = await prisma.room.findMany({
    where: { ownerId: uid },
    include: { messages: { include: { attachments: true } } },
  });

  const otherMemberships = await prisma.roomMembership.findMany({
    where: { userId: uid, room: { ownerId: { not: uid } } },
  });

  await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
    for (const m of otherMemberships) {
      await tx.roomMembership.delete({
        where: { roomId_userId: { roomId: m.roomId, userId: uid } },
      });
    }
    for (const room of ownedRooms) {
      await tx.room.delete({ where: { id: room.id } });
    }
    await tx.user.delete({ where: { id: uid } });
  });

  for (const room of ownedRooms) {
    for (const msg of room.messages) {
      for (const a of msg.attachments) {
        try {
          await fs.unlink(path.join(uploadDir(), a.storedPath));
        } catch {
          /* ignore */
        }
      }
    }
  }

  res.clearCookie("worsh_session", { path: "/" });
  res.json({ ok: true });
});
