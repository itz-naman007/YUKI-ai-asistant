// Sentence-queued speech output. Piper audio is requested as soon as a sentence is queued (pipelined)
// and played in order; the Windows system voice is the fallback. stop() interrupts instantly.
import { api } from "../lib/ipc";

type Engine = "piper" | "system" | "off";

export class Speaker {
  engine: Engine = "piper";
  rate = 1;
  hindiVoice = "hi_IN-priyamvada-medium";
  /** Semitones. Audio is played faster by 2^(n/12) (synthesised slower by the same factor), which raises
   * pitch and formants together: the brighter, younger "anime" timbre, at a natural tempo. */
  pitch = 0;
  private gain: GainNode | null = null;
  private vol = 0.9;
  set volume(v: number) {
    this.vol = Math.max(0, Math.min(1, v));
    if (this.gain) this.gain.gain.value = this.vol;
  }
  get volume() {
    return this.vol;
  }
  private ctx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private data = new Float32Array(256);
  private queue: Promise<AudioBuffer | string | null>[] = [];
  private current: AudioBufferSourceNode | null = null;
  private gen = 0;
  private running = false;
  private systemSpeaking = false;
  private piperFailed = false;
  onActive: (active: boolean) => void = () => {};
  onError: (msg: string) => void = () => {};

  private audio() {
    if (!this.ctx) {
      this.ctx = new AudioContext({ latencyHint: "interactive" });
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 512;
      // analyser sees the full-level signal (lip sync works at any volume); gain sets loudness
      this.gain = this.ctx.createGain();
      this.gain.gain.value = this.vol;
      this.analyser.connect(this.gain);
      this.gain.connect(this.ctx.destination);
    }
    return this.ctx;
  }

  get active() {
    return this.running;
  }

  enqueue(text: string) {
    if (this.engine === "off" || !text.trim()) return;
    const gen = this.gen;
    if (this.engine === "piper" && !this.piperFailed) {
      this.queue.push(
        api
          .ttsSpeak(text, /[\u0900-\u097F]/.test(text) ? this.hindiVoice : undefined)
          .then((buf) => (gen === this.gen ? this.audio().decodeAudioData(buf) : null))
          .catch((e) => {
            const msg = String(e);
            if (/not installed|not downloaded/.test(msg)) {
              this.piperFailed = true;
              this.onError("Piper voice isn't installed, using the Windows voice instead.");
            }
            return text; // fall back to the system voice for this sentence
          }),
      );
    } else {
      this.queue.push(Promise.resolve(text));
    }
    if (!this.running) void this.run(gen);
  }

  /** Re-enable Piper after engines are installed. */
  resetFallback() {
    this.piperFailed = false;
  }

  private async run(gen: number) {
    this.running = true;
    this.onActive(true);
    try {
      while (this.queue.length && gen === this.gen) {
        const item = await this.queue.shift()!;
        if (gen !== this.gen) break;
        if (item instanceof AudioBuffer) await this.playBuffer(item, gen);
        else if (typeof item === "string") await this.speakSystem(item);
      }
    } finally {
      if (gen === this.gen) {
        this.running = false;
        this.onActive(false);
        // Let the audio device idle; resumed on next sentence.
        setTimeout(() => {
          if (!this.running) void this.ctx?.suspend();
        }, 1500);
      }
    }
  }

  private async playBuffer(buf: AudioBuffer, gen: number) {
    const ctx = this.audio();
    if (ctx.state === "suspended") await ctx.resume();
    if (gen !== this.gen) return; // stopped while the audio device was waking up
    await new Promise<void>((resolve) => {
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.playbackRate.value = Math.pow(2, this.pitch / 12);
      src.connect(this.analyser!);
      src.onended = () => {
        if (this.current === src) this.current = null; // never clear a newer sentence
        resolve();
      };
      this.current = src;
      src.start();
    });
  }

  private speakSystem(text: string) {
    return new Promise<void>((resolve) => {
      if (!("speechSynthesis" in window)) return resolve();
      const u = new SpeechSynthesisUtterance(text);
      u.rate = this.rate;
      u.volume = this.vol;
      u.pitch = Math.min(2, 1 + this.pitch * 0.12);
      if (/[\u0900-\u097F]/.test(text)) u.lang = "hi-IN";
      const voices = speechSynthesis.getVoices();
      // Prefer a female Windows voice (Zira/Aria/Jenny/Heera/Kalpana…).
      const hindi = /[\u0900-\u097F]/.test(text);
      const v = hindi
        ? voices.find((v) => v.lang.startsWith("hi")) || voices.find((v) => /heera|kalpana/i.test(v.name))
        : voices.find((v) => /aria|jenny|zira|female|hazel|susan|heera/i.test(v.name) && v.lang.startsWith("en")) ||
          voices.find((v) => v.lang.startsWith("en"));
      if (v) u.voice = v;
      this.systemSpeaking = true;
      u.onend = u.onerror = () => {
        this.systemSpeaking = false;
        resolve();
      };
      speechSynthesis.speak(u);
    });
  }

  stop() {
    this.gen++;
    this.queue = [];
    try {
      this.current?.stop();
    } catch {
      /* already stopped */
    }
    this.current = null;
    if (this.systemSpeaking) speechSynthesis.cancel();
    this.systemSpeaking = false;
    if (this.running) {
      this.running = false;
      this.onActive(false);
    }
  }

  /** 0..1 loudness of what is being spoken right now (drives the avatar's mouth). */
  level(): number {
    if (this.systemSpeaking) {
      const t = performance.now() / 1000;
      return 0.35 + 0.3 * Math.sin(t * 17) * Math.sin(t * 5.3);
    }
    if (!this.current || !this.analyser) return 0;
    this.analyser.getFloatTimeDomainData(this.data);
    let s = 0;
    for (let i = 0; i < this.data.length; i++) s += this.data[i] * this.data[i];
    return Math.min(1, Math.sqrt(s / this.data.length) * 5);
  }
}

export const speaker = new Speaker();

export const VOICE_SAMPLES: Record<string, string> = {
  en: "Hi! I'm Yuki, your study buddy. Shall we start with something fun, like recursion?",
  hi: "नमस्ते! मैं यूकी हूँ। चलो आज साथ में पढ़ाई करते हैं।",
};
