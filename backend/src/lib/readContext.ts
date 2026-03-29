export function roomContextKey(roomId: string): string {
  return `room:${roomId}`;
}

export function dmContextKey(threadId: string): string {
  return `dm:${threadId}`;
}
