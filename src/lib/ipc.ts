// Typed wrappers around the Rust commands.
import { invoke, Channel } from "@tauri-apps/api/core";

export type StudyMode = "study" | "chat";

export interface Settings {
  llmProvider: "ollama" | "openai" | "anthropic" | "off";
  ollamaUrl: string;
  openaiUrl: string;
  modelSmall: string;
  modelLarge: string;
  modelVision: string;
  autoEscalate: boolean;
  temperature: number;
  maxTokens: number;
  contextBudget: number;
  historyTurns: number;
  allowImages: boolean;
  cacheEnabled: boolean;
  sttModel: "tiny.en" | "base.en" | "base" | "small.en" | "small";
  sttThreads: number;
  ttsEngine: "piper" | "system" | "off";
  piperVoice: string;
  speechRate: number;
  handsFree: boolean;
  vadSensitivity: number;
  speakResponses: boolean;
  avatarMode: "anime" | "3d" | "2d" | "off";
  quality: "low" | "high";
  customAvatar: string;
  layout: "compact" | "expanded";
  studyMode: StudyMode;
  level: "beginner" | "intermediate" | "advanced";
  saveHistory: boolean;
  typingMode: "auto" | "type" | "paste";
  settingsVersion: number;
  uiMode: "companion" | "study";
  character: string;
  avatarScale: number;
  alwaysOnTop: boolean;
  clickThrough: boolean;
  controls: "hover" | "always";
  idleFps: number;
  volume: number;
  language: "en" | "hi" | "auto";
  piperVoiceHi: string;
  persona: string;
  hideToTray: boolean;
  wakeWord: boolean;
  voicePitch: number;
  micEnabled: boolean;
  chatPersona: string;
  freeWill: boolean;
  freeWillLevel: "rare" | "normal" | "chatty";
  chatModel: string;
  companionName: string;
  webProvider: "off" | "tavily" | "brave";
  screenReactions: boolean;
}

export interface Message {
  id: number;
  sessionId: number;
  role: "user" | "assistant" | "system";
  content: string;
  mode: string;
  source: string;
  createdAt: number;
}

export interface EnginesStatus {
  whisperBin: boolean;
  whisperModel: boolean;
  piperBin: boolean;
  piperVoice: boolean;
  windowsOcr: boolean;
  tesseract: boolean;
  kokoro: boolean;
  dataDir: string;
}

export type DownloadEvent =
  | { event: "progress"; file: string; received: number; total: number }
  | { event: "extracting"; file: string }
  | { event: "done" }
  | { event: "error"; message: string };

export type ChatEvent =
  | { event: "token"; text: string }
  | {
      event: "done";
      full: string;
      model: string;
      cached: boolean;
      promptTokens: number;
      completionTokens: number;
      ms: number;
      notesUsed: number;
      webResults: number;
    }
  | { event: "error"; message: string };

export interface ScreenSource {
  kind: "monitor" | "window";
  id: number;
  title: string;
  app: string;
  width: number;
  height: number;
  primary: boolean;
}

export interface CaptureResult {
  text: string;
  width: number;
  height: number;
  thumb: string;
  msCapture: number;
  msOcr: number;
}

export interface Card {
  id: number;
  front: string;
  back: string;
  deck: string;
  box: number;
  due: number;
}
export interface Material {
  id: number;
  name: string;
  chunks: number;
}
export interface Hit {
  material: string;
  content: string;
  score: number;
}
export interface UsageRow {
  day: string;
  provider: string;
  model: string;
  requests: number;
  promptTokens: number;
  completionTokens: number;
}

export interface ChatArgs {
  sessionId: number;
  text: string;
  displayText?: string;
  mode: StudyMode;
  screenText?: string;
  screenKind?: string;
  useImage?: boolean;
  useLarge?: boolean;
  source: string;
  proactive?: boolean;
  web?: boolean;
}

export const api = {
  getSettings: () => invoke<Settings>("get_settings"),
  saveSettings: (settings: Settings) => invoke<void>("save_settings", { settings }),
  setApiKey: (provider: string, key: string) => invoke<void>("set_api_key", { provider, key }),
  hasApiKey: (provider: string) => invoke<boolean>("has_api_key", { provider }),
  enginesStatus: () => invoke<EnginesStatus>("engines_status"),
  enginesInstall: (component: string, onEvent: (e: DownloadEvent) => void) => {
    const ch = new Channel<DownloadEvent>();
    ch.onmessage = onEvent;
    return invoke<void>("engines_install", { component, onEvent: ch });
  },
  sttTranscribe: (wav: Uint8Array) => invoke<{ text: string; ms: number }>("stt_transcribe", wav),
  ttsSpeak: (text: string, voice?: string) => invoke<ArrayBuffer>("tts_speak", { text, voice: voice ?? null }),
  voicesInstalled: () => invoke<string[]>("voices_installed"),
  setHitRegions: (regions: [number, number, number, number][]) => invoke<void>("set_hit_regions", { regions }),
  setClickThrough: (enabled: boolean) => invoke<void>("set_click_through", { enabled }),
  resetPosition: () => invoke<void>("reset_position"),
  quitApp: () => invoke<void>("quit_app"),
  yukiPersona: () => invoke<string>("yuki_persona"),
  ttsWarmup: () => invoke<void>("tts_warmup"),
  chatSend: (args: ChatArgs, onEvent: (e: ChatEvent) => void) => {
    const ch = new Channel<ChatEvent>();
    ch.onmessage = onEvent;
    return invoke<void>("chat_send", { args, onEvent: ch });
  },
  chatCancel: () => invoke<void>("chat_cancel"),
  llmModels: (provider: string, baseUrl: string) => invoke<string[]>("llm_models", { provider, baseUrl }),
  historyGet: (sessionId: number) => invoke<Message[]>("history_get", { sessionId }),
  historyLatestSession: () => invoke<number>("history_latest_session"),
  historyAdd: (sessionId: number, role: string, content: string, mode: string, source: string) =>
    invoke<number>("history_add", { sessionId, role, content, mode, source }),
  historyClear: (sessionId: number) => invoke<void>("history_clear", { sessionId }),
  historyDeleteAll: () => invoke<void>("history_delete_all"),
  cacheClear: () => invoke<void>("cache_clear"),
  usageGet: () => invoke<UsageRow[]>("usage_get"),
  screenSources: () => invoke<ScreenSource[]>("screen_sources"),
  screenCapture: (source: { kind: string; id: number }, thumb: boolean) =>
    invoke<CaptureResult>("screen_capture", { source, thumb }),
  screenRelease: () => invoke<void>("screen_release"),
  typingTarget: () => invoke<{ hwnd: number; title: string } | null>("typing_target"),
  automationRun: (action: "type" | "paste", text: string, target: number) => invoke<number>("automation_run", { action, text, target }),
  automationScroll: (amount: number, target: number) => invoke<void>("automation_scroll", { amount, target }),
  clipboardCopy: (text: string) => invoke<void>("clipboard_copy", { text }),
  emergencyStop: () => invoke<void>("emergency_stop"),
  cardsAdd: (deck: string, cards: [string, string][]) => invoke<number>("cards_add", { deck, cards }),
  cardsDue: (limit: number) => invoke<Card[]>("cards_due", { limit }),
  cardsAll: () => invoke<Card[]>("cards_all"),
  cardReview: (id: number, correct: boolean) => invoke<void>("card_review", { id, correct }),
  cardDelete: (id: number) => invoke<void>("card_delete", { id }),
  materialsImport: (paths: string[]) => invoke<string[]>("materials_import", { paths }),
  materialsList: () => invoke<Material[]>("materials_list"),
  materialsRemove: (id: number) => invoke<void>("materials_remove", { id }),
  materialsSearch: (query: string) => invoke<Hit[]>("materials_search", { query }),
  hotkeys: () => invoke<[string, string]>("hotkeys"),
  readAvatarFile: (path: string) => invoke<ArrayBuffer>("read_avatar_file", { path }),
};

export const inTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
