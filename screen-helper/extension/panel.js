const log = document.getElementById("log");
const input = document.getElementById("input");
const keyForm = document.getElementById("keyform");
const keyInput = document.getElementById("keyinput");
const modelSelect = document.getElementById("model");
const providerLabel = document.getElementById("provider");

let apiKey = null;
let providerId = null;
let models = [];
let conversation = [];
let busy = false;

const provider = () => PROVIDERS[providerId];

function addBubble(cls, text) {
  const el = document.createElement("div");
  el.className = cls;
  el.textContent = text;
  log.append(el);
  log.scrollTop = log.scrollHeight;
  return el;
}

function showKeyForm() {
  keyForm.hidden = false;
  keyInput.focus();
}

function friendly(err) {
  if (!(err instanceof ProviderError)) {
    return err instanceof TypeError ? `Couldn't reach ${provider().name}. Check your internet connection.` : err.message;
  }
  if (err.badKey) return `${provider().name} didn't accept that API key. Click 'API key' and paste it again.`;
  if (err.status === 429) return `${provider().name}'s limit was reached for now. Wait a minute and try again. (${err.message.slice(0, 200)})`;
  return `${provider().name} said ${err.status || "error"}: ${err.message.slice(0, 300)}`;
}

async function loadKey() {
  const stored = await chrome.storage.local.get(["apiKey", "geminiKey", "groqKey"]);
  apiKey = stored.apiKey ?? stored.geminiKey ?? stored.groqKey ?? null;
  providerId = apiKey ? detectProvider(apiKey) : null;
  providerLabel.textContent = providerId ? provider().name : "no key yet";
}

function fillModelMenu(selected) {
  modelSelect.innerHTML = "";
  const sorted = [...models].sort((a, b) => Number(b.sees) - Number(a.sees) || a.id.localeCompare(b.id));
  for (const m of sorted) modelSelect.add(new Option(m.sees ? `👁 ${m.id}` : m.id, m.id));
  if (selected && !models.some((m) => m.id === selected)) modelSelect.add(new Option(selected, selected));
  modelSelect.value = selected ?? "";
}

async function loadModels() {
  modelSelect.innerHTML = "";
  if (!providerId) return;
  const p = provider();
  let note = "";
  try {
    models = await p.listModels(apiKey);
  } catch (err) {
    models = p.fallbackModels;
    if (err instanceof ProviderError && err.badKey) note = friendly(err);
  }
  if (!models.length) models = p.fallbackModels;
  const savedKey = `model:${providerId}`;
  const saved = (await chrome.storage.local.get(savedKey))[savedKey];
  const chosen = models.some((m) => m.id === saved) ? saved : p.pickDefault(models) ?? p.fallbackModels[0].id;
  fillModelMenu(chosen);
  chrome.storage.local.set({ [savedKey]: chosen });
  if (note) addBubble("a", note);
}

modelSelect.onchange = () => chrome.storage.local.set({ [`model:${providerId}`]: modelSelect.value });

document.getElementById("key").onclick = showKeyForm;

keyForm.onsubmit = async (e) => {
  e.preventDefault();
  const key = keyInput.value.trim();
  if (!key) return;
  if (!detectProvider(key)) {
    addBubble("a", "I don't recognise that key. Supported: Groq (gsk_…), Grok/xAI (xai-…), Gemini (AIza…), OpenAI (sk-…), OpenRouter (sk-or-…), Claude (sk-ant-…).");
    return;
  }
  await chrome.storage.local.set({ apiKey: key });
  await chrome.storage.local.remove(["geminiKey", "groqKey"]);
  keyInput.value = "";
  keyForm.hidden = true;
  await loadKey();
  addBubble("a", `${provider().name} key saved. Loading models…`);
  await loadModels();
  addBubble("a", `Using ${modelSelect.value}. Click 'Look at this tab'.`);
};

async function captureTab() {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  const url = tab?.url ?? "";
  if (/^(chrome|edge|about|chrome-extension|devtools|view-source):/.test(url) || url.startsWith("https://chromewebstore.google.com")) {
    throw new Error(`Chrome doesn't let extensions see this page (${url.split("?")[0] || "a Chrome page"}). Switch to the tab with your questions, then click 'Look at this tab'.`);
  }
  try {
    return await chrome.tabs.captureVisibleTab(tab.windowId, { format: "jpeg", quality: 80 });
  } catch (err) {
    if (url.startsWith("file:")) throw new Error("This is a file on your computer. In chrome://extensions, click Details on Screen Helper and turn on 'Allow access to file URLs'.");
    throw new Error(`Couldn't take a screenshot of this tab: ${err.message}`);
  }
}

function imageModelsToTry(current) {
  const p = provider();
  const others = models.filter((m) => m.sees && m.id !== current).map((m) => m.id);
  const preferred = p.pickDefault(models);
  return [...new Set([preferred, ...others])].filter((id) => id && id !== current).slice(0, 3);
}

async function streamInto(bubble, model, turns) {
  let text = "";
  for await (text of provider().stream(apiKey, model, PROMPT, turns)) {
    bubble.textContent = text || "Thinking…";
    log.scrollTop = log.scrollHeight;
  }
  return text;
}

async function ask(turn) {
  if (!apiKey) {
    addBubble("a", "Click 'API key' and paste a key first.");
    showKeyForm();
    return;
  }
  busy = true;
  const bubble = addBubble("a", "Thinking…");
  const turns = [...conversation, turn];
  const hasImage = turns.some((t) => t.image);
  try {
    let answer;
    try {
      answer = await streamInto(bubble, modelSelect.value, turns);
    } catch (err) {
      if (!(err instanceof ProviderError && err.modelProblem && hasImage)) throw err;
      const from = modelSelect.value;
      let lastErr = err;
      for (const next of imageModelsToTry(from)) {
        try {
          answer = await streamInto(bubble, next, turns);
          fillModelMenu(next);
          chrome.storage.local.set({ [`model:${providerId}`]: next });
          log.insertBefore(Object.assign(document.createElement("div"), { className: "q", textContent: `"${from}" couldn't read the screenshot, so I switched to ${next}.` }), bubble);
          lastErr = null;
          break;
        } catch (e) {
          lastErr = e;
          if (!(e instanceof ProviderError && e.modelProblem)) break;
        }
      }
      if (lastErr) throw lastErr;
    }
    if (!answer) throw new Error("No answer came back. Try again.");
    conversation.push(turn, { role: "assistant", text: answer });
  } catch (err) {
    bubble.textContent = `Error: ${friendly(err)}`;
  }
  busy = false;
}

async function lookAtTab() {
  if (busy) return;
  log.innerHTML = "";
  conversation = [];
  let image;
  try {
    image = await captureTab();
  } catch (err) {
    addBubble("a", err.message);
    return;
  }
  await ask({ role: "user", text: "Answer the questions in this screenshot.", image });
}

document.getElementById("look").onclick = lookAtTab;

document.getElementById("form").onsubmit = (e) => {
  e.preventDefault();
  const q = input.value.trim();
  if (!q || busy) return;
  input.value = "";
  if (!conversation.length) {
    addBubble("a", "Click 'Look at this tab' first.");
    return;
  }
  addBubble("q", q);
  ask({ role: "user", text: q });
};

document.getElementById("version").textContent = `v${chrome.runtime.getManifest().version}`;

(async () => {
  await loadKey();
  await loadModels();
  if (apiKey) lookAtTab();
  else {
    addBubble("a", "Click 'API key' and paste a key from Groq, Grok (xAI), Gemini, OpenAI, OpenRouter or Claude to get started.");
    showKeyForm();
  }
})();
