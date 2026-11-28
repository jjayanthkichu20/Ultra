import os from "node:os";
import { GoogleGenAI } from "@google/genai";
import { normalizeModel } from "./store.js";

/**
 * Returns live local system metadata for Ultron's awareness and `/api/system`.
 */
export function getSystemInfo(store) {
  const totalMemGb = (os.totalmem() / 1024 ** 3).toFixed(1);
  const freeMemGb = (os.freemem() / 1024 ** 3).toFixed(1);
  const now = new Date();
  return {
    hostname: os.hostname(),
    username: os.userInfo().username,
    platform: os.platform(),
    arch: os.arch(),
    release: os.release(),
    cpus: os.cpus().length,
    memory: { totalGb: Number(totalMemGb), freeGb: Number(freeMemGb) },
    uptimeSeconds: Math.floor(os.uptime()),
    localTime: now.toLocaleString(),
    isoTime: now.toISOString(),
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    counts: store
      ? {
          openTasks: store.listTasks().filter((t) => !t.done).length,
          totalTasks: store.listTasks().length,
          memories: store.listMemory().length,
          notes: store.listNotes().length,
        }
      : undefined,
  };
}

/**
 * Builds Ultron's personalized system instruction from user profile, memory, tasks, notes, and system context.
 */
export function buildSystemPrompt(store) {
  const s = store.getPublicSettings();
  const sys = getSystemInfo(store);

  const lines = [
    "You are ULTRON, a personal AI assistant running directly on the user's own computer.",
    `Persona & style: ${s.persona || "Sharp, warm, practical, and personal."}`,
    "Language rule: Reply in the same language the user writes in (e.g., English, Hindi, Telugu, Tamil, or Hinglish). Keep replies concise and actionable unless the user asks for depth.",
    `Current local date/time: ${sys.localTime} (${sys.timezone}).`,
    `System context: ${sys.platform} (${sys.arch}) on host "${sys.hostname}", user "${sys.username}".`,
  ];

  if (s.name) lines.push(`User's name: ${s.name}.`);
  if (s.nickname) lines.push(`Preferred way to address the user: ${s.nickname}.`);
  if (s.role) lines.push(`User's role / background: ${s.role}.`);
  if (s.goals) lines.push(`User's personal goals & focus areas: ${s.goals}.`);
  if (s.customInstructions) lines.push(`Custom instructions from user:\n${s.customInstructions}`);

  if (s.memOn) {
    const memories = store.listMemory();
    if (memories.length) {
      lines.push(
        "Long-term memories about the user:\n" +
          memories.slice(0, 30).map((m) => `- [${m.category}] ${m.text}`).join("\n")
      );
    }
  }

  const openTasks = store.listTasks().filter((t) => !t.done);
  if (openTasks.length) {
    lines.push(
      "User's current open tasks:\n" +
        openTasks
          .slice(0, 20)
          .map((t) => `- (${t.id}) [${t.priority}] ${t.text}`)
          .join("\n")
    );
  }

  const notes = store.listNotes();
  if (notes.length) {
    lines.push(
      "User's saved personal notes (titles):\n" +
        notes.slice(0, 15).map((n) => `- (${n.id}) ${n.title}`).join("\n")
    );
  }

  lines.push(
    "You have local tools to check live system info, manage the user's tasks, save or forget long-term memories, and read/save personal notes. Use them proactively when the user asks to remember something, add/finish a task, save a note, or check system status."
  );

  return lines.join("\n\n");
}

const ULTRON_TOOLS = [
  {
    type: "function",
    name: "get_system_context",
    description:
      "Get live local machine status (current time, OS, hostname, CPU, RAM, uptime, and open tasks/notes/memory counts).",
    parameters: { type: "object", properties: {} },
  },
  {
    type: "function",
    name: "manage_tasks",
    description: "List, add, complete, uncomplete, or delete personal tasks on the user's system.",
    parameters: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["list", "add", "complete", "uncomplete", "delete"],
          description: "Task operation to perform.",
        },
        text: { type: "string", description: "Task description when action is 'add' or to match by text." },
        task_id: { type: "string", description: "Task ID (e.g. tsk_...) for complete/uncomplete/delete." },
        priority: { type: "string", enum: ["low", "normal", "high"], description: "Priority for new tasks." },
      },
      required: ["action"],
    },
  },
  {
    type: "function",
    name: "manage_memory",
    description: "Save, list, or forget long-term personal facts about the user.",
    parameters: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["list", "save", "forget"], description: "Memory operation." },
        fact: { type: "string", description: "Fact to save or match when forgetting." },
        memory_id: { type: "string", description: "Memory ID (e.g. mem_...) when forgetting." },
        category: { type: "string", description: "Optional category like preference, work, personal, health." },
      },
      required: ["action"],
    },
  },
  {
    type: "function",
    name: "manage_notes",
    description: "List, save, read, or delete personal notes stored on disk.",
    parameters: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["list", "save", "read", "delete"], description: "Note operation." },
        title: { type: "string", description: "Note title when saving or searching." },
        content: { type: "string", description: "Note body text when saving." },
        note_id: { type: "string", description: "Note ID (e.g. nte_...) when reading or deleting." },
      },
      required: ["action"],
    },
  },
];

function findTaskByIdOrText(store, taskId, text) {
  const tasks = store.listTasks();
  if (taskId) {
    const byId = tasks.find((t) => t.id === taskId);
    if (byId) return byId;
  }
  if (text) {
    const q = text.toLowerCase();
    return tasks.find((t) => t.text.toLowerCase().includes(q)) || null;
  }
  return null;
}

function executeTool(store, name, args = {}) {
  switch (name) {
    case "get_system_context":
      return getSystemInfo(store);

    case "manage_tasks": {
      const action = args.action;
      if (action === "list") return { tasks: store.listTasks() };
      if (action === "add") {
        if (!args.text) return { error: "Task text is required." };
        return { added: store.addTask({ text: args.text, priority: args.priority || "normal" }) };
      }
      if (action === "complete" || action === "uncomplete") {
        const match = findTaskByIdOrText(store, args.task_id, args.text);
        if (!match) return { error: "Matching task not found." };
        return { updated: store.updateTask(match.id, { done: action === "complete" }) };
      }
      if (action === "delete") {
        const match = findTaskByIdOrText(store, args.task_id, args.text);
        if (!match) return { error: "Matching task not found." };
        return { deleted: store.deleteTask(match.id), id: match.id };
      }
      return { error: `Unknown task action: ${action}` };
    }

    case "manage_memory": {
      const action = args.action;
      if (action === "list") return { memory: store.listMemory() };
      if (action === "save") {
        if (!store.getPublicSettings().memOn) {
          return { error: "Long-term memory is currently disabled in Settings." };
        }
        if (!args.fact) return { error: "Fact text is required." };
        return store.addMemory({ text: args.fact, category: args.category || "general" });
      }
      if (action === "forget") {
        const mems = store.listMemory();
        const match = args.memory_id
          ? mems.find((m) => m.id === args.memory_id)
          : args.fact
            ? mems.find((m) => m.text.toLowerCase().includes(args.fact.toLowerCase()))
            : null;
        if (!match) return { error: "Matching memory not found." };
        return { deleted: store.deleteMemory(match.id), id: match.id };
      }
      return { error: `Unknown memory action: ${action}` };
    }

    case "manage_notes": {
      const action = args.action;
      if (action === "list") {
        return {
          notes: store.listNotes().map((n) => ({ id: n.id, title: n.title, updatedAt: n.updatedAt })),
        };
      }
      if (action === "save") {
        return { saved: store.addNote({ title: args.title || "", content: args.content || "" }) };
      }
      if (action === "read") {
        const notes = store.listNotes();
        const match = args.note_id
          ? notes.find((n) => n.id === args.note_id)
          : args.title
            ? notes.find((n) => n.title.toLowerCase().includes(args.title.toLowerCase()))
            : null;
        return match ? { note: match } : { error: "Matching note not found." };
      }
      if (action === "delete") {
        const notes = store.listNotes();
        const match = args.note_id
          ? notes.find((n) => n.id === args.note_id)
          : args.title
            ? notes.find((n) => n.title.toLowerCase().includes(args.title.toLowerCase()))
            : null;
        if (!match) return { error: "Matching note not found." };
        return { deleted: store.deleteNote(match.id), id: match.id };
      }
      return { error: `Unknown note action: ${action}` };
    }

    default:
      return { error: `Unknown tool: ${name}` };
  }
}

function formatFallbackTranscript(session, newUserMessage) {
  const recent = (session?.messages || []).slice(-10);
  if (!recent.length) return newUserMessage;
  const transcript = recent
    .map((m) => `${m.role === "user" ? "User" : "Ultron"}: ${m.text}`)
    .join("\n");
  return `Recent conversation context:\n${transcript}\n\nUser: ${newUserMessage}`;
}

function defaultClientFactory(apiKey) {
  return new GoogleGenAI({ apiKey, httpOptions: { apiVersion: "v1beta" } });
}

export function cleanTextForSpeech(text) {
  return String(text || "")
    .replace(/```[\s\S]*?```/g, " Code block omitted. ")
    .replace(/https?:\/\/\S+/g, " link ")
    .replace(/[*`#_>]/g, "")
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 1500);
}

/**
 * Synthesizes professional speech audio (WAV) using Gemini 3.8 TTS.
 */
export async function synthesizeSpeech({
  store,
  text,
  voiceOverride,
  styleOverride,
  ttsModelOverride,
  apiKeyOverride,
  clientFactory = defaultClientFactory,
}) {
  const clean = cleanTextForSpeech(text);
  if (!clean) {
    const err = new Error("Text for speech synthesis cannot be empty.");
    err.statusCode = 400;
    throw err;
  }

  const { apiKey } = store.resolveApiKey(apiKeyOverride);
  if (!apiKey) {
    const err = new Error("Gemini API key is not configured for Studio Voice.");
    err.statusCode = 401;
    throw err;
  }

  const s = store.getPublicSettings();
  const model = (ttsModelOverride || s.ttsModel || "gemini-3.8-flash-tts").trim();
  const voice = (voiceOverride || s.ttsVoice || "Charon").trim();
  const style = (styleOverride || s.ttsStyle || "calm, confident, articulate personal AI assistant").trim();

  const ai = clientFactory(apiKey);
  const interaction = await ai.interactions.create({
    model,
    input: [
      {
        type: "user_input",
        content: [
          {
            type: "text",
            text: clean,
            annotations: [
              {
                type: "speech_metadata",
                style,
              },
            ],
          },
        ],
      },
    ],
    response_format: { type: "audio" },
    generation_config: {
      speech_config: [{ voice }],
    },
  });

  let audio = interaction?.output_audio;
  if (!audio?.data && Array.isArray(interaction?.steps)) {
    for (const step of interaction.steps) {
      if (step.type === "model_output" && Array.isArray(step.content)) {
        const found = step.content.find((c) => c.type === "audio" && c.data);
        if (found) {
          audio = found;
          break;
        }
      }
    }
  }

  if (!audio?.data) {
    throw new Error("TTS model returned no audio data.");
  }

  return {
    audioBase64: audio.data,
    mimeType: audio.mime_type || "audio/wav",
    voice,
    model,
  };
}

/**
 * Creates a custom designed voice persona via Gemini Voice Design and saves its ID to settings.
 */
export async function designVoice({
  store,
  displayName = "ULTRON Studio Voice",
  description,
  gender = "male",
  languageCode = "en-IN",
  apiKeyOverride,
  clientFactory = defaultClientFactory,
}) {
  const prompt = typeof description === "string" ? description.trim() : "";
  if (!prompt) {
    const err = new Error("Voice description is required.");
    err.statusCode = 400;
    throw err;
  }

  const { apiKey } = store.resolveApiKey(apiKeyOverride);
  if (!apiKey) {
    const err = new Error("Gemini API key is not configured.");
    err.statusCode = 401;
    throw err;
  }

  const ai = clientFactory(apiKey);
  const createdVoice = await ai.voices.create({
    store: true,
    voice: {
      model: "gemini-3.8-flash-tts",
      type: "prompted",
      display_name: displayName.trim() || "ULTRON Studio Voice",
      gender,
      language_code: languageCode,
      prompted: { input: prompt },
    },
  });

  if (!createdVoice?.id) {
    throw new Error("Voice Design did not return a voice ID.");
  }

  store.updateSettings({ ttsVoice: createdVoice.id, voiceEngine: "gemini-tts" });

  return {
    voiceId: createdVoice.id,
    displayName: createdVoice.display_name || displayName,
    sampleAudioBase64: createdVoice.sample_audio?.data || null,
    mimeType: createdVoice.sample_audio?.mime_type || "audio/wav",
  };
}

/**
 * Runs a single user turn through Ultron using the Gemini Interactions API + local system tools.
 */
export async function runChat({
  store,
  sessionId,
  message,
  modelOverride,
  apiKeyOverride,
  useTools = true,
  clientFactory = defaultClientFactory,
}) {
  const text = typeof message === "string" ? message.trim() : "";
  if (!text) {
    const err = new Error("Message cannot be empty.");
    err.statusCode = 400;
    throw err;
  }

  const session = store.getOrCreateSession(sessionId);

  // Instant memory shortcut (`remember: ...` or `yaad rakh: ...`)
  const memMatch = text.match(/^(remember|yaad rakh(?:o)?)\s*[:,\-]?\s*(.+)$/i);
  if (memMatch) {
    const settings = store.getPublicSettings();
    if (!settings.memOn) {
      const reply = "Long-term memory is turned off in Settings. Turn it on to save facts.";
      store.appendSessionTurn(session.id, { userText: text, assistantText: reply });
      return {
        reply,
        sessionId: session.id,
        interactionId: session.previousInteractionId,
        model: settings.model,
        migratedModel: false,
        toolCalls: [],
        state: { tasks: store.listTasks(), memory: store.listMemory(), notes: store.listNotes() },
      };
    }
    const factText = memMatch[2].trim();
    const { item, deduplicated } = store.addMemory({ text: factText, category: "personal" });
    const reply = deduplicated
      ? `Already in memory: ${item.text}`
      : `Saved to memory: ${item.text}`;
    store.appendSessionTurn(session.id, {
      userText: text,
      assistantText: reply,
      toolCalls: [{ name: "manage_memory", arguments: { action: "save", fact: factText } }],
    });
    return {
      reply,
      sessionId: session.id,
      interactionId: session.previousInteractionId,
      model: settings.model,
      migratedModel: false,
      toolCalls: [{ name: "manage_memory", arguments: { action: "save", fact: factText } }],
      state: { tasks: store.listTasks(), memory: store.listMemory(), notes: store.listNotes() },
    };
  }

  const { apiKey } = store.resolveApiKey(apiKeyOverride);
  if (!apiKey) {
    const err = new Error(
      "Gemini API key is not configured. Add GEMINI_API_KEY in .env or save it in Settings."
    );
    err.statusCode = 401;
    throw err;
  }

  const settings = store.getPublicSettings();
  const { model, migrated } = normalizeModel(modelOverride || settings.model);
  const ai = clientFactory(apiKey);
  const systemInstruction = buildSystemPrompt(store);
  const tools = useTools ? ULTRON_TOOLS : undefined;

  async function callInteraction(inputPayload, prevId) {
    const params = {
      model,
      input: inputPayload,
      system_instruction: systemInstruction,
    };
    if (tools) params.tools = tools;
    if (prevId) params.previous_interaction_id = prevId;
    return ai.interactions.create(params);
  }

  let interaction;
  try {
    interaction = await callInteraction(text, session.previousInteractionId || undefined);
  } catch (err) {
    // If previous_interaction_id expired or is invalid across key changes, retry statelessly with context
    if (session.previousInteractionId) {
      store.clearSessionInteraction(session.id);
      interaction = await callInteraction(formatFallbackTranscript(session, text), undefined);
    } else {
      throw err;
    }
  }

  const executedTools = [];
  const MAX_TOOL_ROUNDS = 6;
  let round = 0;

  while (round < MAX_TOOL_ROUNDS && Array.isArray(interaction?.steps)) {
    const functionCalls = interaction.steps.filter((step) => step.type === "function_call");
    if (!functionCalls.length) break;

    const functionResults = functionCalls.map((fc) => {
      const args = fc.arguments && typeof fc.arguments === "object" ? fc.arguments : {};
      const result = executeTool(store, fc.name, args);
      executedTools.push({ name: fc.name, arguments: args, result });
      return {
        type: "function_result",
        name: fc.name,
        call_id: fc.id,
        result: [{ type: "text", text: JSON.stringify(result) }],
      };
    });

    interaction = await callInteraction(functionResults, interaction.id);
    round += 1;
  }

  let reply = (interaction?.output_text || "").trim();
  if (!reply && Array.isArray(interaction?.steps)) {
    reply = interaction.steps
      .filter((s) => s.type === "model_output" && Array.isArray(s.content))
      .flatMap((s) => s.content)
      .filter((c) => c.type === "text" && c.text)
      .map((c) => c.text)
      .join("")
      .trim();
  }

  if (!reply) {
    throw new Error("The model returned no text. Try rephrasing your message.");
  }

  store.appendSessionTurn(session.id, {
    userText: text,
    assistantText: reply,
    interactionId: interaction.id || null,
    toolCalls: executedTools,
  });

  return {
    reply,
    sessionId: session.id,
    interactionId: interaction.id || null,
    model,
    migratedModel: migrated,
    toolCalls: executedTools,
    state: {
      tasks: store.listTasks(),
      memory: store.listMemory(),
      notes: store.listNotes(),
    },
  };
}
