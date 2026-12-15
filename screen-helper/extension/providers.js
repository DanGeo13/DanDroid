// Model facts below come from LiteLLM's model list (Dec 2026), since most providers' /models
// endpoints don't say which models accept images.
const strip = (text) => text.replace(/<think>[\s\S]*?(<\/think>\s*|$)/g, "").trimStart();
const version = (id) => (id.match(/\d+(\.\d+)?/)?.[0] ?? "0").split(".").map(Number);
const newestFirst = (a, b) => {
  const [va, vb] = [version(a), version(b)];
  return vb[0] - va[0] || (vb[1] ?? 0) - (va[1] ?? 0) || a.length - b.length;
};

class ProviderError extends Error {
  constructor(status, body) {
    let message = body;
    try {
      const parsed = JSON.parse(body);
      message = parsed.error?.message ?? parsed.error ?? parsed.message ?? body;
      if (typeof message !== "string") message = JSON.stringify(message);
    } catch {}
    super(message);
    this.status = status;
  }
  get badKey() {
    return this.status === 401 || this.status === 403 || /api key not valid|invalid api key|incorrect api key|invalid x-api-key/i.test(this.message);
  }
  get modelProblem() {
    return this.status === 404 || /image|vision|multimodal|content must be a string|does not exist|not found|decommissioned|not supported/i.test(this.message);
  }
}

async function* sseData(res) {
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let i;
    while ((i = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, i).trim();
      buffer = buffer.slice(i + 1);
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (data === "[DONE]") return;
      try { yield JSON.parse(data); } catch {}
    }
  }
}

async function getJson(url, headers) {
  const res = await fetch(url, { headers });
  if (!res.ok) throw new ProviderError(res.status, await res.text());
  return res.json();
}

function openAiCompatible({ base, extraHeaders = {}, listModels, pickDefault }) {
  return {
    headers: (key) => ({ authorization: `Bearer ${key}`, ...extraHeaders }),
    listModels: (key) => listModels(base, { authorization: `Bearer ${key}`, ...extraHeaders }),
    pickDefault,
    async *stream(key, model, system, turns) {
      const messages = [{ role: "system", content: system }, ...turns.map((t) => ({
        role: t.role,
        content: t.image ? [{ type: "text", text: t.text }, { type: "image_url", image_url: { url: t.image } }] : t.text,
      }))];
      const res = await fetch(`${base}/chat/completions`, {
        method: "POST",
        headers: { authorization: `Bearer ${key}`, "content-type": "application/json", ...extraHeaders },
        body: JSON.stringify({ model, messages, stream: true }),
      });
      if (!res.ok) throw new ProviderError(res.status, await res.text());
      let raw = "";
      for await (const ev of sseData(res)) {
        if (ev.error) throw new ProviderError(0, JSON.stringify(ev));
        const delta = ev.choices?.[0]?.delta?.content;
        if (delta) { raw += delta; yield strip(raw); }
      }
    },
  };
}

const GROQ_IMAGE_MODELS = ["qwen/qwen3.8-27b", "meta-models/muse-spark-open"];

const PROVIDERS = {
  groq: {
    name: "Groq",
    keyHelp: "console.groq.com/keys",
    ...openAiCompatible({
      base: "https://api.groq.com/openai/v1",
      async listModels(base, headers) {
        const { data } = await getJson(`${base}/models`, headers);
        return data
          .filter((m) => m.active !== false && !/whisper|tts|guard|orpheus|embed|playai|compound/i.test(m.id))
          .map((m) => ({ id: m.id, sees: GROQ_IMAGE_MODELS.includes(m.id) || /vision|-vl\b/i.test(m.id) }));
      },
      pickDefault: (models) => GROQ_IMAGE_MODELS.find((id) => models.some((m) => m.id === id)) ?? models.find((m) => m.sees)?.id,
    }),
    fallbackModels: GROQ_IMAGE_MODELS.map((id) => ({ id, sees: true })),
  },

  xai: {
    name: "Grok (xAI)",
    keyHelp: "console.x.ai",
    ...openAiCompatible({
      base: "https://api.x.ai/v1",
      async listModels(base, headers) {
        try {
          const { models } = await getJson(`${base}/language-models`, headers);
          return models.map((m) => ({ id: m.id, sees: (m.input_modalities ?? []).includes("image") }));
        } catch (err) {
          if (err.status === 401 || err.status === 403) throw err;
          const { data } = await getJson(`${base}/models`, headers);
          return data.map((m) => ({ id: m.id, sees: /^grok-\d/.test(m.id) && !/code|imagine|image|video/.test(m.id) }));
        }
      },
      pickDefault: (models) => models
        .filter((m) => m.sees && /^grok-\d/.test(m.id) && !/code|build|imagine|beta|experimental|non-reasoning|-\d{4}/.test(m.id))
        .map((m) => m.id)
        .sort(newestFirst)[0],
    }),
    fallbackModels: [{ id: "grok-4.7", sees: true }, { id: "grok-4.3", sees: true }],
  },

  openai: {
    name: "OpenAI",
    keyHelp: "platform.openai.com/api-keys",
    ...openAiCompatible({
      base: "https://api.openai.com/v1",
      async listModels(base, headers) {
        const { data } = await getJson(`${base}/models`, headers);
        return data
          .filter((m) => /^(gpt-\d|o\d|chatgpt)/.test(m.id) && !/audio|realtime|transcribe|tts|image|search|codex|instruct|-\d{4}-\d{2}-\d{2}$/.test(m.id))
          .map((m) => ({ id: m.id, sees: /^gpt-(4o|4\.1|5)/.test(m.id) }));
      },
      pickDefault: (models) => models.filter((m) => /^gpt-\d+(\.\d+)?$/.test(m.id)).map((m) => m.id).sort(newestFirst)[0],
    }),
    fallbackModels: [{ id: "gpt-5.4", sees: true }, { id: "gpt-5.4-mini", sees: true }],
  },

  openrouter: {
    name: "OpenRouter",
    keyHelp: "openrouter.ai/keys",
    ...openAiCompatible({
      base: "https://openrouter.ai/api/v1",
      async listModels(base, headers) {
        const { data } = await getJson(`${base}/models`, headers);
        return data.map((m) => ({ id: m.id, sees: (m.architecture?.input_modalities ?? []).includes("image") }));
      },
      pickDefault: (models) => models.filter((m) => m.sees && /^google\/gemini-[\d.]+-flash$/.test(m.id)).map((m) => m.id).sort(newestFirst)[0]
        ?? models.find((m) => m.sees)?.id,
    }),
    fallbackModels: [{ id: "google/gemini-3.8-flash", sees: true }],
  },

  gemini: {
    name: "Gemini",
    keyHelp: "aistudio.google.com/apikey",
    async listModels(key) {
      const { models = [] } = await getJson("https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000", { "x-goog-api-key": key });
      return models
        .filter((m) => m.supportedGenerationMethods?.includes("generateContent"))
        .map((m) => m.name.replace(/^models\//, ""))
        .filter((id) => /^(gemini|gemma)/.test(id) && !/tts|image|embedding|live|robotics|computer-use|deep-research|aqa|customtools/i.test(id))
        .map((id) => ({ id, sees: true }));
    },
    pickDefault: (models) => (models.some((m) => m.id === "gemini-flash-latest") ? "gemini-flash-latest" : models[0]?.id),
    fallbackModels: [{ id: "gemini-flash-latest", sees: true }, { id: "gemini-pro-latest", sees: true }],
    async *stream(key, model, system, turns) {
      const contents = turns.map((t) => ({
        role: t.role === "assistant" ? "model" : "user",
        parts: t.image
          ? [{ text: t.text }, { inline_data: { mime_type: "image/jpeg", data: t.image.split(",")[1] } }]
          : [{ text: t.text }],
      }));
      const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`, {
        method: "POST",
        headers: { "x-goog-api-key": key, "content-type": "application/json" },
        body: JSON.stringify({ systemInstruction: { parts: [{ text: system }] }, contents }),
      });
      if (!res.ok) throw new ProviderError(res.status, await res.text());
      let text = "";
      for await (const ev of sseData(res)) {
        if (ev.error) throw new ProviderError(ev.error.code ?? 0, JSON.stringify(ev));
        if (ev.promptFeedback?.blockReason) throw new Error(`Gemini wouldn't answer this (${ev.promptFeedback.blockReason}).`);
        for (const part of ev.candidates?.[0]?.content?.parts ?? []) {
          if (part.thought || !part.text) continue;
          text += part.text;
          yield text;
        }
      }
    },
  },

  anthropic: {
    name: "Claude",
    keyHelp: "console.anthropic.com",
    async listModels(key) {
      const { data } = await getJson("https://api.anthropic.com/v1/models?limit=100", anthropicHeaders(key));
      return data.map((m) => ({ id: m.id, sees: true }));
    },
    pickDefault: (models) => (models.some((m) => m.id === "claude-opus-5-5") ? "claude-opus-5-5" : models[0]?.id),
    fallbackModels: [{ id: "claude-opus-5-5", sees: true }, { id: "claude-sonnet-5-5", sees: true }, { id: "claude-haiku-5-5", sees: true }],
    async *stream(key, model, system, turns) {
      const messages = turns.map((t) => ({
        role: t.role,
        content: t.image
          ? [{ type: "image", source: { type: "base64", media_type: "image/jpeg", data: t.image.split(",")[1] } }, { type: "text", text: t.text }]
          : t.text,
      }));
      const res = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: { ...anthropicHeaders(key), "content-type": "application/json", "anthropic-beta": "server-side-fallback-2026-07-01" },
        body: JSON.stringify({ model, max_tokens: 8000, system, messages, stream: true, output_config: { effort: "low" }, fallbacks: "default" }),
      });
      if (!res.ok) throw new ProviderError(res.status, await res.text());
      let text = "";
      for await (const ev of sseData(res)) {
        if (ev.type === "error") throw new ProviderError(0, JSON.stringify(ev));
        if (ev.type === "content_block_delta" && ev.delta?.type === "text_delta") { text += ev.delta.text; yield text; }
        if (ev.type === "message_delta" && ev.delta?.stop_reason === "refusal") yield `${text}\n(Claude declined to answer this one.)`;
      }
    },
  },
};

function anthropicHeaders(key) {
  return { "x-api-key": key, "anthropic-version": "2023-06-01", "anthropic-dangerous-direct-browser-access": "true" };
}

function detectProvider(key) {
  if (key.startsWith("gsk_")) return "groq";
  if (key.startsWith("xai-")) return "xai";
  if (key.startsWith("AIza")) return "gemini";
  if (key.startsWith("sk-ant-")) return "anthropic";
  if (key.startsWith("sk-or-")) return "openrouter";
  if (key.startsWith("sk-")) return "openai";
  return null;
}
