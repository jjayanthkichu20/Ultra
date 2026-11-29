import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createStore, normalizeModel, DEFAULT_MODEL } from "../src/store.js";
import { createIntegrations } from "../src/integrations.js";
import { createApp, getDefaultStorePath } from "../src/server.js";
import vercelApp from "../api/index.js";

function createTestContext(opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ultron-test-"));
  const store = createStore(path.join(dir, "store.json"));
  const app = createApp({
    store,
    clientFactory: opts.clientFactory,
    integrations: opts.integrations,
    integrationOptions: opts.integrationOptions,
    apiToken: opts.apiToken || "",
  });
  return { dir, store, app };
}

async function withServer(app, fn) {
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  try {
    await fn(baseUrl);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test("normalizeModel migrates deprecated models to gemini-3.5-flash-lite", () => {
  assert.deepEqual(normalizeModel("gemini-2.5-flash"), {
    model: DEFAULT_MODEL,
    migrated: true,
    previous: "gemini-2.5-flash",
  });
  assert.deepEqual(normalizeModel("gemini-2.0-flash"), {
    model: DEFAULT_MODEL,
    migrated: true,
    previous: "gemini-2.0-flash",
  });
  assert.deepEqual(normalizeModel("gemini-4-argon"), {
    model: "gemini-4-argon",
    migrated: false,
  });
});

test("REST API handles tasks, memory deduplication, notes, and masked settings", async () => {
  const { dir, app } = createTestContext();
  try {
    await withServer(app, async (base) => {
      // Settings save + masking
      const putRes = await fetch(`${base}/api/settings`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Jayanth",
          nickname: "Jay",
          model: "gemini-2.5-flash", // should auto-migrate
          apiKey: "AIzaTestSecretKey123456",
        }),
      });
      assert.equal(putRes.status, 200);
      const settings = await putRes.json();
      assert.equal(settings.name, "Jayanth");
      assert.equal(settings.model, DEFAULT_MODEL);
      assert.equal(settings.hasApiKey, true);
      assert.equal(settings.apiKey, undefined);
      assert.equal(settings.apiKeyPreview, "AIza...3456");

      // Tasks CRUD
      const t1Res = await fetch(`${base}/api/tasks`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: "Build Ultron API", priority: "high" }),
      });
      assert.equal(t1Res.status, 201);
      const { task } = await t1Res.json();
      assert.equal(task.done, false);

      const patchRes = await fetch(`${base}/api/tasks/${task.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ done: true }),
      });
      assert.equal(patchRes.status, 200);
      const patched = await patchRes.json();
      assert.equal(patched.task.done, true);

      // Memory deduplication
      const m1 = await fetch(`${base}/api/memory`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: "Lives in India" }),
      });
      assert.equal(m1.status, 201);

      const m2 = await fetch(`${base}/api/memory`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: "lives in india" }),
      });
      assert.equal(m2.status, 200);
      const m2Body = await m2.json();
      assert.equal(m2Body.deduplicated, true);

      // Notes
      const n1 = await fetch(`${base}/api/notes`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: "Daily Plan", content: "Ship API v1" }),
      });
      assert.equal(n1.status, 201);
      const { note } = await n1.json();
      assert.equal(note.title, "Daily Plan");
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Chat API executes Gemini Interactions API function-calling loop and fallback recovery", async () => {
  let callCount = 0;
  const mockClientFactory = () => ({
    interactions: {
      create: async (params) => {
        callCount += 1;
        // Simulate expired previous_interaction_id failure on turn 3
        if (params.previous_interaction_id === "expired_id") {
          throw new Error("Interaction not found");
        }
        if (callCount === 1) {
          assert.equal(params.model, DEFAULT_MODEL);
          assert.match(params.system_instruction, /Jayanth/);
          return {
            id: "int_turn1_fc",
            steps: [
              {
                type: "function_call",
                id: "fc_1",
                name: "manage_tasks",
                arguments: { action: "add", text: "Test Ultron workflow", priority: "high" },
              },
            ],
          };
        }
        if (callCount === 2) {
          assert.equal(params.previous_interaction_id, "int_turn1_fc");
          assert.equal(params.input[0].type, "function_result");
          assert.equal(params.input[0].call_id, "fc_1");
          return {
            id: "int_turn1_done",
            output_text: "I added 'Test Ultron workflow' to your tasks.",
            steps: [
              {
                type: "model_output",
                content: [{ type: "text", text: "I added 'Test Ultron workflow' to your tasks." }],
              },
            ],
          };
        }
        // Fallback recovery after expired previous_interaction_id
        assert.equal(params.previous_interaction_id, undefined);
        assert.match(params.input, /Recent conversation context/);
        return {
          id: "int_recovered",
          output_text: "Recovered smoothly!",
          steps: [],
        };
      },
    },
  });

  const { dir, store, app } = createTestContext({ clientFactory: mockClientFactory });
  store.updateSettings({ name: "Jayanth", apiKey: "AIzaFakeKey" });

  try {
    await withServer(app, async (base) => {
      // 1. Instant remember shortcut
      const remRes = await fetch(`${base}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "remember: I drink black coffee" }),
      });
      assert.equal(remRes.status, 200);
      const remBody = await remRes.json();
      assert.match(remBody.reply, /Saved to memory/);
      assert.equal(remBody.state.memory.length, 1);

      // 2. Gemini tool-calling chat turn
      const chatRes = await fetch(`${base}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sessionId: remBody.sessionId,
          message: "Add a high priority task to test Ultron workflow",
        }),
      });
      assert.equal(chatRes.status, 200);
      const chatBody = await chatRes.json();
      assert.equal(chatBody.reply, "I added 'Test Ultron workflow' to your tasks.");
      assert.equal(chatBody.toolCalls.length, 1);
      assert.equal(chatBody.state.tasks.length, 1);
      assert.equal(chatBody.state.tasks[0].text, "Test Ultron workflow");

      // 3. Simulate expired interaction ID and verify graceful fallback
      const ses = store.getSession(remBody.sessionId);
      ses.previousInteractionId = "expired_id";
      const recRes = await fetch(`${base}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sessionId: remBody.sessionId,
          message: "Are you still there?",
        }),
      });
      assert.equal(recRes.status, 200);
      const recBody = await recRes.json();
      assert.equal(recBody.reply, "Recovered smoothly!");
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Optional ULTRON_API_TOKEN protects API endpoints except /api/health", async () => {
  const { dir, app } = createTestContext({ apiToken: "secret-123" });
  try {
    await withServer(app, async (base) => {
      const health = await fetch(`${base}/api/health`);
      assert.equal(health.status, 200);

      const unauth = await fetch(`${base}/api/tasks`);
      assert.equal(unauth.status, 401);

      const auth = await fetch(`${base}/api/tasks`, {
        headers: { Authorization: "Bearer secret-123" },
      });
      assert.equal(auth.status, 200);
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Google OAuth stores encrypted credentials and allows a state-validated callback", async () => {
  const encryptionKey = "a".repeat(64);
  const fetchCalls = [];
  const fetchImpl = async (url) => {
    fetchCalls.push(String(url));
    if (String(url).includes("oauth2.googleapis.com/token")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          access_token: "private-access-token",
          refresh_token: "private-refresh-token",
          expires_in: 3600,
        }),
      };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({ email: "jay@example.test", name: "Jay" }),
    };
  };
  const { dir, store, app } = createTestContext({
    apiToken: "server-secret",
    integrationOptions: {
      env: {
        GOOGLE_CLIENT_ID: "google-client-id",
        GOOGLE_CLIENT_SECRET: "google-client-secret",
        ULTRON_TOKEN_ENCRYPTION_KEY: encryptionKey,
        ULTRON_PUBLIC_URL: "http://localhost:3000",
      },
      fetchImpl,
    },
  });

  try {
    await withServer(app, async (base) => {
      const connectRes = await fetch(`${base}/api/integrations/google/connect`, {
        method: "POST",
        headers: { Authorization: "Bearer server-secret" },
      });
      assert.equal(connectRes.status, 200);
      const { authorizationUrl } = await connectRes.json();
      const authUrl = new URL(authorizationUrl);
      assert.match(authUrl.searchParams.get("scope"), /gmail\.readonly/);
      assert.match(authUrl.searchParams.get("scope"), /calendar\.readonly/);
      assert.match(authUrl.searchParams.get("scope"), /youtube\.readonly/);

      const callbackRes = await fetch(
        `${base}/api/integrations/google/callback?state=${authUrl.searchParams.get("state")}&code=test-code`,
        { redirect: "manual" }
      );
      assert.equal(callbackRes.status, 302);
      assert.match(callbackRes.headers.get("location"), /status=connected/);
      assert.equal(fetchCalls.length, 2);

      const statusRes = await fetch(`${base}/api/integrations`, {
        headers: { Authorization: "Bearer server-secret" },
      });
      const status = await statusRes.json();
      assert.equal(status.google.connected, true);
      assert.equal(status.google.account, "jay@example.test");

      const persisted = fs.readFileSync(store.filePath, "utf8");
      assert.equal(persisted.includes("private-access-token"), false);
      assert.equal(persisted.includes("private-refresh-token"), false);
      assert.equal(persisted.includes("jay@example.test"), false);

      const replay = await fetch(
        `${base}/api/integrations/google/callback?state=${authUrl.searchParams.get("state")}&code=again`,
        { redirect: "manual" }
      );
      assert.match(replay.headers.get("location"), /status=error/);
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Connected account analysis is user-requested and raw results are not persisted", async () => {
  let callCount = 0;
  const mockClientFactory = () => ({
    interactions: {
      create: async (params) => {
        callCount += 1;
        if (callCount === 1) {
          return {
            id: "int_mail_fc",
            steps: [{
              type: "function_call",
              id: "fc_mail",
              name: "analyze_connected_accounts",
              arguments: { source: "gmail", query: "newer_than:1d" },
            }],
          };
        }
        assert.match(params.input[0].result[0].text, /private account detail/);
        return { id: "int_mail_done", output_text: "Your latest email mentions the project update." };
      },
    },
  });
  const integrations = {
    getStatus: () => ({}),
    analyze: async () => ({
      source: "Gmail",
      messages: [{ subject: "Update", snippet: "private account detail" }],
    }),
  };
  const { dir, store, app } = createTestContext({
    clientFactory: mockClientFactory,
    integrations,
  });
  store.updateSettings({ apiKey: "AIzaFakeKey" });

  try {
    await withServer(app, async (base) => {
      const response = await fetch(`${base}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "Analyze my latest email" }),
      });
      assert.equal(response.status, 200);
      const result = await response.json();
      assert.equal(result.reply, "Your latest email mentions the project update.");
      assert.deepEqual(result.toolCalls[0].result, {
        source: "Gmail",
        resultCount: 1,
        readOnly: true,
      });
      assert.equal(JSON.stringify(store.getSession(result.sessionId)).includes("private account detail"), false);
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Google Calendar analysis uses a bounded read-only request", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ultron-integration-test-"));
  const store = createStore(path.join(dir, "store.json"));
  const requests = [];
  const integrations = createIntegrations({
    store,
    env: {
      GOOGLE_CLIENT_ID: "google-client-id",
      GOOGLE_CLIENT_SECRET: "google-client-secret",
      ULTRON_TOKEN_ENCRYPTION_KEY: "b".repeat(64),
    },
    now: () => 1_000_000,
    fetchImpl: async (url) => {
      const requestUrl = new URL(String(url));
      requests.push(requestUrl);
      if (requestUrl.hostname === "oauth2.googleapis.com") {
        return {
          ok: true,
          status: 200,
          json: async () => ({ access_token: "access", refresh_token: "refresh", expires_in: 3600 }),
        };
      }
      if (requestUrl.pathname.endsWith("/userinfo")) {
        return { ok: true, status: 200, json: async () => ({ email: "jay@example.test" }) };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          items: [{
            summary: "Project review",
            start: { dateTime: "2026-11-29T10:00:00Z" },
            end: { dateTime: "2026-11-29T10:30:00Z" },
          }],
        }),
      };
    },
  });

  try {
    const authorization = new URL(integrations.startOAuth("google").authorizationUrl);
    await integrations.completeOAuth("google", {
      state: authorization.searchParams.get("state"),
      code: "authorization-code",
    });
    const result = await integrations.analyze({ source: "calendar", query: "planning", days: 7 });
    const calendarRequest = requests.find((url) => url.hostname === "www.googleapis.com");
    assert.equal(calendarRequest.pathname, "/calendar/v3/calendars/primary/events");
    assert.equal(calendarRequest.searchParams.get("q"), "planning");
    assert.equal(calendarRequest.searchParams.get("maxResults"), "10");
    assert.equal(calendarRequest.searchParams.get("orderBy"), "startTime");
    assert.equal(result.events[0].title, "Project review");
    assert.equal(result.windowDays, 7);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Vercel serverless entrypoint exports Express app and uses tmpdir when VERCEL=1", async () => {
  const prev = process.env.VERCEL;
  process.env.VERCEL = "1";
  try {
    const p = getDefaultStorePath();
    assert.equal(p.startsWith(os.tmpdir()), true);
  } finally {
    if (prev === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = prev;
  }

  await withServer(vercelApp, async (base) => {
    const health = await fetch(`${base}/api/health`);
    assert.equal(health.status, 200);
    const body = await health.json();
    assert.equal(body.ok, true);
  });
});

test("Studio TTS (/api/tts and /api/tts/design) calls Gemini 3.8 TTS and Voice Design", async () => {
  const mockClientFactory = () => ({
    interactions: {
      create: async (params) => {
        assert.equal(params.model, "gemini-3.8-flash-lite-tts");
        assert.equal(params.response_format.type, "audio");
        assert.equal(params.generation_config.speech_config[0].voice, "Charon");
        assert.equal(params.input[0].content[0].annotations[0].type, "speech_metadata");
        return {
          output_audio: { data: "UklGRg==", mime_type: "audio/wav" },
        };
      },
    },
    voices: {
      create: async (params) => {
        assert.equal(params.voice.model, "gemini-3.8-flash-tts");
        assert.equal(params.voice.type, "prompted");
        return {
          id: "voice_custom_123",
          display_name: params.voice.display_name,
          sample_audio: { data: "UklGRg==", mime_type: "audio/wav" },
        };
      },
    },
  });

  const { dir, store, app } = createTestContext({ clientFactory: mockClientFactory });
  store.updateSettings({ apiKey: "AIzaFakeKey" });
  try {
    await withServer(app, async (base) => {
      const ttsRes = await fetch(`${base}/api/tts`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: "Hello **Ultron**!" }),
      });
      assert.equal(ttsRes.status, 200);
      const ttsBody = await ttsRes.json();
      assert.equal(ttsBody.audioBase64, "UklGRg==");
      assert.equal(ttsBody.mimeType, "audio/wav");
      assert.equal(ttsBody.voice, "Charon");

      const designRes = await fetch(`${base}/api/tts/design`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ description: "Warm studio voice" }),
      });
      assert.equal(designRes.status, 200);
      const designBody = await designRes.json();
      assert.equal(designBody.voiceId, "voice_custom_123");
      assert.equal(store.getPublicSettings().ttsVoice, "voice_custom_123");
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Voice transcription sends recorded audio to Gemini and returns the transcript", async () => {
  let request;
  const mockClientFactory = () => ({
    interactions: {
      create: async (params) => {
        request = params;
        return { output_text: "Add milk to my shopping list." };
      },
    },
  });
  const { dir, store, app } = createTestContext({ clientFactory: mockClientFactory });
  store.updateSettings({ apiKey: "AIzaFakeKey" });
  try {
    await withServer(app, async (base) => {
      const response = await fetch(`${base}/api/transcribe`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ audioBase64: "UklGRg==", mimeType: "audio/webm" }),
      });
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { transcript: "Add milk to my shopping list." });
      assert.equal(request.model, DEFAULT_MODEL);
      assert.equal(request.input[0].content[1].type, "audio");
      assert.equal(request.input[0].content[1].data, "UklGRg==");
      assert.equal(request.input[0].content[1].mime_type, "audio/webm");
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Voice transcription rejects empty recordings before contacting Gemini", async () => {
  let called = false;
  const mockClientFactory = () => ({
    interactions: { create: async () => { called = true; return { output_text: "unexpected" }; } },
  });
  const { dir, store, app } = createTestContext({ clientFactory: mockClientFactory });
  store.updateSettings({ apiKey: "AIzaFakeKey" });
  try {
    await withServer(app, async (base) => {
      const response = await fetch(`${base}/api/transcribe`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ audioBase64: "", mimeType: "audio/webm" }),
      });
      assert.equal(response.status, 400);
      assert.equal(called, false);
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
