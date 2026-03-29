import http from "node:http";
import path from "node:path";
import fs from "node:fs/promises";
import express from "express";
import cookieParser from "cookie-parser";
import { Server } from "socket.io";
import { authRouter } from "./routes/auth.js";
import { sessionsRouter } from "./routes/sessions.js";
import { roomsRouter } from "./routes/rooms.js";
import { messagesRouter } from "./routes/messages.js";
import { uploadsRouter } from "./routes/uploads.js";
import { filesRouter } from "./routes/files.js";
import { socialRouter } from "./routes/social.js";
import { accountRouter } from "./routes/account.js";
import { presenceRouter } from "./routes/presence.js";
import { registerSocketHandlers, startPresenceTicker } from "./socket.js";

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  path: "/socket.io/",
  cors: { origin: false },
});

app.set("io", io);

app.use(express.json({ limit: "512kb" }));
app.use(cookieParser());

app.get("/api/health", (_req, res) => {
  res.json({ ok: true });
});

app.use("/api/auth", authRouter);
app.use("/api/sessions", sessionsRouter);
app.use("/api/rooms", roomsRouter);
app.use("/api/messages", messagesRouter);
app.use("/api/uploads", uploadsRouter);
app.use("/api/files", filesRouter);
app.use("/api/social", socialRouter);
app.use("/api/account", accountRouter);
app.use("/api/presence", presenceRouter);

registerSocketHandlers(io);
startPresenceTicker(io);

const uploadDir = process.env.UPLOAD_DIR || "./uploads";

async function main() {
  await fs.mkdir(uploadDir, { recursive: true });
  const port = Number(process.env.PORT) || 3000;
  server.listen(port, () => {
    console.info(`API listening on ${port}, uploads at ${path.resolve(uploadDir)}`);
  });
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
