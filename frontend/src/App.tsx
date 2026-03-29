import { useCallback, useEffect, useRef, useState } from "react";
import { io, Socket } from "socket.io-client";
import { api } from "./api.js";

type User = { id: string; email: string; username: string };

type RoomMine = {
  id: string;
  name: string;
  description: string;
  visibility: string;
  ownerId: string;
  role: string;
};

type RoomDetail = {
  id: string;
  name: string;
  description: string;
  visibility: string;
  ownerId: string;
  iAmOwner: boolean;
  iAmAdmin: boolean;
  members: { userId: string; username: string; role: string }[];
  bans?: { userId: string; bannedByUsername: string }[];
};

type Msg = {
  id: string;
  roomId?: string | null;
  directThreadId?: string | null;
  authorUsername: string | null;
  authorId: string | null;
  text: string;
  editedAt: string | null;
  createdAt: string;
  replyTo: { id: string; text: string; authorUsername: string | null } | null;
  attachments: { id: string; originalName: string; mimeType: string; comment?: string | null }[];
};

type DirectRow = {
  threadId: string;
  other: { id: string; username: string };
  frozen: boolean;
};

type PresenceMap = Record<string, "online" | "afk" | "offline">;
type PresenceMode = "auto" | "online" | "afk" | "offline";

type ConfirmDialogState = {
  title: string;
  message: string;
  confirmLabel?: string;
  onConfirm: () => Promise<void> | void;
};

type InputDialogState = {
  title: string;
  message: string;
  initialValue: string;
  confirmLabel?: string;
  onConfirm: (value: string) => Promise<void> | void;
};

const PRESENCE_PING_MS = 4_000;
const ACTIVE_WINDOW_MS = 60_000;

function tabId(): string {
  const k = "worsh_tab";
  let t = sessionStorage.getItem(k);
  if (!t) {
    t = crypto.randomUUID();
    sessionStorage.setItem(k, t);
  }
  return t;
}

export default function App() {
  const [user, setUser] = useState<User | null | undefined>(undefined);
  const [authMode, setAuthMode] = useState<"login" | "register">("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [username, setUsername] = useState("");
  const [authErr, setAuthErr] = useState("");

  useEffect(() => {
    void (async () => {
      const r = await api<{ user: User }>("/api/auth/me");
      if (r.ok && r.data?.user) setUser(r.data.user);
      else setUser(null);
    })();
  }, []);

  async function doLogin(e: React.FormEvent) {
    e.preventDefault();
    setAuthErr("");
    const r = await api<{ user: User }>("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ email, password }),
    });
    if (r.ok && r.data?.user) setUser(r.data.user);
    else setAuthErr(r.error || "Failed");
  }

  async function doRegister(e: React.FormEvent) {
    e.preventDefault();
    setAuthErr("");
    const r = await api<{ user: User }>("/api/auth/register", {
      method: "POST",
      body: JSON.stringify({ email, password, username }),
    });
    if (r.ok && r.data?.user) setUser(r.data.user);
    else setAuthErr(r.error || "Failed");
  }

  async function logout() {
    await api("/api/auth/logout", { method: "POST" });
    setUser(null);
  }

  if (user === undefined) {
    return <div className="auth-wrap">Loading…</div>;
  }

  if (!user) {
    return (
      <div className="auth-wrap">
        <div className="auth-card">
          <h1>Worsh Chat</h1>
          <div className="tabs">
            <button type="button" className={authMode === "login" ? "on" : ""} onClick={() => setAuthMode("login")}>
              Sign in
            </button>
            <button
              type="button"
              className={authMode === "register" ? "on" : ""}
              onClick={() => setAuthMode("register")}
            >
              Register
            </button>
          </div>
          <form onSubmit={authMode === "login" ? doLogin : doRegister}>
            {authMode === "register" && (
              <label>
                Username
                <input value={username} onChange={(e) => setUsername(e.target.value)} required minLength={2} />
              </label>
            )}
            <label>
              Email
              <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
            </label>
            <label>
              Password
              <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required minLength={8} />
            </label>
            {authErr && <p className="err">{authErr}</p>}
            <button type="submit">{authMode === "login" ? "Sign in" : "Create account"}</button>
          </form>
        </div>
      </div>
    );
  }

  return <ChatShell user={user} onLogout={logout} />;
}

function ChatShell({ user, onLogout }: { user: User; onLogout: () => void }) {
  const [accountOpen, setAccountOpen] = useState(false);
  const socketRef = useRef<Socket | null>(null);
  const [mineRooms, setMineRooms] = useState<RoomMine[]>([]);
  const [publicRooms, setPublicRooms] = useState<{ id: string; name: string; memberCount: number }[]>([]);
  const [pubQ, setPubQ] = useState("");
  const [friends, setFriends] = useState<{ id: string; username: string }[]>([]);
  const [dms, setDms] = useState<DirectRow[]>([]);
  const [incomingFr, setIncomingFr] = useState<{ id: string; message: string | null; fromUser: { username: string } }[]>(
    [],
  );
  const [roomInv, setRoomInv] = useState<{ id: string; room: { name: string }; inviter: { username: string } }[]>([]);
  const [presence, setPresence] = useState<PresenceMap>({});
  const [presenceMode, setPresenceMode] = useState<PresenceMode>("auto");
  const [unreadR, setUnreadR] = useState<Record<string, number>>({});
  const [unreadD, setUnreadD] = useState<Record<string, number>>({});

  const [sel, setSel] = useState<{ kind: "room" | "dm"; id: string; title: string; frozen?: boolean } | null>(null);
  const [roomDetail, setRoomDetail] = useState<RoomDetail | null>(null);
  const [messages, setMessages] = useState<Msg[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [composer, setComposer] = useState("");
  const [replyTo, setReplyTo] = useState<Msg | null>(null);
  const [pendingFiles, setPendingFiles] = useState<
    { draftPath: string; originalName: string; mimeType: string; size: number; comment: string }[]
  >(
    [],
  );
  const listRef = useRef<HTMLDivElement>(null);
  const atBottomRef = useRef(true);
  const lastInteractionRef = useRef(Date.now());
  const loadingOlderRef = useRef(false);
  const selRef = useRef<typeof sel>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [confirmDialog, setConfirmDialog] = useState<ConfirmDialogState | null>(null);
  const [inputDialog, setInputDialog] = useState<InputDialogState | null>(null);

  useEffect(() => {
    selRef.current = sel;
  }, [sel]);

  const refreshLists = useCallback(async () => {
    const [mr, pr, fr, dm, ur, inv, rinv] = await Promise.all([
      api<{ rooms: RoomMine[] }>("/api/rooms/mine"),
      api<{ rooms: typeof publicRooms }>(`/api/rooms/public?q=${encodeURIComponent(pubQ)}`),
      api<{ friends: typeof friends }>("/api/social/friends"),
      api<{ threads: DirectRow[] }>("/api/social/direct"),
      api<{ unreadRooms: { roomId: string; count: number }[]; unreadDm: { threadId: string; count: number }[] }>(
        "/api/messages/unread/summary",
      ),
      api<{ requests: typeof incomingFr }>("/api/social/friends/requests/incoming"),
      api<{ invitations: typeof roomInv }>("/api/rooms/invitations/incoming"),
    ]);
    if (mr.ok && mr.data) setMineRooms(mr.data.rooms);
    if (pr.ok && pr.data) setPublicRooms(pr.data.rooms);
    if (fr.ok && fr.data) setFriends(fr.data.friends);
    if (dm.ok && dm.data) setDms(dm.data.threads);
    if (ur.ok && ur.data) {
      const rr: Record<string, number> = {};
      ur.data.unreadRooms.forEach((x) => {
        rr[x.roomId] = x.count;
      });
      const dd: Record<string, number> = {};
      ur.data.unreadDm.forEach((x) => {
        dd[x.threadId] = x.count;
      });
      setUnreadR(rr);
      setUnreadD(dd);
    }
    if (inv.ok && inv.data) setIncomingFr(inv.data.requests);
    if (rinv.ok && rinv.data) setRoomInv(rinv.data.invitations);
  }, [pubQ]);

  const refreshListsRef = useRef(refreshLists);
  useEffect(() => {
    refreshListsRef.current = refreshLists;
  }, [refreshLists]);

  useEffect(() => {
    void refreshLists();
  }, [refreshLists]);

  const refreshMyPresenceMode = useCallback(async () => {
    const r = await api<{
      status: "online" | "afk" | "offline";
      mode: "auto" | "manual";
      manualStatus: "online" | "afk" | "offline" | null;
    }>("/api/presence/me");
    if (!r.ok || !r.data) return;
    const nextMode: PresenceMode =
      r.data.mode === "manual" && r.data.manualStatus ? r.data.manualStatus : "auto";
    setPresenceMode(nextMode);
    setPresence((prev) => ({ ...prev, [user.id]: r.data!.status }));
  }, [user.id]);

  useEffect(() => {
    void refreshMyPresenceMode();
  }, [refreshMyPresenceMode]);

  useEffect(() => {
    const key = "worsh_presence_mode_sync";
    const onStorage = (e: StorageEvent) => {
      if (e.key !== key || !e.newValue) return;
      void refreshMyPresenceMode();
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [refreshMyPresenceMode]);

  const updatePresenceMode = useCallback(
    async (next: PresenceMode) => {
      const status = next === "auto" ? "auto" : next;
      const r = await api<{
        status: "online" | "afk" | "offline";
        mode: "auto" | "manual";
        manualStatus: "online" | "afk" | "offline" | null;
      }>("/api/presence/me", {
        method: "PUT",
        body: JSON.stringify({ status }),
      });
      if (!r.ok || !r.data) {
        alert(r.error || "Failed to update status");
        return;
      }
      const mode: PresenceMode =
        r.data.mode === "manual" && r.data.manualStatus ? r.data.manualStatus : "auto";
      setPresenceMode(mode);
      setPresence((prev) => ({ ...prev, [user.id]: r.data!.status }));
      localStorage.setItem("worsh_presence_mode_sync", `${Date.now()}:${mode}`);
    },
    [user.id],
  );

  useEffect(() => {
    const s = io({ path: "/socket.io/", withCredentials: true, transports: ["websocket", "polling"] });
    socketRef.current = s;
    const tid = tabId();

    const ping = () => {
      const now = Date.now();
      const active = now - lastInteractionRef.current <= ACTIVE_WINDOW_MS;
      s.emit("presence:ping", { tabId: tid, active });
    };

    const rejoinCurrentSelection = () => {
      const cur = selRef.current;
      if (!cur) return;
      if (cur.kind === "room") s.emit("room:join", cur.id);
      if (cur.kind === "dm") s.emit("dm:join", cur.id);
    };

    s.on("connect", () => {
      s.emit("presence:hello", { tabId: tid });
      rejoinCurrentSelection();
      ping();
    });
    s.on("message:new", (m: Msg & { roomId?: string | null; directThreadId?: string | null }) => {
      void refreshListsRef.current();
      const cur = selRef.current;
      setMessages((prev) => {
        const exists = prev.some((x) => x.id === m.id);
        if (exists) return prev;
        const inRoom = cur?.kind === "room" && m.roomId && m.roomId === cur.id;
        const inDm = cur?.kind === "dm" && m.directThreadId && m.directThreadId === cur.id;
        if (!inRoom && !inDm) return prev;
        if (atBottomRef.current) {
          requestAnimationFrame(() => listRef.current?.scrollTo({ top: listRef.current.scrollHeight }));
        }
        return [...prev, m];
      });
    });
    s.on("message:updated", (m: Msg) => {
      setMessages((prev) => prev.map((x) => (x.id === m.id ? m : x)));
    });
    s.on("message:removed", (p: { id: string }) => {
      setMessages((prev) => prev.filter((x) => x.id !== p.id));
    });
    s.on("presence:update", (p: { userId: string; status: "online" | "afk" | "offline" }) => {
      setPresence((prev) => ({ ...prev, [p.userId]: p.status }));
    });

    const iv = window.setInterval(ping, PRESENCE_PING_MS);
    const onVis = () => {
      if (document.visibilityState === "visible") {
        lastInteractionRef.current = Date.now();
      }
      ping();
    };
    const onAct = () => {
      lastInteractionRef.current = Date.now();
    };
    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("keydown", onAct);
    window.addEventListener("pointerdown", onAct);

    return () => {
      clearInterval(iv);
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("keydown", onAct);
      window.removeEventListener("pointerdown", onAct);
      s.disconnect();
    };
  }, []);

  async function openRoom(roomId: string, title: string) {
    const prev = selRef.current;
    if (prev?.kind === "room") socketRef.current?.emit("room:leave", prev.id);
    if (prev?.kind === "dm") socketRef.current?.emit("dm:leave", prev.id);
    setSel({ kind: "room", id: roomId, title });
    setRoomDetail(null);
    setMessages([]);
    setCursor(null);
    setReplyTo(null);
    socketRef.current?.emit("room:join", roomId);
    const det = await api<{ room: RoomDetail }>(`/api/rooms/${roomId}`);
    if (det.ok && det.data) setRoomDetail(det.data.room);
    const hist = await api<{ messages: Msg[]; nextCursor: string | null }>(
      `/api/messages/room/${roomId}?limit=50`,
    );
    if (hist.ok && hist.data) {
      setMessages(hist.data.messages);
      setCursor(hist.data.nextCursor);
      requestAnimationFrame(() => listRef.current?.scrollTo({ top: listRef.current.scrollHeight }));
      const last = hist.data.messages[hist.data.messages.length - 1];
      if (last) {
        await api("/api/messages/read", {
          method: "POST",
          body: JSON.stringify({ roomId, lastReadMessageId: last.id }),
        });
        void refreshLists();
      }
    }
  }

  async function openDm(threadId: string, title: string, frozen?: boolean) {
    const prev = selRef.current;
    if (prev?.kind === "room") socketRef.current?.emit("room:leave", prev.id);
    if (prev?.kind === "dm") socketRef.current?.emit("dm:leave", prev.id);
    setSel({ kind: "dm", id: threadId, title, frozen });
    setRoomDetail(null);
    setMessages([]);
    setCursor(null);
    setReplyTo(null);
    socketRef.current?.emit("dm:join", threadId);
    const hist = await api<{ messages: Msg[]; nextCursor: string | null }>(
      `/api/messages/dm/${threadId}?limit=50`,
    );
    if (hist.ok && hist.data) {
      setMessages(hist.data.messages);
      setCursor(hist.data.nextCursor);
      requestAnimationFrame(() => listRef.current?.scrollTo({ top: listRef.current.scrollHeight }));
      const last = hist.data.messages[hist.data.messages.length - 1];
      if (last) {
        await api("/api/messages/read", {
          method: "POST",
          body: JSON.stringify({ threadId, lastReadMessageId: last.id }),
        });
        void refreshLists();
      }
    }
  }

  async function loadOlder() {
    if (!sel || !cursor || loadingOlderRef.current) return;
    loadingOlderRef.current = true;
    setLoadingOlder(true);
    try {
      const url =
        sel.kind === "room"
          ? `/api/messages/room/${sel.id}?limit=50&cursor=${encodeURIComponent(cursor)}`
          : `/api/messages/dm/${sel.id}?limit=50&cursor=${encodeURIComponent(cursor)}`;
      const hist = await api<{ messages: Msg[]; nextCursor: string | null }>(url);
      if (hist.ok && hist.data) {
        const prevScroll = listRef.current?.scrollHeight ?? 0;
        setMessages((prev) => [...hist.data!.messages, ...prev]);
        setCursor(hist.data.nextCursor);
        requestAnimationFrame(() => {
          const el = listRef.current;
          if (el) el.scrollTop = el.scrollHeight - prevScroll;
        });
      }
    } finally {
      loadingOlderRef.current = false;
      setLoadingOlder(false);
    }
  }

  async function sendMessage() {
    if (!sel) return;
    const text = composer.trim();
    if (!text && pendingFiles.length === 0) return;
    const attachments = pendingFiles.map((p) => ({
      draftPath: p.draftPath,
      originalName: p.originalName,
      mimeType: p.mimeType,
      size: p.size,
      comment: p.comment.trim() || undefined,
    }));
    const body = {
      text,
      replyToId: replyTo?.id,
      attachments,
    };
    const url =
      sel.kind === "room" ? `/api/messages/room/${sel.id}` : `/api/messages/dm/${sel.id}`;
    const r = await api<{ message: Msg }>(url, { method: "POST", body: JSON.stringify(body) });
    if (r.ok && r.data) {
      setComposer("");
      setPendingFiles([]);
      setReplyTo(null);
      setMessages((prev) => (prev.some((x) => x.id === r.data!.message.id) ? prev : [...prev, r.data!.message]));
      atBottomRef.current = true;
      requestAnimationFrame(() => listRef.current?.scrollTo({ top: listRef.current.scrollHeight }));
    }
  }

  async function onPickFiles(f: FileList | null) {
    if (!f?.length) return;
    for (const file of Array.from(f)) {
      const fd = new FormData();
      fd.append("file", file);
      const res = await fetch("/api/uploads", { method: "POST", body: fd, credentials: "include" });
      const j = (await res.json()) as {
        draftPath?: string;
        originalName?: string;
        mimeType?: string;
        size?: number;
        error?: string;
      };
      if (res.ok && j.draftPath) {
        setPendingFiles((p) => [
          ...p,
          {
            draftPath: j.draftPath!,
            originalName: j.originalName || file.name,
            mimeType: j.mimeType || file.type,
            size: j.size ?? file.size,
            comment: "",
          },
        ]);
      }
    }
  }

  const onPaste = (e: React.ClipboardEvent) => {
    const f = e.clipboardData.files;
    if (f.length) {
      e.preventDefault();
      void onPickFiles(f);
    }
  };

  return (
    <div className="app">
      <header className="topbar">
        <h1>Worsh Chat</h1>
        <div className="user-menu">
          <span className="who">{user.username}</span>
          <label className="presence-mode-wrap">
            <span>Status</span>
            <select value={presenceMode} onChange={(e) => void updatePresenceMode(e.target.value as PresenceMode)}>
              <option value="auto">Auto</option>
              <option value="online">Online</option>
              <option value="afk">AFK</option>
              <option value="offline">Offline</option>
            </select>
          </label>
          <button type="button" onClick={() => setAccountOpen(true)}>
            Account
          </button>
          <button type="button" onClick={onLogout}>
            Log out
          </button>
        </div>
        {accountOpen && <AccountModal onClose={() => setAccountOpen(false)} onDeleted={onLogout} />}
      </header>
      <div className="layout">
        <main className="main-chat">
          {!sel ? (
            <div className="empty-chat">Select a room or contact on the right</div>
          ) : (
            <>
              <div className="chat-head">
                <h2>{sel.title}</h2>
                {sel.frozen && <span className="frozen-tag">Read-only</span>}
              </div>
              <div
                className="msg-list"
                ref={listRef}
                onScroll={() => {
                  const el = listRef.current;
                  if (!el) return;
                  atBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
                  if (el.scrollTop < 120 && cursor && !loadingOlderRef.current) {
                    void loadOlder();
                  }
                }}
              >
                {cursor && (
                  <button
                    type="button"
                    className="load-more"
                    disabled={loadingOlder}
                    onClick={() => void loadOlder()}
                  >
                    {loadingOlder ? "Loading..." : "Load older"}
                  </button>
                )}
                {messages.map((m) => (
                  <div key={m.id} className="msg">
                    {m.replyTo && (
                      <div className="reply-quote">
                        {m.replyTo.authorUsername}: {m.replyTo.text.slice(0, 120)}
                      </div>
                    )}
                    <div className="msg-meta">
                      <strong>{m.authorUsername || "—"}</strong>
                      <span className="time">{new Date(m.createdAt).toLocaleString()}</span>
                      {m.editedAt && <span className="edited">edited</span>}
                    </div>
                    <div className="msg-body">{m.text}</div>
                    {m.attachments.map((a) => (
                      <div key={a.id} className="att">
                        <a href={`/api/files/${a.id}`} target="_blank" rel="noreferrer">
                          {a.originalName}
                        </a>
                        {a.comment && <div className="att-comment">{a.comment}</div>}
                      </div>
                    ))}
                    <div className="msg-actions">
                      <button type="button" onClick={() => setReplyTo(m)}>
                        Reply
                      </button>
                      {m.authorId === user.id && !sel.frozen && (
                        <button
                          type="button"
                          onClick={() => {
                            setInputDialog({
                              title: "Edit message",
                              message: "Update message text",
                              initialValue: m.text,
                              confirmLabel: "Save",
                              onConfirm: async (value) => {
                                await api(`/api/messages/${m.id}`, {
                                  method: "PATCH",
                                  body: JSON.stringify({ text: value }),
                                });
                              },
                            });
                          }}
                        >
                          Edit
                        </button>
                      )}
                      {(m.authorId === user.id || (sel.kind === "room" && roomDetail?.iAmAdmin)) && (
                        <button
                          type="button"
                          onClick={() => {
                            setConfirmDialog({
                              title: "Delete message",
                              message: "This action is permanent.",
                              confirmLabel: "Delete",
                              onConfirm: async () => {
                                await api(`/api/messages/${m.id}`, { method: "DELETE" });
                                setMessages((prev) => prev.filter((x) => x.id !== m.id));
                              },
                            });
                          }}
                        >
                          Delete
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
              <div className="composer">
                {replyTo && (
                  <div className="reply-bar">
                    Replying to {replyTo.authorUsername}: {replyTo.text.slice(0, 80)}
                    <button type="button" onClick={() => setReplyTo(null)}>
                      x
                    </button>
                  </div>
                )}
                {pendingFiles.length > 0 && (
                  <div className="pending-files">
                    {pendingFiles.map((p) => (
                      <div key={p.draftPath} className="pending-file-item">
                        <span>{p.originalName}</span>
                        <input
                          type="text"
                          placeholder="Optional comment"
                          value={p.comment}
                          onChange={(e) => {
                            const value = e.target.value;
                            setPendingFiles((prev) =>
                              prev.map((x) => (x.draftPath === p.draftPath ? { ...x, comment: value } : x)),
                            );
                          }}
                        />
                      </div>
                    ))}
                    <button type="button" onClick={() => setPendingFiles([])}>
                      Clear
                    </button>
                  </div>
                )}
                <textarea
                  value={composer}
                  onChange={(e) => setComposer(e.target.value)}
                  onPaste={onPaste}
                  placeholder={sel.frozen ? "Chat is read-only" : "Message…"}
                  disabled={Boolean(sel.frozen)}
                  rows={3}
                />
                <div className="composer-row">
                  <label className="file-btn">
                    Attach
                    <input
                      type="file"
                      multiple
                      hidden
                      onChange={(e) => void onPickFiles(e.target.files)}
                    />
                  </label>
                  <button type="button" disabled={Boolean(sel.frozen)} onClick={() => void sendMessage()}>
                    Send
                  </button>
                </div>
              </div>
            </>
          )}
        </main>
        <aside className="sidebar">
          <h2>My rooms</h2>
          <div className="side-scroll">
            {mineRooms.map((r) => (
              <div
                key={r.id}
                className={`item ${sel?.kind === "room" && sel.id === r.id ? "active" : ""}`}
                onClick={() => void openRoom(r.id, r.name)}
              >
                {r.name}
                {(unreadR[r.id] ?? 0) > 0 && <span className="badge">{unreadR[r.id]}</span>}
              </div>
            ))}
          </div>
          <CreateRoomForm onCreated={() => void refreshLists()} />
          <h2>Public rooms</h2>
          <input className="search" value={pubQ} onChange={(e) => setPubQ(e.target.value)} placeholder="Search" />
          <div className="side-scroll small">
            {publicRooms.map((r) => (
              <div key={r.id} className="item row">
                <span>
                  {r.name} ({r.memberCount})
                </span>
                <button type="button" onClick={() => void openRoom(r.id, r.name)}>
                  Open
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    await api(`/api/rooms/${r.id}/join`, { method: "POST" });
                    void refreshLists();
                  }}
                >
                  Join
                </button>
              </div>
            ))}
          </div>
          <h2>Contacts</h2>
          <div className="side-scroll">
            {friends.map((f) => (
              <div key={f.id} className="item row">
                <span>
                  {f.username}{" "}
                  <small className="pr">{presence[f.id] === "online" ? "●" : presence[f.id] === "afk" ? "◐" : "○"}</small>
                </span>
                <button
                  type="button"
                  onClick={async () => {
                    const r = await api<{ threadId: string; frozen: boolean; other: { username: string } }>(
                      "/api/social/direct/open",
                      { method: "POST", body: JSON.stringify({ username: f.username }) },
                    );
                    if (r.ok && r.data) void openDm(r.data.threadId, r.data.other.username, r.data.frozen);
                  }}
                >
                  Chat
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setConfirmDialog({
                      title: `Ban ${f.username}`,
                      message: "They will no longer be able to message you.",
                      confirmLabel: "Ban",
                      onConfirm: async () => {
                        await api("/api/social/user-bans", {
                          method: "POST",
                          body: JSON.stringify({ userId: f.id }),
                        });
                        void refreshLists();
                      },
                    });
                  }}
                >
                  Ban
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    await api(`/api/social/friends/${f.id}`, { method: "DELETE" });
                    void refreshLists();
                  }}
                >
                  Remove
                </button>
              </div>
            ))}
          </div>
          <FriendRequestForm onSent={() => void refreshLists()} />
          <h2>Direct</h2>
          <div className="side-scroll">
            {dms.map((d) => (
              <div
                key={d.threadId}
                className={`item ${sel?.kind === "dm" && sel.id === d.threadId ? "active" : ""}`}
                onClick={() => void openDm(d.threadId, d.other.username, d.frozen)}
              >
                {d.other.username}
                {(unreadD[d.threadId] ?? 0) > 0 && <span className="badge">{unreadD[d.threadId]}</span>}
              </div>
            ))}
          </div>
          {incomingFr.length > 0 && (
            <>
              <h2>Friend requests</h2>
              {incomingFr.map((q) => (
                <div key={q.id} className="item row">
                  {q.fromUser.username}
                  <button type="button" onClick={() => void api(`/api/social/friends/requests/${q.id}/accept`, { method: "POST" }).then(() => refreshLists())}>
                    OK
                  </button>
                  <button type="button" onClick={() => void api(`/api/social/friends/requests/${q.id}/decline`, { method: "POST" }).then(() => refreshLists())}>
                    No
                  </button>
                </div>
              ))}
            </>
          )}
          {roomInv.length > 0 && (
            <>
              <h2>Room invites</h2>
              {roomInv.map((i) => (
                <div key={i.id} className="item row">
                  {i.room.name} from {i.inviter.username}
                  <button type="button" onClick={() => void api(`/api/rooms/invitations/${i.id}/accept`, { method: "POST" }).then(() => refreshLists())}>
                    Join
                  </button>
                </div>
              ))}
            </>
          )}
          {sel?.kind === "room" && roomDetail && <RoomMembersPanel room={roomDetail} presence={presence} />}
          {sel?.kind === "room" && roomDetail && (
            <RoomAdminPanel
              room={roomDetail}
              userId={user.id}
              onRefresh={() => void openRoom(sel.id, sel.title)}
              onRequestConfirm={setConfirmDialog}
              onRequestFriend={async (username) => {
                await api("/api/social/friends/request", {
                  method: "POST",
                  body: JSON.stringify({ username }),
                });
                void refreshLists();
              }}
              presence={presence}
            />
          )}
        </aside>
      </div>
      {confirmDialog && (
        <ConfirmActionModal
          title={confirmDialog.title}
          message={confirmDialog.message}
          confirmLabel={confirmDialog.confirmLabel}
          onCancel={() => setConfirmDialog(null)}
          onConfirm={async () => {
            await confirmDialog.onConfirm();
            setConfirmDialog(null);
          }}
        />
      )}
      {inputDialog && (
        <InputActionModal
          title={inputDialog.title}
          message={inputDialog.message}
          initialValue={inputDialog.initialValue}
          confirmLabel={inputDialog.confirmLabel}
          onCancel={() => setInputDialog(null)}
          onConfirm={async (value) => {
            await inputDialog.onConfirm(value);
            setInputDialog(null);
          }}
        />
      )}
    </div>
  );
}

function CreateRoomForm({ onCreated }: { onCreated: () => void }) {
  const [name, setName] = useState("");
  const [desc, setDesc] = useState("");
  const [vis, setVis] = useState<"public" | "private">("public");
  return (
    <form
      className="mini-form"
      onSubmit={async (e) => {
        e.preventDefault();
        const r = await api("/api/rooms", {
          method: "POST",
          body: JSON.stringify({ name, description: desc, visibility: vis }),
        });
        if (r.ok) {
          setName("");
          setDesc("");
          onCreated();
        } else alert(r.error);
      }}
    >
      <h2>New room</h2>
      <input placeholder="Name" value={name} onChange={(e) => setName(e.target.value)} required />
      <input placeholder="Description" value={desc} onChange={(e) => setDesc(e.target.value)} />
      <select value={vis} onChange={(e) => setVis(e.target.value as "public" | "private")}>
        <option value="public">Public</option>
        <option value="private">Private</option>
      </select>
      <button type="submit">Create</button>
    </form>
  );
}

function FriendRequestForm({ onSent }: { onSent: () => void }) {
  const [u, setU] = useState("");
  const [message, setMessage] = useState("");
  return (
    <form
      className="mini-form"
      onSubmit={async (e) => {
        e.preventDefault();
        const r = await api("/api/social/friends/request", {
          method: "POST",
          body: JSON.stringify({ username: u, message }),
        });
        if (r.ok) {
          setU("");
          setMessage("");
          onSent();
        } else alert(r.error);
      }}
    >
      <h2>Add friend</h2>
      <input placeholder="Username" value={u} onChange={(e) => setU(e.target.value)} />
      <input
        placeholder="Optional message"
        value={message}
        onChange={(e) => setMessage(e.target.value)}
      />
      <button type="submit">Send request</button>
    </form>
  );
}

function AccountModal({ onClose, onDeleted }: { onClose: () => void; onDeleted: () => void }) {
  const [curPw, setCurPw] = useState("");
  const [newPw, setNewPw] = useState("");
  const [sessions, setSessions] = useState<
    { id: string; userAgent: string | null; ip: string | null; createdAt: string; isCurrent: boolean }[]
  >([]);
  const [delPw, setDelPw] = useState("");

  useEffect(() => {
    void (async () => {
      const r = await api<{ sessions: typeof sessions }>("/api/sessions");
      if (r.ok && r.data) setSessions(r.data.sessions);
    })();
  }, []);

  return (
    <div className="modal-back" role="dialog" aria-modal="true">
      <div className="modal">
        <h2>Account</h2>
        <button type="button" className="close-x" onClick={onClose}>
          Close
        </button>
        <h3>Change password</h3>
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            const r = await api("/api/auth/password", {
              method: "POST",
              body: JSON.stringify({ currentPassword: curPw, newPassword: newPw }),
            });
            alert(r.ok ? "Password updated" : r.error);
            if (r.ok) {
              setCurPw("");
              setNewPw("");
            }
          }}
        >
          <input type="password" placeholder="Current" value={curPw} onChange={(e) => setCurPw(e.target.value)} required />
          <input type="password" placeholder="New (min 8)" value={newPw} onChange={(e) => setNewPw(e.target.value)} required />
          <button type="submit">Update</button>
        </form>
        <h3>Sessions</h3>
        <ul className="sess-list">
          {sessions.map((s) => (
            <li key={s.id}>
              <small>{s.isCurrent ? "This device · " : ""}</small>
              {s.userAgent?.slice(0, 60) || "Unknown"} — {s.ip || "?"}
              {!s.isCurrent && (
                <button
                  type="button"
                  onClick={async () => {
                    await api(`/api/sessions/${s.id}`, { method: "DELETE" });
                    setSessions((x) => x.filter((z) => z.id !== s.id));
                  }}
                >
                  Revoke
                </button>
              )}
            </li>
          ))}
        </ul>
        <h3>Delete account</h3>
        <p className="warn">Owned rooms and their data will be removed. Confirm with password.</p>
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            const r = await api("/api/account", { method: "DELETE", body: JSON.stringify({ password: delPw }) });
            if (r.ok) onDeleted();
            else alert(r.error);
          }}
        >
          <input type="password" placeholder="Password" value={delPw} onChange={(e) => setDelPw(e.target.value)} required />
          <button type="submit">Delete account</button>
        </form>
      </div>
    </div>
  );
}

function RoomMembersPanel({
  room,
  presence,
}: {
  room: RoomDetail;
  presence: PresenceMap;
}) {
  return (
    <div className="room-members-panel">
      <h2>Room members</h2>
      <div className="room-members-list">
        {room.members.map((m) => (
          <div key={m.userId} className="item row">
            <span>
              {m.username}
              {m.role === "owner" ? " (owner)" : m.role === "admin" ? " (admin)" : ""}
            </span>
            <small className="pr">
              {presence[m.userId] === "online" ? "●" : presence[m.userId] === "afk" ? "◐" : "○"}
            </small>
          </div>
        ))}
      </div>
    </div>
  );
}

function RoomAdminPanel({
  room,
  userId,
  onRefresh,
  onRequestConfirm,
  onRequestFriend,
  presence,
}: {
  room: RoomDetail;
  userId: string;
  onRefresh: () => void;
  onRequestConfirm: React.Dispatch<React.SetStateAction<ConfirmDialogState | null>>;
  onRequestFriend: (username: string) => Promise<void>;
  presence: PresenceMap;
}) {
  if (!room.iAmAdmin) return null;
  return (
    <div className="admin-panel">
      <h2>Room admin</h2>
      {room.iAmOwner && (
        <button
          type="button"
          onClick={() => {
            onRequestConfirm({
              title: "Delete room",
              message: "All room messages and attachments will be permanently removed.",
              confirmLabel: "Delete",
              onConfirm: async () => {
                await api(`/api/rooms/${room.id}`, { method: "DELETE" });
                window.location.reload();
              },
            });
          }}
        >
          Delete room
        </button>
      )}
      <button type="button" onClick={() => onRefresh()}>
        Refresh members
      </button>
      <h3>Members</h3>
      {room.members
        .filter((m) => m.userId !== userId && m.userId !== room.ownerId)
        .map((m) => (
          <div key={m.userId} className="item row">
            <span>
              {m.username}{" "}
              <small className="pr">
                {presence[m.userId] === "online" ? "●" : presence[m.userId] === "afk" ? "◐" : "○"}
              </small>
            </span>
            <button
              type="button"
              onClick={async () => {
                await api(`/api/rooms/${room.id}/remove-member`, {
                  method: "POST",
                  body: JSON.stringify({ userId: m.userId }),
                });
                onRefresh();
              }}
            >
              Remove
            </button>
            <button
              type="button"
              onClick={async () => {
                await api(`/api/rooms/${room.id}/ban`, {
                  method: "POST",
                  body: JSON.stringify({ userId: m.userId }),
                });
                onRefresh();
              }}
            >
              Ban
            </button>
            <button
              type="button"
              onClick={async () => {
                const promote = m.role !== "admin";
                await api(`/api/rooms/${room.id}/admins`, {
                  method: "POST",
                  body: JSON.stringify({ userId: m.userId, promote }),
                });
                onRefresh();
              }}
            >
              {m.role === "admin" ? "Demote" : "Make admin"}
            </button>
            <button
              type="button"
              onClick={async () => {
                await onRequestFriend(m.username);
              }}
            >
              Add friend
            </button>
          </div>
        ))}
      {room.bans && room.bans.length > 0 && (
        <>
          <h3>Banned</h3>
          {room.bans.map((b) => (
            <div key={b.userId} className="item row">
              {b.userId}
              <button
                type="button"
                onClick={async () => {
                  await api(`/api/rooms/${room.id}/ban/${b.userId}`, { method: "DELETE" });
                  onRefresh();
                }}
              >
                Unban
              </button>
            </div>
          ))}
        </>
      )}
      {room.visibility === "private" && (
        <form
          className="mini-form"
          onSubmit={async (e) => {
            e.preventDefault();
            const fd = new FormData(e.currentTarget);
            const username = String(fd.get("invu") || "");
            await api(`/api/rooms/${room.id}/invite`, {
              method: "POST",
              body: JSON.stringify({ username }),
            });
            (e.currentTarget as HTMLFormElement).reset();
          }}
        >
          <h3>Invite user</h3>
          <input name="invu" placeholder="Username" required />
          <button type="submit">Invite</button>
        </form>
      )}
    </div>
  );
}

function ConfirmActionModal({
  title,
  message,
  confirmLabel,
  onConfirm,
  onCancel,
}: {
  title: string;
  message: string;
  confirmLabel?: string;
  onConfirm: () => Promise<void>;
  onCancel: () => void;
}) {
  const [pending, setPending] = useState(false);

  return (
    <div className="modal-back" role="dialog" aria-modal="true">
      <div className="modal action-modal">
        <h2>{title}</h2>
        <p>{message}</p>
        <div className="modal-actions">
          <button type="button" onClick={onCancel} disabled={pending}>
            Cancel
          </button>
          <button
            type="button"
            className="danger"
            disabled={pending}
            onClick={async () => {
              setPending(true);
              try {
                await onConfirm();
              } finally {
                setPending(false);
              }
            }}
          >
            {pending ? "Working..." : confirmLabel || "Confirm"}
          </button>
        </div>
      </div>
    </div>
  );
}

function InputActionModal({
  title,
  message,
  initialValue,
  confirmLabel,
  onConfirm,
  onCancel,
}: {
  title: string;
  message: string;
  initialValue: string;
  confirmLabel?: string;
  onConfirm: (value: string) => Promise<void>;
  onCancel: () => void;
}) {
  const [value, setValue] = useState(initialValue);
  const [pending, setPending] = useState(false);

  return (
    <div className="modal-back" role="dialog" aria-modal="true">
      <div className="modal action-modal">
        <h2>{title}</h2>
        <p>{message}</p>
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (!value.trim()) return;
            setPending(true);
            try {
              await onConfirm(value.trim());
            } finally {
              setPending(false);
            }
          }}
        >
          <input value={value} onChange={(e) => setValue(e.target.value)} autoFocus />
          <div className="modal-actions">
            <button type="button" onClick={onCancel} disabled={pending}>
              Cancel
            </button>
            <button type="submit" disabled={pending || !value.trim()}>
              {pending ? "Saving..." : confirmLabel || "Save"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
