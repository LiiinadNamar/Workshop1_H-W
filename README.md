# Worsh Chat

A classic web chat application for the workshop: accounts, rooms (public/private), direct messages, friends, file sharing, moderation, persistent history, presence (online/AFK/offline), and multi-tab support.

## Assignment Compliance

This project satisfies the key runtime requirement:

- it starts from the repository root using `docker compose up`
- it brings up `db` (PostgreSQL), `api` (Node/Express/Socket.IO), and `web` (Nginx + built frontend)

Repository publication is still an organizational submission step:

- the repository must be public on GitHub/GitLab

## Stack

- Frontend: React + TypeScript + Vite
- Backend: Node.js + Express + TypeScript + Socket.IO
- DB: PostgreSQL + Prisma
- Runtime: Docker Compose

## Features

Implemented:

- registration/login/logout, password change, password reset
- active sessions list and selective session revoke
- account deletion with cascade deletion of owned room data
- friends: requests, accept/decline, remove
- user-to-user ban with frozen direct messages
- rooms: create, public catalog and search, private invite, join/leave, delete
- room moderation: remove/ban/unban members, manage admins
- messages in rooms and DMs: reply, edit, delete
- persistent message history + infinite scroll
- attachments: file/image upload, clipboard paste, ACL-protected download
- unread counters for rooms/DMs
- presence: automatic online/AFK/offline + manual status (`Auto/Online/AFK/Offline`)
- correct multi-tab behavior, including re-join after reconnect

## Quick Start (Docker)

Run all commands from the repository root.

1. Prepare environment variables:

```bash
cp .env.example .env
```

2. Start services:

```bash
docker compose up --build
```

3. Open the application:

`http://localhost:8080`

Defaults:

- `WEB_PORT=8080`
- API is available through the Nginx proxy: `/api/*`
- Socket.IO: `/socket.io/`

## Environment Variables

File: `.env`

- `SESSION_SECRET` - a long random string (32+ characters recommended)
- `WEB_PORT` - external frontend port (default `8080`)

Current compose defaults:

- PostgreSQL: `chat/chat`, DB `chat`
- `DATABASE_URL=postgresql://chat:chat@db:5432/chat`
- `UPLOAD_DIR=/data/uploads`

## Smoke Check After Start

Health check:

```bash
curl http://localhost:8080/api/health
```

Expected response:

```json
{"ok":true}
```

Check container status:

```bash
docker compose ps
```

## Stop / Cleanup

Stop services:

```bash
docker compose down
```

Stop and remove volumes (resets DB and uploaded files):

```bash
docker compose down -v
```

## Local Development (Without Docker)

Requirements:

- Node.js 20+
- PostgreSQL

Backend:

```bash
cd backend
npm install
npm run db:generate
npm run dev
```

Frontend:

```bash
cd frontend
npm install
npm run dev
```

## Notes And Known Scope

- This is a workshop project focused on a classic web chat scenario.
- Some enterprise features (for example OAuth/2FA/push notifications) are intentionally out of current scope.

## Submission Checklist

- project starts from root with `docker compose up`
- `http://localhost:8080/api/health` returns `{"ok":true}`
- repository is published as public on GitHub/GitLab
