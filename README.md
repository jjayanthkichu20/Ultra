# ULTRON — Personal AI System & REST API

ULTRON is a personal AI assistant that runs locally on your machine with persistent storage (`data/store.json`), voice input/output, system context awareness, Gemini tool calling, and a clean REST API so you can connect any script, app, or automation to it.

## What Was Fixed & Upgraded

1. **Modern Gemini SDK & Interactions API (`@google/genai`)**:
   - Replaced deprecated `gemini-2.5-flash` and raw browser `fetch` calls with server-side `ai.interactions.create(...)` defaulting to **`gemini-3.8-flash`** (with `gemini-4-argon` and `gemini-3.5-flash-lite` options).
   - Automatic migration of legacy `gemini-2.5-*` model settings to `gemini-3.8-flash`.
   - Automatic recovery if a `previous_interaction_id` expires.
2. **True Personalization & System Integration**:
   - Replaced hardcoded YouTube creator prompts with editable personal profile fields (Name, Nickname, Role, Goals, Persona, Custom Instructions).
   - Built-in Gemini tool calling (`get_system_context`, `manage_tasks`, `manage_memory`, `manage_notes`) so Ultron can read your live system status and update your tasks, memories, and notes on disk.
3. **Workflow & UI Bug Fixes**:
   - Fixed message history loss on API failure and added a **Retry** button on failed messages.
   - Fixed `speechSynthesis` voice loading, long-text truncation, and cancel/error orb state races.
   - Fixed `SpeechRecognition` mic toggle state and expected `"aborted"` / `"no-speech"` handling.
   - Fixed markdown rendering (code blocks, inline code, lists, links) without XSS risk.
   - Added Cancel/Close buttons to Settings, memory deduplication, and multi-session chat switching.
4. **Local REST API**:
   - Ready-to-use HTTP API (`http://localhost:3000/api`) with optional `ULTRON_API_TOKEN` protection.

## Quick Start

1. Copy `.env.example` to `.env` and add your Gemini API key:
   ```powershell
   Copy-Item .env.example .env
   ```
   Edit `.env` and set `GEMINI_API_KEY=...` (or add it later in the UI **Settings** dialog).

2. Install dependencies and start ULTRON:
   ```powershell
   npm install
   npm start
   ```

3. Open **http://localhost:3000** in Chrome or Edge.

## Go Live from GitHub

This repository works with **both** hosting options:

### Option 1: Full-Stack Live (UI + Backend REST API) on Vercel (Recommended)
1. Push this folder to your GitHub repository.
2. Import the repository on **Vercel** (`vercel.json` and `api/index.js` are already configured).
3. Add `GEMINI_API_KEY` (and optional `ULTRON_API_TOKEN`) in Vercel **Project Settings -> Environment Variables**.
4. Every push to `main` deploys both the Ultron web UI and `/api/*` endpoints live.

### Option 2: Static Web UI on GitHub Pages
1. Push this repository to GitHub (`main` branch).
2. In GitHub **Settings -> Pages**, set **Source** to **Deploy from a branch**, select **`main`** and **`/docs`**, and click **Save**.
3. Open your GitHub Pages URL (`https://<your-username>.github.io/Ultra/`) and paste your Gemini API key in **Settings** (it automatically runs in Browser Standalone Mode when no `/api` server is present).

## REST API Reference

Base URL: `http://localhost:3000/api`

If `ULTRON_API_TOKEN` is set in `.env`, pass `Authorization: Bearer <token>` or `x-ultron-token: <token>` on all requests except `/api/health`.

| Method | Endpoint | Description |
| --- | --- | --- |
| `GET` | `/api/health` | Server health, active model, key status, and system summary |
| `GET` | `/api/system` | Live OS, hostname, local time, CPU, RAM, and item counts |
| `POST` | `/api/chat` | Send `{ "message": "...", "sessionId": "..." }` and receive Ultron's reply + tool actions |
| `POST` | `/api/tts` | Synthesize studio speech (`audio/wav` base64) via `gemini-3.8-flash-tts` |
| `POST` | `/api/tts/design` | Create and save a custom designed voice via Gemini Voice Design |
| `GET` / `POST` | `/api/tasks` | List or create tasks |
| `PATCH` / `DELETE` | `/api/tasks/:id` | Update (`done`, `text`, `priority`) or delete a task |
| `GET` / `POST` | `/api/memory` | List or save personal memory facts (deduplicated) |
| `DELETE` | `/api/memory/:id` | Forget a memory |
| `GET` / `POST` | `/api/notes` | List or save personal notes |
| `DELETE` | `/api/notes/:id` | Delete a note |
| `GET` / `POST` | `/api/sessions` | List or create chat sessions |
| `GET` / `DELETE` | `/api/sessions/:id` | Get full message history or delete a session |
| `GET` / `PUT` | `/api/settings` | Read (key masked) or update personalization settings |
| `POST` | `/api/reset` | Erase all stored local data |

### Example: Connect from PowerShell

```powershell
Invoke-RestMethod -Uri "http://localhost:3000/api/chat" `
  -Method Post `
  -ContentType "application/json" `
  -Body '{"message": "Add a task to back up my project tonight"}'
```

### Example: Connect from JavaScript / Node

```js
const res = await fetch("http://localhost:3000/api/chat", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ message: "What are my open tasks?" }),
});
const data = await res.json();
console.log(data.reply);
```
