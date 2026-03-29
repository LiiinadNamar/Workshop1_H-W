import { prisma } from "../prisma.js";

export async function isUserBlocked(aId: string, bId: string): Promise<boolean> {
  const [x, y] = await Promise.all([
    prisma.userBan.findUnique({ where: { bannerId_bannedId: { bannerId: aId, bannedId: bId } } }),
    prisma.userBan.findUnique({ where: { bannerId_bannedId: { bannerId: bId, bannedId: aId } } }),
  ]);
  return Boolean(x || y);
}

export async function assertNotBlocked(viewerId: string, otherId: string): Promise<void> {
  if (await isUserBlocked(viewerId, otherId)) {
    const err = new Error("BLOCKED");
    throw err;
  }
}
