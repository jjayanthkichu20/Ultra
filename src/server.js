import "dotenv/config";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import cors from "cors";
import { createStore } from "./store.js";
import { createIntegrations } from "./integrations.js";
import { designVoice, getSystemInfo, runChat, synthesizeSpeech, transcribeAudio } from "./ultronAgent.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "..");

export function getDefaultStorePath() {
  if (process.env.VERCEL) {
    return path.join(os.tmpdir(), "ultron-data", "store.json");
  }
  return path.join(ROOT_DIR, "data", "store.json");
}

/**
 * Builds the Express application for ULTRON's REST API and web UI.
 */
export function createApp({
  store = createStore(getDefaultStorePath()),
  clientFactory,
  integrations: integrationsOverride,
  integrationOptions,
  apiToken = process.env.ULTRON_API_TOKEN || "",
} = {}) {
  const app = express();
  const integrations = integrationsOverride || createIntegrations({ store, ...integrationOptions });

  app.use(cors());
  app.use(express.json({ limit: "1mb" }));

  // Optional token protection for API calls when ULTRON_API_TOKEN is configured
  app.use("/api", (req, res, next) => {
    if (!apiToken || req.path === "/health" || /\/callback$/.test(req.path)) return next();
    const authHeader = req.get("authorization") || "";
    const bearer = authHeader.toLowerCase().startsWith("bearer ")
      ? authHeader.slice(7).trim()
      : "";
    const headerToken = req.get("x-ultron-token") || "";
    if (bearer === apiToken || headerToken === apiToken) {
      return next();
    }
    return res.status(401).json({
      error: "Unauthorized. Provide Authorization: Bearer <ULTRON_API_TOKEN> or x-ultron-token header.",
    });
  });

  app.get("/api/health", (req, res) => {
    const settings = store.getPublicSettings();
    res.json({
      ok: true,
      name: "ULTRON",
      version: "1.0.0",
      model: settings.model,
      hasApiKey: settings.hasApiKey,
      apiKeySource: settings.apiKeySource,
      tokenRequired: Boolean(apiToken),
      system: getSystemInfo(store),
    });
  });

  app.get("/api/bootstrap", (req, res) => {
    res.json({
      settings: store.getPublicSettings(),
      tasks: store.listTasks(),
      memory: store.listMemory(),
      notes: store.listNotes(),
      sessions: store.listSessions(),
      system: getSystemInfo(store),
    });
  });

  app.get("/api/system", (req, res) => {
    res.json(getSystemInfo(store));
  });

  /* ---------- Settings ---------- */
  app.get("/api/settings", (req, res) => {
    res.json(store.getPublicSettings());
  });

  app.put("/api/settings", (req, res) => {
    const updated = store.updateSettings(req.body || {});
    res.json(updated);
  });

  /* ---------- Read-only personal account integrations ---------- */
  app.get("/api/integrations", (_req, res) => {
    res.json(integrations.getStatus());
  });

  app.post("/api/integrations/:provider/connect", (req, res, next) => {
    try {
      res.json(integrations.startOAuth(req.params.provider));
    } catch (err) {
      next(err);
    }
  });

  app.get("/api/integrations/:provider/callback", async (req, res) => {
    let status = "error";
    let reason = "failed";
    try {
      if (req.query.error) {
        integrations.cancelOAuth(req.params.provider, req.query.state);
        reason = "denied";
      } else {
        await integrations.completeOAuth(req.params.provider, {
          state: req.query.state,
          code: req.query.code,
        });
        status = "connected";
        reason = "";
      }
    } catch (err) {
      reason = err.statusCode === 422 ? "account" : "failed";
    }
    const redirect = new URL("/", process.env.ULTRON_PUBLIC_URL || `http://localhost:${process.env.PORT || 3000}`);
    redirect.searchParams.set("integration", req.params.provider);
    redirect.searchParams.set("status", status);
    if (reason) redirect.searchParams.set("reason", reason);
    res.redirect(redirect.toString());
  });

  app.delete("/api/integrations/:provider", (req, res, next) => {
    try {
      res.json({ integrations: integrations.disconnect(req.params.provider) });
    } catch (err) {
      next(err);
    }
  });

  /* ---------- Tasks ---------- */
  app.get("/api/tasks", (req, res) => {
    res.json({ tasks: store.listTasks() });
  });

  app.post("/api/tasks", (req, res, next) => {
    try {
      const task = store.addTask(req.body || {});
      res.status(201).json({ task });
    } catch (err) {
      err.statusCode = 400;
      next(err);
    }
  });

  app.patch("/api/tasks/:id", (req, res) => {
    const task = store.updateTask(req.params.id, req.body || {});
    if (!task) return res.status(404).json({ error: "Task not found." });
    res.json({ task });
  });

  app.delete("/api/tasks/:id", (req, res) => {
    const ok = store.deleteTask(req.params.id);
    if (!ok) return res.status(404).json({ error: "Task not found." });
    res.json({ deleted: true, id: req.params.id });
  });

  /* ---------- Memory ---------- */
  app.get("/api/memory", (req, res) => {
    res.json({ memory: store.listMemory() });
  });

  app.post("/api/memory", (req, res, next) => {
    try {
      const result = store.addMemory(req.body || {});
      res.status(result.deduplicated ? 200 : 201).json(result);
    } catch (err) {
      err.statusCode = 400;
      next(err);
    }
  });

  app.delete("/api/memory/:id", (req, res) => {
    const ok = store.deleteMemory(req.params.id);
    if (!ok) return res.status(404).json({ error: "Memory not found." });
    res.json({ deleted: true, id: req.params.id });
  });

  /* ---------- Notes ---------- */
  app.get("/api/notes", (req, res) => {
    res.json({ notes: store.listNotes() });
  });

  app.post("/api/notes", (req, res, next) => {
    try {
      const note = store.addNote(req.body || {});
      res.status(201).json({ note });
    } catch (err) {
      err.statusCode = 400;
      next(err);
    }
  });

  app.delete("/api/notes/:id", (req, res) => {
    const ok = store.deleteNote(req.params.id);
    if (!ok) return res.status(404).json({ error: "Note not found." });
    res.json({ deleted: true, id: req.params.id });
  });

  /* ---------- Sessions ---------- */
  app.get("/api/sessions", (req, res) => {
    res.json({ sessions: store.listSessions() });
  });

  app.post("/api/sessions", (req, res) => {
    const session = store.getOrCreateSession();
    res.status(201).json({ session });
  });

  app.get("/api/sessions/:id", (req, res) => {
    const session = store.getSession(req.params.id);
    if (!session) return res.status(404).json({ error: "Session not found." });
    res.json({ session });
  });

  app.delete("/api/sessions/:id", (req, res) => {
    const ok = store.deleteSession(req.params.id);
    if (!ok) return res.status(404).json({ error: "Session not found." });
    res.json({ deleted: true, id: req.params.id });
  });

  /* ---------- Chat ---------- */
  app.post("/api/chat", async (req, res, next) => {
    try {
      const { message, sessionId, model, apiKey, useTools } = req.body || {};
      const result = await runChat({
        store,
        sessionId,
        message,
        modelOverride: model,
        apiKeyOverride: apiKey,
        useTools: useTools !== false,
        clientFactory,
        integrations,
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  app.post("/api/transcribe", async (req, res, next) => {
    try {
      const { audioBase64, mimeType } = req.body || {};
      const result = await transcribeAudio({ store, audioBase64, mimeType, clientFactory });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  /* ---------- Professional Studio Voice (Gemini 3.8 TTS) ---------- */
  app.post("/api/tts", async (req, res, next) => {
    try {
      const { text, voice, style, model, apiKey } = req.body || {};
      const result = await synthesizeSpeech({
        store,
        text,
        voiceOverride: voice,
        styleOverride: style,
        ttsModelOverride: model,
        apiKeyOverride: apiKey,
        clientFactory,
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  app.post("/api/tts/design", async (req, res, next) => {
    try {
      const { displayName, description, gender, languageCode, apiKey } = req.body || {};
      const result = await designVoice({
        store,
        displayName,
        description,
        gender,
        languageCode,
        apiKeyOverride: apiKey,
        clientFactory,
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  app.post("/api/reset", (req, res) => {
    const reset = store.resetAll();
    res.json({ ok: true, ...reset });
  });

  // Static frontend
  app.use(express.static(path.join(ROOT_DIR, "public")));

  // JSON fallback for unknown /api routes
  app.use("/api", (req, res) => {
    res.status(404).json({ error: `API endpoint not found: ${req.method} ${req.originalUrl}` });
  });

  // Centralized error handler
  app.use((err, req, res, _next) => {
    const status = err.statusCode || err.status || 500;
    const message = err.message || "Internal server error.";
    res.status(status).json({ error: message });
  });

  return app;
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);

if (isDirectRun) {
  const port = Number(process.env.PORT) || 3000;
  const app = createApp();
  app.listen(port, () => {
    console.log(`ULTRON running at http://localhost:${port}`);
    console.log(`REST API ready at http://localhost:${port}/api/health`);
  });
}
