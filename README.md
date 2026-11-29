# ULTRON — Personal AI System & REST API

ULTRON is a personal AI assistant that runs locally on your machine with persistent storage (`data/store.json`), voice input/output, system context awareness, Gemini tool calling, and a clean REST API so you can connect any script, app, or automation to it.

## What Was Fixed & Upgraded

1. **Modern Gemini SDK & Interactions API (`@google/genai`)**:
   - Replaced deprecated `gemini-2.5-flash` and raw browser `fetch` calls with server-side `ai.interactions.create(...)` defaulting to the faster **`gemini-3.5-flash-lite`** model (with `gemini-3.8-flash` and `gemini-4-argon` options).
   - Automatic migration of legacy `gemini-2.5-*` model settings to `gemini-3.5-flash-lite`.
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

Use **Mic** to speak a command: start recording, speak, then tap **Stop**. ULTRON sends the short recording to Gemini for transcription. For hands-free use, tap **Wake** once per page visit, allow microphone access, then say **“Hey ULTRON, [your request]”**. Wake mode uses the browser's continuous speech-recognition service to hear the wake phrase, so the browser may process microphone audio and this feature needs a compatible browser and internet access; keep the tab open. If wake recognition reports a network error, use **Mic** instead.

## Private Account Analysis

Account connections appear only in **Settings → Connected accounts**. They are read-only: ULTRON can analyze Gmail, Google Calendar, YouTube, and supported Instagram Creator/Business accounts, but cannot send email, change events, or publish posts. When you ask for account analysis, a limited set of matching account results is sent to Gemini; raw results are not kept in chat tool logs, while ULTRON's response remains in the normal chat history.

Connections require OAuth app credentials; ULTRON does not collect account passwords:

1. In Google Cloud, enable the Gmail API, Google Calendar API, and YouTube Data API v3. Create an OAuth client ID of type **Web application**, add `http://localhost:3000/api/integrations/google/callback` as an authorized redirect URI, and configure the OAuth consent screen/test user.
2. In Meta for Developers, create an app with Instagram Graph API and the required Facebook Login permissions. Add `http://localhost:3000/api/integrations/instagram/callback` as a valid OAuth redirect URI. Instagram must be a Creator or Business account linked to a Facebook Page; ordinary personal profiles are not available through the official API.
3. Copy `.env.example` to `.env`, add the Google and Meta app credentials you want to use, and set `ULTRON_TOKEN_ENCRYPTION_KEY` to a new 32-byte random key in hexadecimal. Restart ULTRON, open **Settings → Connected accounts**, and authorize each provider. Do not share or commit `.env`.

Google OAuth grants read-only access to email snippets/headers, calendar events, and YouTube channel/recent-video statistics. Instagram analysis reads recent media and its available engagement counts. Account credentials are AES-256-GCM encrypted in the local data store. These connections require a persistent Node server; the browser-only and serverless modes cannot retain the OAuth state and local encrypted credentials. If your persistent server uses a different stable origin, set `ULTRON_PUBLIC_URL` and register the matching callback URLs with each provider.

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
| `POST` | `/api/tts` | Synthesize studio speech (`audio/wav` base64) via the faster `gemini-3.8-flash-lite-tts` model by default |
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
| `GET` | `/api/integrations` | Read connection status for Google and Instagram |
| `POST` | `/api/integrations/:provider/connect` | Start Google or Instagram OAuth authorization |
| `GET` | `/api/integrations/:provider/callback` | OAuth callback for the provider |
| `DELETE` | `/api/integrations/:provider` | Remove ULTRON's locally saved provider credentials |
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
