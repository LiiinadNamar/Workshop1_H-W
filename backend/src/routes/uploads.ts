import fs from "node:fs/promises";
import path from "node:path";
import multer from "multer";
import { nanoid } from "nanoid";
import { Router } from "express";
import { loadUser, requireAuth } from "../middleware/loadUser.js";
import { MAX_FILE_BYTES, MAX_IMAGE_BYTES, isImageMime } from "../lib/messageLimits.js";

const uploadDir = () => process.env.UPLOAD_DIR || "./uploads";

const storage = multer.diskStorage({
  destination: async (_req, _file, cb) => {
    const base = uploadDir();
    await fs.mkdir(base, { recursive: true });
    cb(null, base);
  },
  filename(_req, file, cb) {
    cb(null, nanoid(16) + path.extname(file.originalname || ""));
  },
});

function fileFilter(
  _req: import("express").Request,
  _file: Express.Multer.File,
  cb: multer.FileFilterCallback,
) {
  cb(null, true);
}

const upload = multer({
  storage,
  limits: { fileSize: MAX_FILE_BYTES },
  fileFilter,
});

export const uploadsRouter = Router();
uploadsRouter.use(loadUser, requireAuth);

uploadsRouter.post("/", upload.single("file"), async (req, res) => {
  if (!req.file) {
    res.status(400).json({ error: "file required" });
    return;
  }
  const mime = req.file.mimetype || "application/octet-stream";
  const max = isImageMime(mime) ? MAX_IMAGE_BYTES : MAX_FILE_BYTES;
  if (req.file.size > max) {
    await fs.unlink(req.file.path).catch(() => {});
    res.status(400).json({
      error: isImageMime(mime) ? "Image max 3 MB" : "File max 20 MB",
    });
    return;
  }
  const uid = req.user!.id;
  const userFolder = path.join(uploadDir(), uid);
  await fs.mkdir(userFolder, { recursive: true });
  const finalName = `${nanoid(12)}${path.extname(req.file.originalname || "")}`;
  const finalPath = path.join(userFolder, finalName);
  await fs.rename(req.file.path, finalPath);
  const rel = path.join(uid, finalName).split(path.sep).join("/");
  res.status(201).json({
    draftPath: rel,
    originalName: req.file.originalname,
    mimeType: mime,
    size: req.file.size,
  });
});
