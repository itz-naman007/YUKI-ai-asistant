// The orchestrator: routes every input through local layers first, and only then the LLM.
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow, LogicalSize } from "@tauri-apps/api/window";
import { api, type ScreenSource, type Settings } from "../lib/ipc";
import { useStore, type UiMessage } from "../app/store";
import { route, parseFlashcards, type Command, type Route } from "./router";
import { SpeechChunker, extractCode, toPlainNotes, stripMarkdown } from "./speech";
import { classify, extractRelevant, LectureBuffer } from "./screenContext";
import { speaker } from "../voice/speaker";
import { VoiceInput } from "../voice/mic";

const S = () => useStore.getState();
export const lecture = new LectureBuffer();
let lectureTimer: number | undefined;
let llmBusy = false;
let lastLevelSent = 0;

// ---------------- voice ----------------
export const voice = new VoiceInput({
  onSpeechStart: () => {
    // Barge-in: the student started talking, so stop talking and stop generating.
    if (speaker.active || llmBusy) interrupt();
    S().set({ status: "listening" });
    void api.ttsWarmup().catch(() => {});
  },
  onUtterance: async (wav) => {
    S().set({ status: "transcribing" });
    try {
      const r = await api.sttTranscribe(wav);
      if (!r.text.trim()) {
        S().set({ status: "idle" });
        return;
      }
      await handleInput(r.text, "voice");
    } catch (e) {
      S().set({ status: "idle" });
      S().showToast(String(e));
      if (/not installed|not downloaded/.test(String(e))) openPanel("settings");
    }
  },
  onLevel: (l) => {
    if (Math.abs(l - lastLevelSent) > 0.04) {
      lastLevelSent = l;
      S().set({ micLevel: l });
    }
  },
  onOpenChange: (open) => S().set({ micOpen: open }),
});

export function interrupt() {
  speaker.stop();
  if (llmBusy) void api.chatCancel();
}

// ---------------- init ----------------
export async function init() {
  const settings = await api.getSettings();
  const sessionId = await api.historyLatestSession();
  const history = await api.historyGet(sessionId);
  S().set({
    settings,
    sessionId,
    messages: history.slice(-60).map(
      (m): UiMessage => ({ id: `h${m.id}`, role: m.role, content: m.content, source: m.source }),
    ),
  });
  applySettings(settings);
  speaker.onActive = (a) => {
    S().set({ status: a ? "speaking" : llmBusy ? "thinking" : "idle" });
    voice.echoGuard = a;
  };
  speaker.onError = (m) => S().showToast(m);
  await listen<boolean>("ptt", (e) => (e.payload ? pttDown() : pttUp()));
  await listen("emergency-stop", () => {
    interrupt();
    S().set({ status: "idle", confirm: null });
    S().showToast("Stopped everything (Ctrl+Alt+X).");
  });
  void refreshEngines();
  void api.hotkeys().then(([ptt]) => S().set({ pttKey: ptt }));
  if (settings.handsFree) void voice.startHandsFree().catch((e) => S().showToast(`Microphone: ${e}`));
  await setWindowSize(settings.layout);
}

export async function refreshEngines() {
  S().set({ engines: await api.enginesStatus() });
}

function applySettings(s: Settings) {
  speaker.engine = s.ttsEngine;
  speaker.rate = s.speechRate;
  voice.sensitivity = s.vadSensitivity;
}

export async function updateSettings(p: Partial<Settings>) {
  const before = S().settings!;
  S().setSettings(p);
  const s = S().settings!;
  applySettings(s);
  await api.saveSettings(s);
  if (p.handsFree !== undefined && p.handsFree !== before.handsFree) {
    if (p.handsFree) await voice.startHandsFree().catch((e) => S().showToast(`Microphone: ${e}`));
    else await voice.close();
  }
  if (p.layout && p.layout !== before.layout) await setWindowSize(p.layout);
}

async function setWindowSize(layout: "compact" | "expanded") {
  const w = getCurrentWindow();
  if (layout === "expanded") await w.setSize(new LogicalSize(1080, 720));
  else await w.setSize(new LogicalSize(380, 620));
}

export function openPanel(panel: "chat" | "study" | "settings" | "usage") {
  S().set({ panel });
  if (S().settings?.layout !== "expanded") void updateSettings({ layout: "expanded" });
}

let pttHeld = false;
let pttOpening: Promise<void> | null = null;
export async function pttDown() {
  if (pttHeld) return;
  pttHeld = true;
  interrupt();
  pttOpening = voice.startPushToTalk().then(
    () => {
      if (pttHeld) S().set({ status: "listening" });
    },
    (e) => {
      pttHeld = false;
      S().showToast(`Microphone unavailable: ${e}`);
      S().set({ status: "idle" });
    },
  );
  await pttOpening; // pttUp() waits for this too, so a quick tap can't leave the mic open
}
export async function pttUp() {
  if (!pttHeld) return;
  pttHeld = false;
  if (pttOpening) await pttOpening;
  await finishPtt();
}
async function finishPtt() {
  await voice.stopPushToTalk(!!S().settings?.handsFree);
  if (S().status === "listening") S().set({ status: "idle" });
}

// ---------------- helpers ----------------
function lastAssistant(): string {
  const m = [...S().messages].reverse().find((m) => m.role === "assistant" && !m.pending && !m.error);
  return m?.content ?? "";
}

function speak(text: string) {
  const s = S().settings!;
  if (!s.speakResponses || s.ttsEngine === "off") return;
  const ch = new SpeechChunker();
  [...ch.push(text), ...ch.end()].forEach((t) => speaker.enqueue(t));
}

/** A reply produced locally (no LLM). Stored in history so the conversation stays complete. */
function reply(content: string, userText?: string, speakIt = true) {
  const st = S();
  st.addMessage({ role: "assistant", content, source: "local" });
  const mode = st.settings!.studyMode;
  if (userText) void api.historyAdd(st.sessionId, "user", userText, mode, "local").catch(() => {});
  void api.historyAdd(st.sessionId, "assistant", content, mode, "local").catch(() => {});
  if (speakIt) speak(content);
  if (!speaker.active) st.set({ status: "idle" });
}

// ---------------- main entry ----------------
export async function handleInput(raw: string, source: "voice" | "text") {
  const text = raw.trim();
  if (!text) return;
  const st = S();
  const s = st.settings!;
  const last = lastAssistant();
  const r = route(text, {
    screenShared: !!st.screen.source,
    hasLastAnswer: !!last,
    lastAnswerHasCode: !!extractCode(last),
    mode: s.studyMode,
  });
  st.addMessage({ role: "user", content: text, source });
  if (r.kind === "command") return runCommand(r.command, r.ack, text);
  if (r.kind === "local") return reply(r.reply, text);
  return runLLM(text, r, source);
}

async function runCommand(c: Command, ack: string, userText: string) {
  const st = S();
  const s = st.settings!;
  const say = (t: string) => t && reply(t, userText);
  switch (c.type) {
    case "stop":
      interrupt();
      st.set({ status: "idle" });
      return;
    case "mute":
      if (c.on) speaker.stop();
      await updateSettings({ speakResponses: !c.on });
      return say(ack);
    case "avatar":
      await updateSettings({ avatarMode: c.on ? (s.avatarMode === "off" ? "3d" : s.avatarMode) : "off" });
      return say(ack);
    case "minimize":
      return getCurrentWindow().minimize();
    case "settings":
      return openPanel("settings");
    case "layout":
      return updateSettings({ layout: c.layout });
    case "clear":
      return newSession(ack);
    case "share":
      if (c.on) st.set({ pickerOpen: true });
      else stopSharing();
      return say(c.on ? "" : ack);
    case "readScreen": {
      if (!st.screen.source) {
        st.set({ pickerOpen: true });
        return say("Pick a window or display to share first, then ask me to read it.");
      }
      const cap = await captureScreen(true);
      if (!cap) return;
      const t = cap.text.trim();
      return reply(t ? `Here's the text I can read (${classify(t)}):\n\n\`\`\`\n${t.slice(0, 6000)}\n\`\`\`` : "I couldn't find any readable text on that screen.", userText, !t);
    }
    case "copy": {
      const last = lastAssistant();
      const text = c.what === "code" ? extractCode(last) : toPlainNotes(last);
      if (!text) return say(c.what === "code" ? "There's no code in my last answer." : "There's nothing to copy yet.");
      await api.clipboardCopy(text);
      st.showToast(ack);
      return;
    }
    case "typeLast": {
      const last = lastAssistant();
      const text = c.what === "code" ? extractCode(last) ?? toPlainNotes(last) : toPlainNotes(last);
      return requestTyping(text, c.what === "code" ? "Type this code?" : "Type my last answer?");
    }
    case "scroll":
      try {
        const target = await api.typingTarget();
        if (!target) return say("Click into the window you want scrolled first, then ask again.");
        await api.automationScroll(c.amount, target.hwnd);
      } catch (e) {
        st.showToast(String(e));
      }
      return;
    case "mode":
      await updateSettings({ studyMode: c.mode });
      return say(ack);
    case "cards":
      st.set({ cardsOpen: true });
      openPanel("study");
      return;
    case "lecture":
      if (c.on) return startLecture(userText);
      stopLecture();
      return say(`Lecture capture stopped. I collected about ${Math.round(lecture.size / 5)} words. Say "summarize this lecture" for notes.`);
    case "searchNotes": {
      const hits = await api.materialsSearch(c.query);
      if (!hits.length) return say(`I couldn't find "${c.query}" in your study materials. Add files in the Study tab.`);
      const body = hits
        .slice(0, 3)
        .map((h) => `**${h.material}**\n> ${h.content.slice(0, 400).replace(/\n+/g, " ")}${h.content.length > 400 ? "…" : ""}`)
        .join("\n\n");
      return reply(`Found ${hits.length} match${hits.length > 1 ? "es" : ""} for "${c.query}":\n\n${body}`, userText, false);
    }
    case "handsFree":
      await updateSettings({ handsFree: c.on });
      return say(ack);
    case "quality":
      await updateSettings({ quality: "low" });
      return say(ack);
  }
}

export async function newSession(ack = "") {
  interrupt();
  const st = S();
  const id = Math.max(st.sessionId, await api.historyLatestSession()) + 1;
  st.set({ sessionId: id, messages: [], status: "idle" });
  if (ack) reply(ack);
}

async function runLLM(text: string, r: Extract<Route, { kind: "llm" }>, source: string) {
  const st = S();
  const s = st.settings!;
  let screenText: string | undefined;
  let screenKind: string | undefined;
  let useImage = false;

  if (r.needsScreen) {
    if (!st.screen.source) {
      st.set({ pickerOpen: true });
      return reply("I can't see your screen yet. Choose a window or display to share, then ask me again.", text);
    }
    const cap = await captureScreen(true);
    if (!cap) return;
    const rel = extractRelevant(cap.text, text, 3600);
    screenText = rel.text;
    screenKind = rel.kind;
    useImage = s.allowImages && !!s.modelVision && (r.needsImage || rel.text.length < 80);
    if (!screenText.trim() && !useImage) {
      return reply(
        "I couldn't read any text on the shared screen. If it's a diagram or picture, enable “Allow screenshots to AI” and set a vision model in Settings → AI.",
        text,
      );
    }
  }
  if (r.useLecture) {
    const lt = lecture.text();
    if (lt) {
      screenText = extractRelevant(lt, text, 6000).text;
      screenKind = "lecture slides/transcript collected over time";
    } else if (!screenText) {
      return reply('I have no lecture content yet. Share the lecture window and say "start lecture notes", or ask while it is on screen.', text);
    }
  }

  const mode = r.mode ?? s.studyMode;
  const id = st.addMessage({ role: "assistant", content: "", pending: true, source: s.llmProvider });
  llmBusy = true;
  st.set({ status: "thinking" });
  const speakOn = s.speakResponses && s.ttsEngine !== "off";
  const chunker = new SpeechChunker();
  let full = "";
  let patchQueued = false;
  const flush = () => {
    patchQueued = false;
    S().patchMessage(id, { content: full });
  };

  await new Promise<void>((resolve) => {
    api
      .chatSend(
        {
          sessionId: st.sessionId,
          text: r.prompt ?? text,
          displayText: text,
          mode,
          screenText,
          screenKind,
          useImage,
          source,
        },
        (e) => {
          if (e.event === "token") {
            full += e.text;
            if (!patchQueued) {
              patchQueued = true;
              setTimeout(flush, 60); // batch renders: ~16 updates/s instead of one per token
            }
            if (speakOn) chunker.push(e.text).forEach((t) => speaker.enqueue(t));
          } else if (e.event === "done") {
            full = e.full;
            const meta = `${e.model}${e.cached ? " · cached" : ""} · ${e.promptTokens}+${e.completionTokens} tokens · ${(e.ms / 1000).toFixed(1)}s${e.notesUsed ? ` · ${e.notesUsed} note excerpt(s)` : ""}${screenText ? " · screen" : ""}`;
            S().patchMessage(id, { content: full, pending: false, meta, source: e.cached ? "cache" : s.llmProvider });
            if (speakOn) chunker.end().forEach((t) => speaker.enqueue(t));
            resolve();
          } else {
            S().patchMessage(id, { content: friendlyError(e.message), pending: false, error: true });
            resolve();
          }
        },
      )
      .catch((err) => {
        S().patchMessage(id, { content: friendlyError(String(err)), pending: false, error: true });
        resolve();
      });
  });
  llmBusy = false;
  if (!speaker.active) S().set({ status: "idle" });

  if (!full.trim()) return;
  if (r.postAction === "flashcards") {
    const cards = parseFlashcards(full);
    if (cards.length) {
      const deck = text.replace(/.*\b(about|on|for|from)\b/i, "").replace(/[?.!]+$/, "").trim().slice(0, 40) || "General";
      const n = await api.cardsAdd(deck, cards);
      S().showToast(`Saved ${n} flashcards to “${deck}”. Say “review my flashcards”.`);
    }
  } else if (r.postAction === "type") {
    const code = mode === "coding" ? extractCode(full) : null;
    await requestTyping(code ?? toPlainNotes(full), code ? "Type this code?" : "Type these notes?");
  }
}

function friendlyError(msg: string): string {
  if (/Cannot reach Ollama/i.test(msg))
    return `${msg}\n\nStart Ollama (it runs from the system tray), or pick another provider in Settings → AI. Commands, maths, note search and screen reading still work without it.`;
  if (/not found|pull/i.test(msg) && /model/i.test(msg)) return `${msg}\n\nPull the model with \`ollama pull <name>\` or choose an installed model in Settings → AI.`;
  if (/401|403|api key|unauthor/i.test(msg)) return `${msg}\n\nCheck the API key in Settings → AI.`;
  return `Something went wrong: ${msg}`;
}

// ---------------- typing ----------------
export async function requestTyping(text: string, title = "Type this text?") {
  const st = S();
  if (!text.trim()) return st.showToast("Nothing to type.");
  const mode = st.settings!.typingMode;
  const action: "type" | "paste" = mode === "type" ? "type" : mode === "paste" ? "paste" : text.includes("\n") || text.length > 200 ? "paste" : "type";
  const target = await api.typingTarget();
  if (!target) return st.showToast("Click into the app you want me to type in, then ask again.");
  const res = await new Promise<{ ok: boolean; action: "type" | "paste" }>((resolve) =>
    st.set({ confirm: { title, text, action, target, resolve: (ok, action) => resolve({ ok, action }) } }),
  );
  S().set({ confirm: null });
  if (!res.ok) return;
  interrupt();
  try {
    const n = await api.automationRun(res.action, text, target.hwnd);
    S().showToast(`${res.action === "paste" ? "Pasted" : "Typed"} ${n} characters.`);
  } catch (e) {
    S().showToast(String(e) === "stopped" ? "Typing stopped." : `Typing failed: ${e}`);
  }
}

// ---------------- screen ----------------
export async function startSharing(src: ScreenSource) {
  S().set({ pickerOpen: false, screen: { ...S().screen, source: src, thumb: "", text: "", kind: "" } });
  await captureScreen(true);
}

export function stopSharing() {
  stopLecture();
  S().set({ screen: { source: null, thumb: "", text: "", kind: "", at: 0, busy: false } });
  void api.screenRelease();
}

export async function captureScreen(thumb: boolean) {
  const st = S();
  const src = st.screen.source;
  if (!src) return null;
  st.set({ screen: { ...st.screen, busy: true } });
  try {
    const cap = await api.screenCapture({ kind: src.kind, id: src.id }, thumb);
    S().set({
      screen: { ...S().screen, busy: false, thumb: cap.thumb || S().screen.thumb, text: cap.text, kind: classify(cap.text), at: Date.now() },
    });
    return cap;
  } catch (e) {
    S().set({ screen: { ...S().screen, busy: false } });
    S().showToast(`Screen capture failed: ${e}`);
    if (/closed|not found/.test(String(e))) stopSharing();
    return null;
  }
}

// ---------------- lecture capture ----------------
function startLecture(userText: string) {
  const st = S();
  if (!st.screen.source) {
    st.set({ pickerOpen: true });
    return reply("Share the lecture window first, then say “start lecture notes”.", userText);
  }
  stopLecture();
  lecture.clear();
  const tick = async () => {
    const cap = await captureScreen(false);
    if (cap) {
      lecture.add(cap.text);
      S().set({ lecture: { on: true, chars: lecture.size } });
    }
  };
  void tick();
  lectureTimer = window.setInterval(tick, 20000);
  st.set({ lecture: { on: true, chars: 0 } });
  reply("Lecture capture is on. I'll read the shared window every 20 seconds, on this computer only. Say “stop lecture notes” when done.", userText);
}

export function stopLecture() {
  if (lectureTimer) clearInterval(lectureTimer);
  lectureTimer = undefined;
  S().set({ lecture: { on: false, chars: lecture.size } });
}

export { stripMarkdown };
