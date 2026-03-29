export const MAX_MESSAGE_BYTES = 3072;
export const MAX_FILE_BYTES = 20 * 1024 * 1024;
export const MAX_IMAGE_BYTES = 3 * 1024 * 1024;

export function isImageMime(mime: string): boolean {
  return mime.startsWith("image/");
}

export function validateMessageText(text: string): string | null {
  const n = Buffer.byteLength(text, "utf8");
  if (n > MAX_MESSAGE_BYTES) return "Message too long (max 3 KB UTF-8 bytes)";
  return null;
}
