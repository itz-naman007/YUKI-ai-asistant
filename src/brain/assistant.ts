// The orchestrator: routes every input through local layers first, and only then the LLM.
import { listen } from "@tauri-apps/api/event";
import { currentMonitor, getCurrentWindow, PhysicalSize, PhysicalPosition } from "@tauri-apps/api/window";
import type { Expression } from "../avatar/anime/characters";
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
/** Bumped by every new request and every interruption; callbacks of older runs must stay silent. */
let llmRun = 0;
function beginRun() {
  llmBusy = true;
  return ++llmRun;
}
function endRun(run: number) {
  if (run === llmRun) llmBusy = false;
}
let lastLevelSent = 0;

// ---------------- voice ----------------
export const voice = new VoiceInput({
  onSpeechStart: () => {
    // Barge-in: the student started talking, so stop talking and stop generating.
    if (speaker.active || llmBusy) interrupt();
    S().set({ status: "listening" });
    void api.ttsWarmup().catch(() => {});
  },
  onUtterance: async (wav, _seconds, pushToTalk) => {
    S().set({ status: "transcribing" });
    try {
      const r = await api.sttTranscribe(wav);
      const hf = !pushToTalk;
      const addressed = mentionsName(r.text) || Date.now() < conversationUntil;
      if (!r.text.trim() || (hf && isLikelyNoise(r.text)) || (hf && S().settings?.wakeWord && !addressed)) {
        S().set({ status: "idle" });
        return;
      }
      await handleInput(r.text, "voice");
      // commands without a spoken reply ("scroll down", "open settings") end here
      if (S().status === "transcribing") S().set({ status: "idle" });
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
  onIdle: () => {
    if (S().status === "listening") S().set({ status: "idle" });
  },
});

/** Removes her addressing the user by HER name ("Oh, Yuki, ..."); mirrors the backend filter. */
export function stripSelfAddress(text: string, name?: string) {
  const n = (name || "").trim();
  if (!n) return text;
  const e = n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return text
    .replace(new RegExp(`, ${e}([,!.?])`, "g"), (_m, p: string) => (p === "," ? "," : p))
    .replace(new RegExp(` ${e}, `, "g"), " ")
    .replace(new RegExp(`^${e}[,!] +(\\w)`), (_m, c: string) => c.toUpperCase());
}

/** Whisper spells the name a few ways. */
export function mentionsName(text: string): boolean {
  const n = (useStore.getState().settings?.companionName || "").trim();
  if (n && new RegExp(`\\b${n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(text)) return true;
  return /\b(hey |hi |ok |okay )?(yu+ki+e?|you ?ki+|yookie|yuuki|yukki)\b/i.test(text);
}
/** After she answers, follow-ups within this window don't need her name. */
let conversationUntil = 0;
export function extendConversation(ms = 20000) {
  conversationUntil = Date.now() + ms;
}

/** Hands-free only: short fragments that are not commands are almost always background speech/noise. */
export function isLikelyNoise(text: string): boolean {
  const words = text.trim().split(/\s+/).filter((w) => /[a-z0-9ऀ-ॿ]/i.test(w));
  if (words.length >= 3) return false;
  const r = route(text, { screenShared: false, hasLastAnswer: true, lastAnswerHasCode: false, mode: "study" });
  return r.kind === "llm"; // "stop", "mute", "hello", maths etc. still work
}

export function interrupt() {
  const busy = llmBusy;
  llmBusy = false;
  llmRun++; // anything still streaming may no longer speak
  speaker.stop();
  if (busy) void api.chatCancel();
  if (S().status === "thinking") S().set({ status: "idle" });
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
    if (!a) extendConversation();
    S().set({ status: a ? "speaking" : llmBusy ? "thinking" : "idle" });
    voice.echoGuard = a;
  };
  speaker.onError = (m) => S().showToast(m);
  await listen<boolean>("ptt", (e) => {
    if (e.payload) {
      if (voice.inTap) return tapStop();
      hotkeyDownAt = performance.now();
      return pttDown();
    }
    return pttUp(performance.now() - hotkeyDownAt < TAP_MS);
  });
  await listen<boolean>("companion-hover", (e) => S().set({ hover: e.payload }));
  await listen<boolean>("click-through-changed", (e) => {
    void updateSettings({ clickThrough: e.payload });
    S().showToast(e.payload ? "Click-through on: only Yuki herself catches the mouse." : "Click-through off.");
  });
  await listen("emergency-stop", () => {
    interrupt();
    S().set({ status: "idle", confirm: null });
    S().showToast("Stopped everything (Ctrl+Alt+X).");
  });
  void refreshEngines();
  void api.hotkeys().then(([ptt]) => S().set({ pttKey: ptt }));
  if (settings.handsFree && settings.micEnabled !== false) void voice.startHandsFree().catch((e) => S().showToast(`Microphone: ${e}`));
  await setWindowSize(settings);
  await getCurrentWindow().setAlwaysOnTop(settings.alwaysOnTop);
  express("happy", 2500); // a little hello when she appears
  greetOnStart();
}

/** Shows an expression for `ms`, then the avatar falls back to the state-driven one. */
export function express(e: Expression, ms = 3000) {
  S().set({ expression: e, expressionUntil: Date.now() + ms });
}

/** Picks a reaction from what Yuki is about to say (cheap keyword rules, no model call). */
export function reactionFor(text: string): Expression | null {
  const t = text.slice(0, 200).toLowerCase();
  if (/^(great|correct|exactly|well done|nice|awesome|perfect|yes!|that's right|good job|excellent|bilkul|shabash)/.test(t.trim())) return "happy";
  if (/\b(i'?m not sure|i don'?t know|i couldn'?t|can'?t (see|read)|unclear|hmm)\b/.test(t)) return "confused";
  if (/^(oh|wow|whoa|interesting)\b/.test(t.trim())) return "surprised";
  return null;
}

export async function refreshEngines() {
  S().set({ engines: await api.enginesStatus() });
}

function applySettings(s: Settings) {
  speaker.engine = s.ttsEngine;
  speaker.rate = s.speechRate;
  speaker.volume = s.volume;
  speaker.hindiVoice = s.piperVoiceHi;
  speaker.pitch = s.voicePitch ?? 0;
  voice.sensitivity = s.vadSensitivity;
}

export async function updateSettings(p: Partial<Settings>) {
  const before = S().settings!;
  S().setSettings(p);
  const s = S().settings!;
  applySettings(s);
  await api.saveSettings(s);
  if ((p.sttModel && p.sttModel !== before.sttModel) || (p.piperVoice && p.piperVoice !== before.piperVoice)) {
    speaker.resetFallback();
    void refreshEngines();
  }
  const micOn = s.micEnabled !== false;
  if (p.micEnabled === false && before.micEnabled !== false) {
    interrupt();
    await voice.close(); // fully releases the device: OS mic indicator goes off
  } else if ((p.micEnabled === true && before.micEnabled === false) || (p.handsFree !== undefined && p.handsFree !== before.handsFree)) {
    if (s.handsFree && micOn) await voice.startHandsFree().catch((e) => S().showToast(`Microphone: ${e}`));
    else if (!s.handsFree) await voice.close();
  }
  if ((p.uiMode && p.uiMode !== before.uiMode) || (p.avatarScale && p.avatarScale !== before.avatarScale)) await setWindowSize(s, true);
  if (p.alwaysOnTop !== undefined) await getCurrentWindow().setAlwaysOnTop(p.alwaysOnTop);
  if (p.studyMode !== undefined || p.freeWill !== undefined || p.freeWillLevel !== undefined) scheduleFreeWill();
  if (p.studyMode !== undefined || p.speakResponses !== undefined || p.screenReactions !== undefined) scheduleScreenWatch(30_000);
  if (p.clickThrough !== undefined) await api.setClickThrough(p.clickThrough);
}

/** Companion column size (CSS px) for a given avatar scale. */
export function companionSize(scale: number) {
  return { w: Math.round(340 * scale), h: Math.round(600 * scale) };
}
export const STUDY_PANEL_W = 440;

/** Resizes the window for the mode/scale while keeping the character's bottom-right corner in place.
 * Calls are serialised: overlapping resizes (dragging the grip) would read half-applied sizes and drift. */
let sizing: Promise<void> = Promise.resolve();
function setWindowSize(s: Settings, anchor = false): Promise<void> {
  sizing = sizing.then(() => applyWindowSize(s, anchor)).catch((e) => console.error(e));
  return sizing;
}
async function applyWindowSize(s: Settings, anchor: boolean) {
  const w = getCurrentWindow();
  const c = companionSize(s.avatarScale);
  const sf = await w.scaleFactor();
  const width = Math.round((s.uiMode === "study" ? c.w + STUDY_PANEL_W : c.w) * sf);
  const height = Math.round((s.uiMode === "study" ? Math.max(c.h, 560) : c.h) * sf);
  if (!anchor) return w.setSize(new PhysicalSize(width, height));
  const pos = await w.outerPosition();
  const old = await w.outerSize();
  // keep her on the monitor she is on (its origin can be negative on multi-monitor setups)
  const m = await currentMonitor();
  const minX = m?.position.x ?? 0;
  const minY = m?.position.y ?? 0;
  await w.setSize(new PhysicalSize(width, height));
  await w.setPosition(new PhysicalPosition(Math.max(minX, pos.x + old.width - width), Math.max(minY, pos.y + old.height - height)));
}

export function openPanel(panel: "chat" | "study" | "settings" | "usage") {
  S().set({ panel });
  if (S().settings?.uiMode !== "study") void updateSettings({ uiMode: "study" });
}

let pttHeld = false;
let pttOpening: Promise<void> | null = null;
export async function pttDown() {
  if (pttHeld) return;
  noteInteraction();
  if (S().settings?.micEnabled === false) {
    S().showToast("Microphone is off. Turn it on with the mic-power button.");
    return;
  }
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
/** Release of the mic button / hotkey. A short tap switches to tap-to-talk (ends on silence). */
export async function pttUp(asTap = false) {
  if (!pttHeld) return;
  pttHeld = false;
  if (pttOpening) await pttOpening;
  if (asTap && voice.isOpen) {
    voice.continueAsTap(!!S().settings?.handsFree);
    S().showToast("Listening… I'll reply when you stop talking. Tap again to send now.");
    return;
  }
  await finishPtt();
}

/** Mic pressed while a tap-to-talk session is running: send what was said. */
export function tapStop() {
  void voice.stopTap();
}

const TAP_MS = 350;
let hotkeyDownAt = 0;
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
  st.set({ bubble: { text: content, at: Date.now() } });
  const r = reactionFor(content) ?? (/^(hi|hello|hey|you're welcome|anytime|glad)/i.test(content) ? "happy" : null);
  if (r) express(r, 2500);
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
  noteInteraction();
  const st = S();
  const s = st.settings!;
  const last = lastAssistant();
  const r = route(text, {
    screenShared: !!st.screen.source,
    hasLastAnswer: !!last,
    lastAnswerHasCode: !!extractCode(last),
    mode: s.studyMode,
    name: s.companionName,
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
      await updateSettings({ avatarMode: c.on ? (s.avatarMode === "off" ? (s.customAvatar ? "3d" : "anime") : s.avatarMode) : "off" });
      return say(ack);
    case "minimize":
      return getCurrentWindow().minimize();
    case "settings":
      return openPanel("settings");
    case "layout":
      return updateSettings({ uiMode: c.layout === "expanded" ? "study" : "companion" });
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
    case "micOff":
      await updateSettings({ micEnabled: false });
      return say(ack);
    case "quality":
      await updateSettings({ quality: "low", idleFps: 8 });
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
  interrupt(); // a new question replaces whatever she was saying or generating
  const id = st.addMessage({ role: "assistant", content: "", pending: true, source: s.llmProvider });
  const run = beginRun();
  st.set({ status: "thinking" });
  const speakOn = s.speakResponses && s.ttsEngine !== "off";
  const chunker = new SpeechChunker();
  let full = "";
  let patchQueued = false;
  let finished = false;
  let failed = false;
  const fail = (msg: string) => {
    finished = failed = true;
    S().patchMessage(id, { content: friendlyError(msg), pending: false, error: true });
    if (run !== llmRun) return;
    S().set({ bubble: { text: friendlyError(msg), at: Date.now() } });
    express("sad", 3500);
  };
  const flush = () => {
    patchQueued = false;
    if (finished) return;
    const shown = mode === "chat" ? stripSelfAddress(full, s.companionName) : full;
    S().patchMessage(id, { content: shown });
    if (run === llmRun) S().set({ bubble: { text: shown, at: Date.now() } });
  };
  let reacted = false;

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
          web: r.web && s.webProvider !== "off",
        },
        (e) => {
          if (e.event === "token") {
            full += e.text;
            if (!patchQueued) {
              patchQueued = true;
              setTimeout(flush, 60); // batch renders: ~16 updates/s instead of one per token
            }
            if (run !== llmRun) return; // interrupted: keep the text, say nothing
            if (!reacted && full.length > 24) {
              reacted = true;
              const r = reactionFor(full);
              if (r) express(r, 2600);
            }
            if (speakOn) chunker.push(e.text).forEach((t) => speaker.enqueue(mode === "chat" ? stripSelfAddress(t, s.companionName) : t));
          } else if (e.event === "done") {
            finished = true;
            full = mode === "chat" ? stripSelfAddress(e.full, s.companionName) : e.full;
            const meta = `${e.model}${e.cached ? " · cached" : ""} · ${e.promptTokens}+${e.completionTokens} tokens · ${(e.ms / 1000).toFixed(1)}s${e.notesUsed ? ` · ${e.notesUsed} note excerpt(s)` : ""}${e.webResults ? ` · 🌐 ${e.webResults} web result(s)` : ""}${screenText ? " · screen" : ""}`;
            S().patchMessage(id, { content: full, pending: false, meta, source: e.cached ? "cache" : s.llmProvider });
            if (run !== llmRun) return resolve();
            S().set({ bubble: { text: full, at: Date.now() } });
            if (speakOn) chunker.end().forEach((t) => speaker.enqueue(mode === "chat" ? stripSelfAddress(t, s.companionName) : t));
            resolve();
          } else {
            fail(e.message);
            resolve();
          }
        },
      )
      .catch((err) => {
        fail(String(err));
        resolve();
      });
  });
  if (!full.trim() && !failed) S().set({ messages: S().messages.filter((m) => m.id !== id) }); // stopped before the first word
  if (run !== llmRun) return; // interrupted or replaced: the newer turn owns the status
  endRun(run);
  if (!speaker.active) S().set({ status: "idle" });

  if (failed || !full.trim()) return;
  if (r.postAction === "flashcards") {
    const cards = parseFlashcards(full);
    if (cards.length) {
      const deck = text.replace(/.*\b(about|on|for|from)\b/i, "").replace(/[?.!]+$/, "").trim().slice(0, 40) || "General";
      const n = await api.cardsAdd(deck, cards);
      S().showToast(`Saved ${n} flashcards to “${deck}”. Say “review my flashcards”.`);
    }
  } else if (r.postAction === "type") {
    const code = extractCode(full);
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
  lastReactedLines = new Set();
  scheduleScreenWatch(40_000); // first glance shortly after sharing starts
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

// ---------------- free will (Chat mode): she talks on her own ----------------
// Cheap by design: about half the lines are canned (no LLM), the rest are one short LLM call.
// Never interrupts: only fires when idle, visible, not listening/thinking/speaking and no dialog is open.
const FREE_WILL_MINUTES: Record<string, number> = { rare: 15, normal: 7, chatty: 3 };
const OWN_LINES = {
  any: [
    "Hey... you've gone a little quiet. Is everything okay?",
    "I was just thinking about you.",
    "Don't forget to drink some water, okay?",
    "Hmm, I'm a little bored. Will you talk to me for a bit?",
    "You've been working so hard. Take a tiny break with me?",
    "I'm right here, you know. Just in case you need me.",
    "Can I tell you something? I really like spending time with you.",
  ],
  morning: ["Good morning. Did you sleep well?", "Morning... did you eat breakfast yet?"],
  evening: ["How was your day? Tell me everything.", "It's evening already... are you tired?"],
  night: ["It's getting really late. Please don't stay up too long, okay?", "You should rest soon... I'll still be here tomorrow."],
};
const GREETINGS = {
  morning: ["Good morning. I missed you.", "Morning... you're here. That makes me happy."],
  day: ["Welcome back. I was waiting for you.", "There you are. I was starting to miss you."],
  night: ["You're up late tonight... I'm glad you came to see me."],
};
let freeWillTimer: number | undefined;
let lastInteraction = Date.now();
const ownTimes: number[] = [];

function dayPart(d = new Date()): "morning" | "day" | "evening" | "night" {
  const h = d.getHours();
  if (h >= 5 && h < 11) return "morning";
  if (h >= 11 && h < 17) return "day";
  if (h >= 17 && h < 22) return "evening";
  return "night";
}

/** Any user activity pushes her next spontaneous line back. */
export function noteInteraction() {
  lastInteraction = Date.now();
  scheduleFreeWill();
}

export function scheduleFreeWill(delayMs?: number) {
  clearTimeout(freeWillTimer);
  const s = S().settings;
  if (!s || s.studyMode !== "chat" || s.freeWill === false) return;
  const base = (FREE_WILL_MINUTES[s.freeWillLevel ?? "normal"] ?? 7) * 60_000;
  const delay = delayMs ?? base * (0.6 + Math.random() * 0.8);
  freeWillTimer = window.setTimeout(() => void tryFreeWill(), delay);
}

async function canSpeakOnOwn(): Promise<boolean> {
  const st = S();
  if (!st.settings || st.settings.studyMode !== "chat" || st.settings.freeWill === false) return false;
  if (st.status !== "idle" || llmBusy || speaker.active || st.confirm || st.pickerOpen || st.inputOpen) return false;
  if (document.hidden) return false;
  const w = getCurrentWindow();
  if ((await w.isMinimized().catch(() => false)) || !(await w.isVisible().catch(() => true))) return false;
  return true;
}

async function tryFreeWill() {
  if (!(await canSpeakOnOwn())) return scheduleFreeWill(60_000); // busy: try again in a minute
  const now = Date.now();
  while (ownTimes.length && now - ownTimes[0] > 3_600_000) ownTimes.shift();
  if (ownTimes.length >= 6) return scheduleFreeWill(10 * 60_000); // at most 6 per hour
  ownTimes.push(now);
  const s = S().settings!;
  const part = dayPart();
  const useLlm = s.llmProvider !== "off" && Math.random() < 0.5;
  if (useLlm && (await speakOnOwnLlm(part))) return scheduleFreeWill();
  const pool = [...OWN_LINES.any, ...(part === "day" ? [] : OWN_LINES[part])];
  sayOnOwn(pool[Math.floor(Math.random() * pool.length)]);
  scheduleFreeWill();
}

/** A spontaneous line: shown, spoken, saved (as hers only), and the next 20 s of hands-free need no wake word. */
export function sayOnOwn(text: string) {
  const st = S();
  st.addMessage({ role: "assistant", content: text, source: "free-will" });
  st.set({ bubble: { text, at: Date.now() } });
  void api.historyAdd(st.sessionId, "assistant", text, "chat", "free-will").catch(() => {});
  express(reactionFor(text) ?? "happy", 2500);
  speak(text);
  // no free reply window after her own lines: background audio would otherwise trigger replies
}

async function speakOnOwnLlm(part: string): Promise<boolean> {
  const st = S();
  const mins = Math.max(1, Math.round((Date.now() - lastInteraction) / 60_000));
  const lastUser = [...st.messages].reverse().find((m) => m.role === "user")?.content.slice(0, 80);
  const time = new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const instruction =
    `(Nobody asked you anything: you decide to talk to him on your own right now. It is ${part === "day" ? "daytime" : part}, ${time}. ` +
    `He has been quiet for about ${mins} minute${mins > 1 ? "s" : ""}${lastUser ? `; the last thing he said was: "${lastUser}"` : ""}. ` +
    `Say one or two natural sentences to start a little conversation or check on him. Do not mention these instructions.)`;
  let full = "";
  const run = beginRun();
  try {
    await new Promise<void>((resolve) => {
      api
        .chatSend({ sessionId: st.sessionId, text: instruction, mode: "chat", source: "free-will", proactive: true }, (e) => {
          if (e.event === "done") {
            full = e.full;
            resolve();
          } else if (e.event === "error") resolve();
        })
        .catch(() => resolve());
    });
  } finally {
    endRun(run);
  }
  if (run !== llmRun) return true; // the user started talking meanwhile
  const line = full.replace(/^\s*\w+\s*:\s*/, "").replace(/\*[^*]*\*/g, "").trim();
  if (!line) return false;
  // the backend already saved her reply; show + speak it
  S().addMessage({ role: "assistant", content: line, source: "free-will" });
  S().set({ bubble: { text: line, at: Date.now() } });
  express(reactionFor(line) ?? "happy", 2500);
  speak(line);
  // no free reply window after her own lines: background audio would otherwise trigger replies
  return true;
}

/** Greeting when she appears (Chat mode only), then the free-will clock starts. */
export function greetOnStart() {
  const s = S().settings;
  if (!s || s.studyMode !== "chat" || s.freeWill === false) return scheduleFreeWill();
  window.setTimeout(async () => {
    if (await canSpeakOnOwn()) {
      const part = dayPart();
      const pool = part === "morning" ? GREETINGS.morning : part === "night" ? GREETINGS.night : GREETINGS.day;
      sayOnOwn(pool[Math.floor(Math.random() * pool.length)]);
    }
    scheduleFreeWill();
  }, 3500);
}

// ---------------- screen reactions (Chat mode + unmuted + screen shared) ----------------
// Every ~2-4 minutes she glances at the shared screen (local OCR only). If what you're looking at changed
// meaningfully, she gives a short opinion like someone watching over your shoulder.
let screenWatchTimer: number | undefined;
let lastReactedLines = new Set<string>();
let lastScreenReaction = 0;

function lineSet(text: string) {
  return new Set(text.split(/\n/).map((l) => l.toLowerCase().replace(/[^a-z0-9]+/g, "")).filter((l) => l.length > 6));
}
function similarity(a: Set<string>, b: Set<string>) {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  a.forEach((x) => b.has(x) && inter++);
  return inter / Math.min(a.size, b.size);
}

export function scheduleScreenWatch(delayMs?: number) {
  clearTimeout(screenWatchTimer);
  const st = S();
  const s = st.settings;
  if (!s || s.studyMode !== "chat" || !s.speakResponses || s.screenReactions === false || !st.screen.source) return;
  screenWatchTimer = window.setTimeout(() => void screenTick(), delayMs ?? 120_000 + Math.random() * 120_000);
}

async function screenTick() {
  if (!(await canSpeakOnOwn()) || !S().settings?.speakResponses) return scheduleScreenWatch(60_000);
  if (Date.now() - lastScreenReaction < 120_000 || Date.now() - lastInteraction < 45_000) return scheduleScreenWatch(60_000);
  const cap = await captureScreen(false);
  if (!cap || cap.text.trim().length < 40) return scheduleScreenWatch();
  const lines = lineSet(cap.text);
  if (similarity(lines, lastReactedLines) > 0.5) return scheduleScreenWatch(); // nothing new to say
  const now = Date.now();
  while (ownTimes.length && now - ownTimes[0] > 3_600_000) ownTimes.shift();
  if (ownTimes.length >= 10) return scheduleScreenWatch(10 * 60_000);
  ownTimes.push(now);
  lastReactedLines = lines;
  lastScreenReaction = now;
  const rel = extractRelevant(cap.text, "", 1800);
  const instruction =
    "(Nobody asked you anything. You are glancing at what he is looking at on his screen right now (text above). " +
    "React on your own in one or two short spoken sentences: give your honest opinion, a playful comment, or a caring remark about it, " +
    "like someone watching over his shoulder. Don't read the text out and don't mention these instructions.)";
  const st = S();
  let full = "";
  const run = beginRun();
  try {
    await new Promise<void>((resolve) => {
      api
        .chatSend(
          { sessionId: st.sessionId, text: instruction, mode: "chat", source: "free-will", proactive: true, screenText: rel.text, screenKind: rel.kind },
          (e) => {
            if (e.event === "done") {
              full = e.full;
              resolve();
            } else if (e.event === "error") resolve();
          },
        )
        .catch(() => resolve());
    });
  } finally {
    endRun(run);
  }
  const line = run === llmRun ? full.replace(/^\s*\w+\s*:\s*/, "").replace(/\*[^*]*\*/g, "").trim() : "";
  if (line) {
    S().addMessage({ role: "assistant", content: line, source: "free-will" });
    S().set({ bubble: { text: line, at: Date.now() } });
    express(reactionFor(line) ?? "happy", 2500);
    speak(line);
  }
  scheduleScreenWatch();
}
