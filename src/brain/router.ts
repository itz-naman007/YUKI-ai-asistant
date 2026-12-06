// Layer 1 + Layer 2: local intent recognition. Pure function, < 1 ms, no I/O.
import { tryCalculate, formatNumber } from "./calc";
import type { StudyMode } from "../lib/ipc";

export type Command =
  | { type: "stop" }
  | { type: "mute"; on: boolean }
  | { type: "avatar"; on: boolean }
  | { type: "minimize" }
  | { type: "settings" }
  | { type: "layout"; layout: "compact" | "expanded" }
  | { type: "clear" }
  | { type: "share"; on: boolean }
  | { type: "readScreen" }
  | { type: "copy"; what: "answer" | "code" }
  | { type: "typeLast"; what: "answer" | "code" | "notes" }
  | { type: "scroll"; amount: number }
  | { type: "mode"; mode: StudyMode }
  | { type: "cards" }
  | { type: "lecture"; on: boolean }
  | { type: "searchNotes"; query: string }
  | { type: "handsFree"; on: boolean }
  | { type: "quality"; low: boolean }
  | { type: "micOff" };

export type PostAction = "type" | "flashcards" | null;

export type Route =
  | { kind: "command"; command: Command; ack: string }
  | { kind: "local"; reply: string }
  | {
      kind: "llm";
      needsScreen: boolean;
      needsImage: boolean;
      useLecture: boolean;
      mode?: StudyMode;
      postAction: PostAction;
      prompt?: string; // rewritten prompt for the model (defaults to the user's words)
      web: boolean; // needs live info from the internet
    };

export interface RouteContext {
  screenShared: boolean;
  hasLastAnswer: boolean;
  lastAnswerHasCode: boolean;
  name?: string; // her name
  mode: StudyMode;
  now?: Date;
}

const MODES: Record<string, StudyMode> = {
  study: "study",
  studying: "study",
  tutor: "study",
  learning: "study",
  chat: "chat",
  "chit chat": "chat",
  "chit-chat": "chat",
  chitchat: "chat",
  casual: "chat",
  friend: "chat",
  free: "chat",
};

export const HELP_TEXT = `Here's what I can do:
• **Talk**: hold the mic button (or the push-to-talk hotkey shown under it) and ask anything. Turn on hands-free in Settings.
• **See your screen**: say "share my screen", then ask "why is this code giving an error?" or "summarize this page".
• **Type for you**: "type the answer", "type the code", "copy the answer" — I always ask before typing. Ctrl+Alt+X stops everything.
• **Modes**: "study mode" (tutor) or "chat mode" (just talk). Study tools work in both: "make flashcards about photosynthesis", "review my flashcards", "search my notes for recursion".
• **Quick stuff** (no AI needed): maths like "what is 17% of 240", time and date, mute, stop, hide avatar, clear chat.`;

function norm(t: string, name = "") {
  // "Yuki, mute" / "hey <her name> ..." -> "mute"
  const own = name.trim().toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const called = `(?:yuki${own ? `|${own}` : ""})`;
  return t
    .toLowerCase()
    .replace(new RegExp(`^(hey |hi |ok |okay )?${called}([,!.?]+\\s*|\\s+(?=\\S))`), (_m, hi?: string) => (hi === "hi " ? "hi " : ""))
    .replace(/[.!?]+$/g, "")
    .replace(new RegExp(`^(hi|hello|hey|good \\w+|thanks|thank you),? ${called}$`), "$1")
    .replace(/\s+/g, " ")
    .trim();
}

const SCREEN_REF =
  /\b(screen|on my (display|monitor)|this (code|error|page|diagram|picture|image|chart|graph|question|problem|slide|lecture|document|pdf|website|site|function|file|equation|exercise|output|program|text|paragraph|window)|what('?s| is) happening|what am i (looking at|reading|seeing)|what should i do next|this one|here on)\b/;
/** Questions whose answer depends on the present day: send them through live web search when configured. */
const WEB_REF =
  /\b(latest|newest|today'?s?|tonight|yesterday|current(ly)?|right now|these days|recent(ly)?|news|headlines|this (week|month|year)|20(2[5-9]|3\d)|price of|stock|share price|weather|forecast|score|who won|match|election|president|prime minister|chief minister|ceo of|released|release date|trending|live|update[sd]?|announced)\b/;
const VISUAL_REF = /\b(diagram|picture|image|chart|graph|figure|drawing|photo|illustration|layout|look like|looks like|colou?r)\b/;

export function route(raw: string, ctx: RouteContext): Route {
  const t = norm(raw, ctx.name);
  const cmd = (command: Command, ack: string): Route => ({ kind: "command", command, ack });

  if (!t) return { kind: "local", reply: "I didn't catch that." };

  // ---------- Layer 1: commands ----------
  if (/^(stop|cancel|stop (it|talking|speaking|that)|be quiet|quiet|shut up|enough|never ?mind|pause)$/.test(t))
    return cmd({ type: "stop" }, "");
  if (/^(mute|mute (yourself|voice|audio|speech)|stop speaking out loud|no voice)$/.test(t)) return cmd({ type: "mute", on: true }, "Muted. I'll reply in text only.");
  if (/^(unmute|unmute (yourself|voice|audio)|speak again|turn (on )?(your )?voice( on)?)$/.test(t)) return cmd({ type: "mute", on: false }, "Voice is back on.");
  if (/^(hide|turn off|disable) (the |your )?(avatar|face)$/.test(t)) return cmd({ type: "avatar", on: false }, "Avatar hidden.");
  if (/^(show|turn on|enable) (the |your )?(avatar|face)$/.test(t)) return cmd({ type: "avatar", on: true }, "Here I am!");
  if (/^(minimi[sz]e|minimi[sz]e (yourself|window|the window)|go away|hide)$/.test(t)) return cmd({ type: "minimize" }, "");
  if (/^(open |show )?(the )?settings$/.test(t)) return cmd({ type: "settings" }, "Opening settings.");
  if (/^(expand|go big|full ?screen|open (the )?workspace|bigger|maximi[sz]e)$/.test(t)) return cmd({ type: "layout", layout: "expanded" }, "");
  if (/^(compact|go small|smaller|collapse|compact mode)$/.test(t)) return cmd({ type: "layout", layout: "compact" }, "");
  if (/^(clear|reset|wipe|delete) (the |our |this )?(chat|conversation|history|session)$|^(new|start a new|start new) (chat|conversation|session)$/.test(t))
    return cmd({ type: "clear" }, "Fresh start. What are we studying?");
  if (/^(stop|end|quit) (sharing|screen ?shar(e|ing)|sharing (my )?screen)|^(unshare|stop looking at my screen)/.test(t))
    return cmd({ type: "share", on: false }, "Screen sharing stopped.");
  if (/^(share|start sharing|look at|watch|see) (my )?(screen|display|window|desktop)$|^(start )?screen ?shar(e|ing)$/.test(t))
    return cmd({ type: "share", on: true }, "Choose what to share.");
  if (/^(read|what does) (my |the )?screen( say)?|^read (out )?(the )?(text|page) on (my |the )?screen|^ocr( my screen)?$/.test(t))
    return cmd({ type: "readScreen" }, "");
  if (/^copy (the |that |your |this )?(code|snippet)/.test(t)) return cmd({ type: "copy", what: "code" }, "Code copied to your clipboard.");
  if (/^copy (the |that |your |this |last )?(answer|response|reply|explanation|notes|it|that|text)?$/.test(t))
    return cmd({ type: "copy", what: "answer" }, "Copied to your clipboard.");
  if (/^scroll (down|up)( (a bit|a little|a lot|more|\d+))?$/.test(t)) {
    const up = t.includes(" up");
    const big = /a lot|more/.test(t);
    const n = parseInt(t.replace(/\D+/g, "") || "0", 10);
    const amount = (n || (big ? 10 : 4)) * (up ? -1 : 1);
    return cmd({ type: "scroll", amount }, "");
  }
  const modeM = /^(switch|change|go|set)( (to|into))? (\w[\w -]*?) mode$|^(\w[\w -]*?) mode( on| please)?$/.exec(t);
  if (modeM) {
    const name = (modeM[4] || modeM[5] || "").trim();
    if (MODES[name]) return cmd({ type: "mode", mode: MODES[name] }, MODES[name] === "chat" ? "Chat mode! Let's just talk~" : "Study mode. What are we learning?");
  }
  if (/^(review|practi[sc]e|study|quiz me on|test me on) (my )?flash ?cards$|^flash ?cards? review$/.test(t)) return cmd({ type: "cards" }, "");
  if (/^(start|begin) (taking )?(lecture )?(notes|capture|lecture capture|lecture notes)$|^lecture capture on$/.test(t))
    return cmd({ type: "lecture", on: true }, "");
  if (/^(stop|end|pause) (taking )?(lecture )?(notes|capture|lecture capture|lecture notes)$|^lecture capture off$/.test(t))
    return cmd({ type: "lecture", on: false }, "");
  const search = /^(search|find|look up|look for)( for)? (.+?) in (my )?(notes|materials|files|documents)$|^(search|check) (my )?(notes|materials|files|documents) (for|about) (.+)$/.exec(t);
  if (search) return cmd({ type: "searchNotes", query: (search[3] || search[10] || "").trim() }, "");
  if (/^(turn on|enable|start) hands[- ]?free( mode)?$|^(always listen|keep listening)$/.test(t)) return cmd({ type: "handsFree", on: true }, "Hands-free on. I'm listening.");
  if (/^(turn off|disable|stop) hands[- ]?free( mode)?$|^(stop listening)$/.test(t)) return cmd({ type: "handsFree", on: false }, "Hands-free off.");
  if (/^(turn off|switch off|disable|mute) (the |your |my )?(mic|microphone)$|^(mic|microphone) off$/.test(t))
    return cmd({ type: "micOff" }, "Microphone off. Turn it back on with the mic-power button.");
  if (/^(low|performance|battery|power saving) (mode|quality)( on)?$|^(enable|turn on) low (performance|quality) mode$/.test(t))
    return cmd({ type: "quality", low: true }, "Low-performance mode on.");

  // "type the answer / code / notes" — reuse the last answer (no LLM)
  const typeLast = /^(type|paste|write|put|enter)( out)? (it|that|this|(the|this|that|your) (last )?(answer|explanation|response|code|notes|summary))( (in|into|to) (my |the )?(\w+ ?)?(editor|document|doc|file|app|window|notes|notepad|word))?$/.exec(t);
  if (typeLast && ctx.hasLastAnswer) {
    const what = /code/.test(t) ? "code" : /notes|summary/.test(t) ? "notes" : ctx.lastAnswerHasCode && /code/.test(t) ? "code" : "answer";
    return cmd({ type: "typeLast", what }, "");
  }

  // ---------- Layer 2: local answers ----------
  if (/^(hi|hello|hey|hiya|yo|good (morning|afternoon|evening)|hey there|hello there)$/.test(t))
    return {
      kind: "local",
      reply:
        ctx.mode === "chat"
          ? pick(["Hiii! How's your day going?", "Hey you~ What's up?", "Hello! I was getting bored, talk to me!"])
          : pick(["Hi! What are we studying today?", "Hello! Ready when you are.", "Hey! Ask me anything, or share your screen and I'll take a look."]),
    };
  if (/^(thanks|thank you|thank you so much|thx|cheers|great|awesome|perfect|got it|ok(ay)?|cool)$/.test(t))
    return { kind: "local", reply: pick(["You're welcome!", "Anytime. What's next?", "Glad that helped!"]) };
  if (/^(help|what can you do|how do (i|you) use (you|this)|commands|what are your commands)$/.test(t)) return { kind: "local", reply: HELP_TEXT };
  const now = ctx.now ?? new Date();
  if (/^what('?s| is) the time|^what time is it|^time$/.test(t))
    return { kind: "local", reply: `It's ${now.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}.` };
  if (/^what('?s| is) (the |today'?s )?date|^what day is (it|today)|^today'?s date$/.test(t))
    return { kind: "local", reply: `Today is ${now.toLocaleDateString([], { weekday: "long", year: "numeric", month: "long", day: "numeric" })}.` };
  if (/^(who are you|what('?s| is) your name|what are you|tell me your name)$/.test(t)) {
    const n = ctx.name || "Yuki";
    return {
      kind: "local",
      reply:
        ctx.mode === "chat"
          ? pick([`It's me, ${n}. Did you forget already?`, `I'm ${n}... yours, remember?`])
          : `I'm ${n}, your study companion. I run mostly on your own computer, and I only look at your screen when you share it.`,
    };
  }
  const calc = tryCalculate(t);
  if (calc) return { kind: "local", reply: `${calc.expr.replace(/\s+/g, " ")} = **${formatNumber(calc.value)}**` };

  // ---------- Layer 3: LLM ----------
  // explicit web search: "search the web for X", "look up X online", "google X"
  const webAsk = /^(search|look up|check|find)( the)? (web|internet|online|google)( for| about)? (.+)$|^(google|look up) (.+?)( online)?$|^(search|look up) (.+) (online|on the web|on the internet)$/.exec(t);
  if (webAsk) {
    const q = (webAsk[5] || webAsk[7] || webAsk[10] || "").trim();
    if (q) return { kind: "llm", needsScreen: false, needsImage: false, useLecture: false, postAction: null, prompt: q, web: true };
  }
  const web = WEB_REF.test(t);
  const screenRef = SCREEN_REF.test(t);
  const needsScreen = screenRef || (ctx.screenShared && /\b(this|here|it)\b/.test(t));
  const needsImage = needsScreen && VISUAL_REF.test(t);
  let mode: StudyMode | undefined;
  let postAction: PostAction = null;
  let prompt: string | undefined;

  if (/\bflash ?cards?\b/.test(t) && /\b(make|create|generate|give|write|build)\b/.test(t)) {
    mode = "study";
    postAction = "flashcards";
    prompt = `${raw.trim()}\n\nOutput 6-10 flashcards, one per line, exactly in the form "Q: question | A: answer". No other text.`;
  } else if (/\b(and|then) (type|write|put) (it|them|the notes|the answer|that)\b|\btype (the|these|my) notes\b/.test(t)) {
    postAction = "type";
  } else if (/^(write|type|code|generate|create)\b.*\b(code|function|program|script|class|snippet|method)\b/.test(t)) {
    mode = "study";
    postAction = /\b(type|in(to)? my (editor|ide|file))\b/.test(t) ? "type" : null;
  }
  const useLecture = /\b(summari[sz]e|notes? (on|for|from)|key points of|recap)\b.*\b(lecture|class|talk|video)\b/.test(t);
  // Clearly study-type requests get the tutor prompt even in Chat mode (just for that answer).
  if (useLecture) mode = "study";
  if (!mode && /\b(error|bug|exception|traceback|debug|doesn'?t (work|compile|run)|not working|compile)\b/.test(t)) mode = "study";
  if (!mode && /\b(quiz me|test me|practice questions|revision notes|summari[sz]e my notes)\b/.test(t)) mode = "study";
  if (!mode && /\b(hint|help me solve|how do i solve|solve this|work out|explain)\b/.test(t)) mode = "study";

  return { kind: "llm", needsScreen, needsImage, useLecture, mode, postAction, prompt, web: web && !needsScreen };
}

function pick<T>(a: T[]): T {
  return a[Math.floor(Math.random() * a.length)];
}

/** Parses "Q: ... | A: ..." lines (and the two-line Q:/A: variant) into cards. */
export function parseFlashcards(text: string): [string, string][] {
  const cards: [string, string][] = [];
  const lines = text.split(/\r?\n/).map((l) => l.replace(/^\s*(\d+[.)]|[-*])\s*/, "").trim());
  for (let i = 0; i < lines.length; i++) {
    const one = /^\**Q\**\s*[:.]\s*(.+?)\s*\|\s*\**A\**\s*[:.]\s*(.+)$/i.exec(lines[i]);
    if (one) {
      cards.push([one[1].trim(), one[2].trim()]);
      continue;
    }
    const q = /^\**Q(uestion)?\**\s*[:.]\s*(.+)$/i.exec(lines[i]);
    const a = i + 1 < lines.length ? /^\**A(nswer)?\**\s*[:.]\s*(.+)$/i.exec(lines[i + 1]) : null;
    if (q && a) {
      cards.push([q[2].trim(), a[2].trim()]);
      i++;
    }
  }
  return cards;
}
