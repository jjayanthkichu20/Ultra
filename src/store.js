import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const DEPRECATED_MODEL_RE = /^gemini-(1\.0|1\.5|2\.0|2\.5)-/i;
export const DEFAULT_MODEL = "gemini-3.5-flash-lite";

export function normalizeModel(model) {
  const raw = typeof model === "string" ? model.trim() : "";
  if (!raw) return { model: DEFAULT_MODEL, migrated: false };
  if (DEPRECATED_MODEL_RE.test(raw)) {
    return { model: DEFAULT_MODEL, migrated: true, previous: raw };
  }
  return { model: raw, migrated: false };
}

function uid(prefix = "id") {
  return `${prefix}_${crypto.randomBytes(6).toString("hex")}`;
}

function defaultState() {
  const { model } = normalizeModel(process.env.ULTRON_MODEL || DEFAULT_MODEL);
  return {
    settings: {
      apiKey: "",
      model,
      name: "",
      nickname: "",
      role: "",
      goals: "",
      persona:
        "Warm, sharp, proactive personal AI assistant tailored to your daily workflow, system tasks, coding, notes, and personal goals.",
      customInstructions: "",
      lang: "en-IN",
      voiceEngine: "gemini-tts",
      ttsModel: "gemini-3.8-flash-lite-tts",
      ttsVoice: "Charon",
      ttsStyle: "calm, confident, articulate personal AI assistant",
      memOn: true,
      voiceOn: true,
    },
    tasks: [],
    memory: [],
    notes: [],
    sessions: [],
    integrations: {},
  };
}

function maskKey(key) {
  if (!key || typeof key !== "string") return "";
  const trimmed = key.trim();
  if (trimmed.length <= 8) return "****";
  return `${trimmed.slice(0, 4)}...${trimmed.slice(-4)}`;
}

/**
 * Creates a persistent JSON-backed store for Ultron's settings, tasks, memory, notes, and chat sessions.
 */
export function createStore(filePath) {
  const resolvedPath = path.resolve(filePath);
  fs.mkdirSync(path.dirname(resolvedPath), { recursive: true });

  let state = loadFromDisk();

  function loadFromDisk() {
    const base = defaultState();
    if (!fs.existsSync(resolvedPath)) {
      return base;
    }
    try {
      const raw = fs.readFileSync(resolvedPath, "utf8");
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object") return base;
      const mergedSettings = { ...base.settings, ...(parsed.settings || {}) };
      mergedSettings.model = normalizeModel(mergedSettings.model).model;
      return {
        settings: mergedSettings,
        tasks: Array.isArray(parsed.tasks) ? parsed.tasks : [],
        memory: Array.isArray(parsed.memory) ? parsed.memory : [],
        notes: Array.isArray(parsed.notes) ? parsed.notes : [],
        sessions: Array.isArray(parsed.sessions) ? parsed.sessions : [],
        integrations:
          parsed.integrations && typeof parsed.integrations === "object" && !Array.isArray(parsed.integrations)
            ? parsed.integrations
            : {},
      };
    } catch {
      return base;
    }
  }

  function persist() {
    const tmpPath = `${resolvedPath}.${process.pid}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(state, null, 2), "utf8");
    fs.renameSync(tmpPath, resolvedPath);
  }

  function resolveApiKey(overrideKey = "") {
    const cleanOverride = typeof overrideKey === "string" ? overrideKey.trim() : "";
    if (cleanOverride) return { apiKey: cleanOverride, source: "request" };
    const envKey = (process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || "").trim();
    if (envKey) return { apiKey: envKey, source: "env" };
    const savedKey = (state.settings.apiKey || "").trim();
    if (savedKey) return { apiKey: savedKey, source: "settings" };
    return { apiKey: "", source: "none" };
  }

  function getPublicSettings() {
    const { apiKey, source } = resolveApiKey();
    const { apiKey: _secret, ...rest } = state.settings;
    return {
      ...rest,
      hasApiKey: Boolean(apiKey),
      apiKeySource: source,
      apiKeyPreview: maskKey(apiKey),
    };
  }

  function updateSettings(patch = {}) {
    const next = { ...state.settings };
    const stringFields = [
      "name",
      "nickname",
      "role",
      "goals",
      "persona",
      "customInstructions",
      "lang",
      "voiceEngine",
      "ttsModel",
      "ttsVoice",
      "ttsStyle",
    ];
    for (const field of stringFields) {
      if (typeof patch[field] === "string") {
        next[field] = patch[field].trim();
      }
    }
    if (typeof patch.model === "string") {
      next.model = normalizeModel(patch.model).model;
    }
    if (typeof patch.memOn === "boolean") next.memOn = patch.memOn;
    if (typeof patch.voiceOn === "boolean") next.voiceOn = patch.voiceOn;
    if (typeof patch.apiKey === "string") {
      next.apiKey = patch.apiKey.trim();
    } else if (patch.clearApiKey === true) {
      next.apiKey = "";
    }
    state.settings = next;
    persist();
    return getPublicSettings();
  }

  /* ---------- Tasks ---------- */
  function listTasks() {
    return state.tasks;
  }

  function addTask({ text, priority = "normal" }) {
    const clean = typeof text === "string" ? text.trim() : "";
    if (!clean) throw new Error("Task text is required.");
    const allowedPriorities = new Set(["low", "normal", "high"]);
    const item = {
      id: uid("tsk"),
      text: clean,
      done: false,
      priority: allowedPriorities.has(priority) ? priority : "normal",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    state.tasks.unshift(item);
    persist();
    return item;
  }

  function updateTask(id, patch = {}) {
    const task = state.tasks.find((t) => t.id === id);
    if (!task) return null;
    if (typeof patch.text === "string" && patch.text.trim()) {
      task.text = patch.text.trim();
    }
    if (typeof patch.done === "boolean") {
      task.done = patch.done;
    }
    if (typeof patch.priority === "string" && ["low", "normal", "high"].includes(patch.priority)) {
      task.priority = patch.priority;
    }
    task.updatedAt = new Date().toISOString();
    persist();
    return task;
  }

  function deleteTask(id) {
    const idx = state.tasks.findIndex((t) => t.id === id);
    if (idx === -1) return false;
    state.tasks.splice(idx, 1);
    persist();
    return true;
  }

  /* ---------- Memory ---------- */
  function listMemory() {
    return state.memory;
  }

  function addMemory({ text, category = "general" }) {
    const clean = typeof text === "string" ? text.trim() : "";
    if (!clean) throw new Error("Memory text is required.");
    const duplicate = state.memory.find(
      (m) => m.text.toLowerCase() === clean.toLowerCase()
    );
    if (duplicate) {
      return { item: duplicate, deduplicated: true };
    }
    const item = {
      id: uid("mem"),
      text: clean,
      category: typeof category === "string" && category.trim() ? category.trim() : "general",
      createdAt: new Date().toISOString(),
    };
    state.memory.unshift(item);
    persist();
    return { item, deduplicated: false };
  }

  function deleteMemory(id) {
    const idx = state.memory.findIndex((m) => m.id === id);
    if (idx === -1) return false;
    state.memory.splice(idx, 1);
    persist();
    return true;
  }

  /* ---------- Notes ---------- */
  function listNotes() {
    return state.notes;
  }

  function addNote({ title, content }) {
    const cleanTitle = typeof title === "string" ? title.trim() : "";
    const cleanContent = typeof content === "string" ? content.trim() : "";
    if (!cleanTitle && !cleanContent) throw new Error("Note title or content is required.");
    const item = {
      id: uid("nte"),
      title: cleanTitle || cleanContent.slice(0, 48),
      content: cleanContent,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    state.notes.unshift(item);
    persist();
    return item;
  }

  function deleteNote(id) {
    const idx = state.notes.findIndex((n) => n.id === id);
    if (idx === -1) return false;
    state.notes.splice(idx, 1);
    persist();
    return true;
  }

  /* ---------- Sessions ---------- */
  function listSessions() {
    return state.sessions.map((s) => ({
      id: s.id,
      title: s.title,
      messageCount: s.messages.length,
      createdAt: s.createdAt,
      updatedAt: s.updatedAt,
    }));
  }

  function getSession(id) {
    return state.sessions.find((s) => s.id === id) || null;
  }

  function getOrCreateSession(id) {
    if (id) {
      const existing = getSession(id);
      if (existing) return existing;
    }
    const session = {
      id: id && typeof id === "string" ? id : uid("ses"),
      title: "New chat",
      previousInteractionId: null,
      messages: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    state.sessions.unshift(session);
    persist();
    return session;
  }

  function appendSessionTurn(sessionId, { userText, assistantText, interactionId = null, toolCalls = [] }) {
    const session = getOrCreateSession(sessionId);
    const now = new Date().toISOString();
    if (session.messages.length === 0 && userText) {
      session.title = userText.slice(0, 50) + (userText.length > 50 ? "…" : "");
    }
    session.messages.push(
      { id: uid("msg"), role: "user", text: userText, timestamp: now },
      {
        id: uid("msg"),
        role: "model",
        text: assistantText,
        timestamp: new Date().toISOString(),
        toolCalls: toolCalls.length ? toolCalls : undefined,
      }
    );
    if (session.messages.length > 80) {
      session.messages = session.messages.slice(-80);
    }
    if (interactionId !== undefined) {
      session.previousInteractionId = interactionId;
    }
    session.updatedAt = new Date().toISOString();
    persist();
    return session;
  }

  function clearSessionInteraction(sessionId) {
    const session = getSession(sessionId);
    if (!session) return;
    session.previousInteractionId = null;
    persist();
  }

  function deleteSession(id) {
    const idx = state.sessions.findIndex((s) => s.id === id);
    if (idx === -1) return false;
    state.sessions.splice(idx, 1);
    persist();
    return true;
  }

  function getIntegrationCredential(provider) {
    return state.integrations[provider] || null;
  }

  function setIntegrationCredential(provider, credential) {
    state.integrations[provider] = credential;
    persist();
  }

  function deleteIntegrationCredential(provider) {
    const existed = Object.hasOwn(state.integrations, provider);
    if (!existed) return false;
    delete state.integrations[provider];
    persist();
    return true;
  }

  function resetAll() {
    state = defaultState();
    persist();
    return {
      settings: getPublicSettings(),
      tasks: state.tasks,
      memory: state.memory,
      notes: state.notes,
      sessions: listSessions(),
    };
  }

  return {
    filePath: resolvedPath,
    resolveApiKey,
    getPublicSettings,
    updateSettings,
    listTasks,
    addTask,
    updateTask,
    deleteTask,
    listMemory,
    addMemory,
    deleteMemory,
    listNotes,
    addNote,
    deleteNote,
    listSessions,
    getSession,
    getOrCreateSession,
    appendSessionTurn,
    clearSessionInteraction,
    deleteSession,
    getIntegrationCredential,
    setIntegrationCredential,
    deleteIntegrationCredential,
    resetAll,
  };
}
