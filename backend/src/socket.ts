import type { Server } from "socket.io";
import { prisma } from "./prisma.js";
import { hashToken } from "./lib/tokens.js";

export type PresenceState = "online" | "afk" | "offline";

type TabRec = { connected: boolean; lastPing: number; active: boolean };
const tabs = new Map<string, Map<string, TabRec>>();

const AFK_MS = 60_000;

function aggregate(userId: string): PresenceState {
  const m = tabs.get(userId);
  if (!m || m.size === 0) return "offline";
  const now = Date.now();
  let anyConnected = false;
  let anyOnline = false;
  for (const t of m.values()) {
    if (t.connected) anyConnected = true;
    if (t.connected && t.active && now - t.lastPing < AFK_MS) anyOnline = true;
  }
  if (!anyConnected) return "offline";
  if (anyOnline) return "online";
  return "afk";
}

const lastBroadcast = new Map<string, PresenceState>();
const manualOverrides = new Map<string, PresenceState>();

function effectivePresence(userId: string): PresenceState {
  const forced = manualOverrides.get(userId);
  if (forced) return forced;
  return aggregate(userId);
}

async function broadcastIfChanged(io: Server, userId: string) {
  const st = effectivePresence(userId);
  const prev = lastBroadcast.get(userId);
  if (prev !== st) {
    lastBroadcast.set(userId, st);
    await broadcastPresence(io, userId, st);
  }
}

export function getPresence(userId: string): PresenceState {
  return effectivePresence(userId);
}

export function getManualPresence(userId: string): PresenceState | null {
  return manualOverrides.get(userId) ?? null;
}

export async function setManualPresence(
  io: Server,
  userId: string,
  status: PresenceState | null,
) {
  if (status) manualOverrides.set(userId, status);
  else manualOverrides.delete(userId);
  await broadcastIfChanged(io, userId);
}

export function registerSocketHandlers(io: Server) {
  io.use(async (socket, next) => {
    try {
      const cookie = socket.handshake.headers.cookie || "";
      const m = cookie.match(/(?:^|;\s*)worsh_session=([^;]+)/);
      const raw = m?.[1] ? decodeURIComponent(m[1]) : null;
      if (!raw) {
        next(new Error("unauthorized"));
        return;
      }
      const tokenHash = hashToken(raw);
      const session = await prisma.session.findFirst({
        where: { tokenHash, expiresAt: { gt: new Date() } },
      });
      if (!session) {
        next(new Error("unauthorized"));
        return;
      }
      socket.data.userId = session.userId;
      next();
    } catch {
      next(new Error("unauthorized"));
    }
  });

  io.on("connection", (socket) => {
    const userId = socket.data.userId as string;
    socket.join(`user:${userId}`);

    const updateAndBroadcast = () => {
      void broadcastIfChanged(io, userId);
    };

    socket.on("room:join", (roomId: string) => {
      socket.join(`room:${roomId}`);
    });
    socket.on("room:leave", (roomId: string) => {
      socket.leave(`room:${roomId}`);
    });
    socket.on("dm:join", (threadId: string) => {
      socket.join(`dm:${threadId}`);
    });
    socket.on("dm:leave", (threadId: string) => {
      socket.leave(`dm:${threadId}`);
    });

    socket.on("presence:hello", (payload: { tabId: string }) => {
      const tabId = payload?.tabId;
      if (!tabId) return;
      socket.data.tabId = tabId;
      if (!tabs.has(userId)) tabs.set(userId, new Map());
      tabs.get(userId)!.set(tabId, { connected: true, lastPing: Date.now(), active: true });
      updateAndBroadcast();
    });

    socket.on("presence:ping", (payload: { tabId: string; active: boolean }) => {
      const tabId = payload?.tabId ?? (socket.data.tabId as string | undefined);
      if (!tabId) return;
      if (!tabs.has(userId)) tabs.set(userId, new Map());
      tabs.get(userId)!.set(tabId, {
        connected: true,
        lastPing: Date.now(),
        active: Boolean(payload?.active),
      });
      updateAndBroadcast();
    });

    socket.on("disconnect", () => {
      const tabId = socket.data.tabId as string | undefined;
      if (tabId && tabs.has(userId)) {
        tabs.get(userId)!.delete(tabId);
        if (tabs.get(userId)!.size === 0) tabs.delete(userId);
      }
      void broadcastIfChanged(io, userId);
    });
  });
}

export function startPresenceTicker(io: Server) {
  setInterval(() => {
    for (const userId of tabs.keys()) {
      void broadcastIfChanged(io, userId);
    }
  }, 2_000);
}

async function broadcastPresence(io: Server, userId: string, status: PresenceState) {
  const friendRows = await prisma.friendship.findMany({
    where: { OR: [{ userLowId: userId }, { userHighId: userId }] },
  });
  const friendIds = friendRows.map((r: (typeof friendRows)[number]) =>
    r.userLowId === userId ? r.userHighId : r.userLowId,
  );
  const memberships = await prisma.roomMembership.findMany({ where: { userId } });
  const roomIds = memberships.map((m: (typeof memberships)[number]) => m.roomId);
  const payload = { userId, status };
  for (const fid of friendIds) {
    io.to(`user:${fid}`).emit("presence:update", payload);
  }
  for (const rid of roomIds) {
    io.to(`room:${rid}`).emit("presence:update", payload);
  }
}
