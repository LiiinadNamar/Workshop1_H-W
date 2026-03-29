import crypto from "node:crypto";
import { nanoid } from "nanoid";

export function hashToken(raw: string): string {
  return crypto.createHash("sha256").update(raw).digest("hex");
}

export function newSessionToken(): string {
  return nanoid(48);
}

export function newResetToken(): string {
  return nanoid(32);
}
