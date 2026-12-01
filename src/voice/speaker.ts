// Sentence-queued speech output. Piper audio is requested as soon as a sentence is queued (pipelined)
// and played in order; the Windows system voice is the fallback. stop() interrupts instantly.
import { api } from "../lib/ipc";

type Engine = "piper" | "system" | "off";

export class Speaker {
  engine: Engine = "piper";
  rate = 1;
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
      this.analyser.connect(this.ctx.destination);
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
          .ttsSpeak(text)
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
        if (item instanceof AudioBuffer) await this.playBuffer(item);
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

  private async playBuffer(buf: AudioBuffer) {
    const ctx = this.audio();
    if (ctx.state === "suspended") await ctx.resume();
    await new Promise<void>((resolve) => {
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.playbackRate.value = 1;
      src.connect(this.analyser!);
      src.onended = () => resolve();
      this.current = src;
      src.start();
    });
    this.current = null;
  }

  private speakSystem(text: string) {
    return new Promise<void>((resolve) => {
      if (!("speechSynthesis" in window)) return resolve();
      const u = new SpeechSynthesisUtterance(text);
      u.rate = this.rate;
      const voices = speechSynthesis.getVoices();
      const v =
        voices.find((v) => /natural|online/i.test(v.name) && v.lang.startsWith("en")) ||
        voices.find((v) => /zira|aria|jenny|female/i.test(v.name)) ||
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
