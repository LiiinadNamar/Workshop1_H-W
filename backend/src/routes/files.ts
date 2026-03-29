import fs from "node:fs/promises";
import path from "node:path";
import { createReadStream } from "node:fs";
import { Router } from "express";
import { prisma } from "../prisma.js";
import { loadUser, requireAuth } from "../middleware/loadUser.js";

const uploadDir = () => process.env.UPLOAD_DIR || "./uploads";

export const filesRouter = Router();
filesRouter.use(loadUser, requireAuth);

filesRouter.get("/:attachmentId", async (req, res) => {
  const att = await prisma.attachment.findUnique({
    where: { id: req.params.attachmentId },
    include: { message: true },
  });
  if (!att || !att.message) {
    res.status(404).send("Not found");
    return;
  }
  const msg = att.message;
  const uid = req.user!.id;
  if (msg.roomId) {
    const member = await prisma.roomMembership.findUnique({
      where: { roomId_userId: { roomId: msg.roomId, userId: uid } },
    });
    const banned = await prisma.roomBan.findUnique({
      where: { roomId_userId: { roomId: msg.roomId, userId: uid } },
    });
    if (!member || banned) {
      res.status(403).send("Forbidden");
      return;
    }
  } else if (msg.directThreadId) {
    const th = await prisma.directThread.findUnique({ where: { id: msg.directThreadId } });
    if (!th || (th.userLowId !== uid && th.userHighId !== uid)) {
      res.status(403).send("Forbidden");
      return;
    }
  } else {
    res.status(404).send("Not found");
    return;
  }
  const full = path.join(uploadDir(), att.storedPath);
  res.setHeader("Content-Type", att.mimeType);
  res.setHeader("Content-Disposition", `attachment; filename="${encodeURIComponent(att.originalName)}"`);
  createReadStream(full).pipe(res);
});
