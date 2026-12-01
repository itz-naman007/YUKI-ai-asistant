import { create } from "zustand";
import type { EnginesStatus, ScreenSource, Settings, StudyMode } from "../lib/ipc";
import type { Expression } from "../avatar/anime/characters";

export type Status = "idle" | "listening" | "transcribing" | "thinking" | "speaking";
export type Panel = "chat" | "study" | "settings" | "usage";

export interface UiMessage {
  id: string;
  role: "user" | "assistant" | "system";
  content: string;
  source?: string; // voice | text | local | cache | ollama | ...
  pending?: boolean;
  meta?: string;
  error?: boolean;
}

export interface ConfirmRequest {
  title: string;
  text: string;
  action: "type" | "paste";
  target: { hwnd: number; title: string };
  resolve: (ok: boolean, action: "type" | "paste") => void;
}

export interface ScreenState {
  source: ScreenSource | null;
  thumb: string;
  text: string;
  kind: string;
  at: number;
  busy: boolean;
}

interface Store {
  settings: Settings | null;
  status: Status;
  micOpen: boolean;
  micLevel: number;
  messages: UiMessage[];
  sessionId: number;
  screen: ScreenState;
  pickerOpen: boolean;
  lecture: { on: boolean; chars: number };
  panel: Panel;
  confirm: ConfirmRequest | null;
  toast: string | null;
  engines: EnginesStatus | null;
  interim: string;
  cardsOpen: boolean;
  pttKey: string;
  hover: boolean;
  pinned: boolean;
  inputOpen: boolean;
  expression: Expression | null;
  expressionUntil: number;
  bubble: { text: string; at: number } | null;
  set: (p: Partial<Store>) => void;
  setSettings: (p: Partial<Settings>) => void;
  addMessage: (m: Omit<UiMessage, "id">) => string;
  patchMessage: (id: string, p: Partial<UiMessage>) => void;
  showToast: (t: string) => void;
}

let toastTimer: number | undefined;
let idc = 0;

export const useStore = create<Store>((set, get) => ({
  settings: null,
  status: "idle",
  micOpen: false,
  micLevel: 0,
  messages: [],
  sessionId: 1,
  screen: { source: null, thumb: "", text: "", kind: "", at: 0, busy: false },
  pickerOpen: false,
  lecture: { on: false, chars: 0 },
  panel: "chat",
  confirm: null,
  toast: null,
  engines: null,
  interim: "",
  cardsOpen: false,
  pttKey: "",
  hover: false,
  pinned: false,
  inputOpen: false,
  expression: null,
  expressionUntil: 0,
  bubble: null,
  set: (p) => set(p),
  setSettings: (p) => {
    const s = get().settings;
    if (s) set({ settings: { ...s, ...p } });
  },
  addMessage: (m) => {
    const id = `m${++idc}`;
    set((st) => ({ messages: [...st.messages.slice(-199), { ...m, id }] }));
    return id;
  },
  patchMessage: (id, p) => set((st) => ({ messages: st.messages.map((m) => (m.id === id ? { ...m, ...p } : m)) })),
  showToast: (t) => {
    set({ toast: t });
    clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => set({ toast: null }), 3200);
  },
}));

export const MODE_LABEL: Record<StudyMode, string> = {
  learning: "Learning",
  coding: "Coding",
  revision: "Revision",
  problem: "Problem solving",
  lecture: "Lecture",
};
