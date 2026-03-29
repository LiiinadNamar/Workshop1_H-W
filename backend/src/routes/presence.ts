import type { Server } from "socket.io";
import { Router } from "express";
import { loadUser, requireAuth } from "../middleware/loadUser.js";
import {
  getManualPresence,
  getPresence,
  type PresenceState,
  setManualPresence,
} from "../socket.js";

export const presenceRouter = Router();
presenceRouter.use(loadUser, requireAuth);

function parsePresence(input: unknown): PresenceState | null | undefined {
  if (input === null) return null;
  if (input === "online" || input === "afk" || input === "offline") return input;
  if (input === "auto") return null;
  return undefined;
}

presenceRouter.get("/me", async (req, res) => {
  const uid = req.user!.id;
  const manual = getManualPresence(uid);
  const status = getPresence(uid);
  res.json({
    status,
    mode: manual ? "manual" : "auto",
    manualStatus: manual,
  });
});

presenceRouter.put("/me", async (req, res) => {
  const uid = req.user!.id;
  const parsed = parsePresence(req.body?.status);
  if (parsed === undefined) {
    res.status(400).json({ error: "status must be one of: auto, online, afk, offline" });
    return;
  }
  const io = req.app.get("io") as Server;
  await setManualPresence(io, uid, parsed);
  const manual = getManualPresence(uid);
  res.json({
    ok: true,
    status: getPresence(uid),
    mode: manual ? "manual" : "auto",
    manualStatus: manual,
  });
});
