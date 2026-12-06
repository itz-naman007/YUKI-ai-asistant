// Microphone capture + energy VAD. The mic stream exists only while listening; close() releases it fully.
const RATE = 16000;

export interface VoiceCallbacks {
  onSpeechStart?: () => void;
  onUtterance: (wav: Uint8Array, seconds: number, pushToTalk: boolean) => void;
  onLevel?: (level: number) => void;
  onOpenChange?: (open: boolean) => void;
  /** A tap-to-talk session ended without speech (timed out or cancelled). */
  onIdle?: () => void;
}

export class VoiceInput {
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private node: AudioWorkletNode | null = null;
  private frames: Float32Array[] = [];
  private preroll: Float32Array[] = [];
  private speaking = false;
  private above = 0;
  private below = 0;
  private voiced = 0; // frames clearly above the threshold in the current utterance
  private noise = 0.004;
  private mode: "off" | "ptt" | "tap" | "vad" = "off";
  private tapKeepOpen = false;
  private tapStarted = 0;
  sensitivity = 0.5;
  /** Raised while the assistant itself is talking, to avoid hearing itself. */
  echoGuard = false;

  constructor(private cb: VoiceCallbacks) {}

  get isOpen() {
    return !!this.stream;
  }

  private opening: Promise<void> | null = null;
  /** Safe to call twice at once (hands-free + push-to-talk); a failed start leaves nothing half-open. */
  private open() {
    if (this.node) return Promise.resolve();
    this.opening ??= this.start()
      .catch(async (e) => {
        await this.close();
        throw e;
      })
      .finally(() => (this.opening = null));
    return this.opening;
  }

  private async start() {
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    // microphone unplugged or revoked by Windows
    this.stream.getTracks().forEach((t) => (t.onended = () => void this.close().then(() => this.cb.onIdle?.())));
    this.ctx = new AudioContext({ sampleRate: RATE, latencyHint: "interactive" });
    await this.ctx.audioWorklet.addModule("/vad-worklet.js");
    const src = this.ctx.createMediaStreamSource(this.stream);
    this.node = new AudioWorkletNode(this.ctx, "frame-processor");
    this.node.port.onmessage = (e) => this.onFrame(e.data.frame as Float32Array, e.data.rms as number);
    src.connect(this.node);
    this.cb.onOpenChange?.(true);
  }

  /** Stops the stream and the audio graph so the OS mic indicator turns off. */
  async close() {
    this.mode = "off";
    this.node?.port.close();
    this.node?.disconnect();
    this.stream?.getTracks().forEach((t) => t.stop());
    await this.ctx?.close().catch(() => {});
    this.node = null;
    this.stream = null;
    this.ctx = null;
    this.frames = [];
    this.preroll = [];
    this.speaking = false;
    this.cb.onLevel?.(0);
    this.cb.onOpenChange?.(false);
  }

  async startPushToTalk() {
    await this.open();
    this.mode = "ptt";
    this.frames = [...this.preroll];
    this.voiced = 0;
    this.speaking = true;
    this.cb.onSpeechStart?.();
  }

  /** Ends a push-to-talk utterance. Keeps the mic open if hands-free is enabled. */
  async stopPushToTalk(keepOpen: boolean) {
    if (this.mode !== "ptt") return;
    this.finish();
    if (keepOpen) this.mode = "vad";
    else await this.close();
  }

  get inTap() {
    return this.mode === "tap";
  }

  /** Tap-to-talk: a short press keeps listening until the student stops speaking (0.8 s of silence). */
  continueAsTap(keepOpen: boolean) {
    if (this.mode !== "ptt") return;
    this.mode = "tap";
    this.tapKeepOpen = keepOpen;
    this.tapStarted = performance.now();
    this.below = 0;
  }

  /** Second tap: send what was said so far (or cancel if nothing was said). */
  async stopTap() {
    if (this.mode !== "tap") return;
    await this.endTap(this.voiced >= 2);
  }

  private async endTap(send: boolean) {
    if (send) this.finish();
    else {
      this.frames = [];
      this.voiced = 0;
      this.speaking = false;
      this.cb.onIdle?.();
    }
    if (this.tapKeepOpen) this.mode = "vad";
    else await this.close();
  }

  async startHandsFree() {
    await this.open();
    this.mode = "vad";
  }

  private threshold() {
    const s = Math.min(1, Math.max(0, this.sensitivity));
    let t = Math.max(this.noise * (2.2 + (1 - s) * 3), 0.006 + (1 - s) * 0.012);
    if (this.echoGuard) t *= 2.5;
    return t;
  }

  private onFrame(frame: Float32Array, rms: number) {
    this.cb.onLevel?.(Math.min(1, rms * 12));
    if (this.mode === "ptt") {
      this.frames.push(frame);
      if (rms > this.threshold()) this.voiced++;
      if (this.frames.length > 600) this.finish(); // 60 s cap
      return;
    }
    if (this.mode === "tap") {
      const th = this.threshold();
      this.frames.push(frame);
      if (rms > th) this.voiced++;
      this.below = rms < th * 0.7 ? this.below + 1 : 0;
      const waited = performance.now() - this.tapStarted;
      if ((this.voiced >= 3 && this.below >= 8) || this.frames.length > 300) void this.endTap(true);
      else if (this.voiced < 3 && waited > 7000) void this.endTap(false); // nothing said: give up quietly
      return;
    }
    if (this.mode !== "vad") return;
    const th = this.threshold();
    if (!this.speaking) {
      if (rms < th) this.noise = this.noise * 0.95 + rms * 0.05;
      this.preroll.push(frame);
      if (this.preroll.length > 3) this.preroll.shift();
      this.above = rms > th ? this.above + 1 : 0;
      if (this.above >= 2) {
        this.speaking = true;
        this.below = 0;
        this.frames = [...this.preroll];
        this.cb.onSpeechStart?.();
      }
    } else {
      this.frames.push(frame);
      if (rms > th) this.voiced++;
      this.below = rms < th * 0.7 ? this.below + 1 : 0;
      if (this.below >= 8 || this.frames.length > 300) this.finish();
    }
  }

  private finish() {
    const frames = this.frames;
    const ptt = this.mode === "ptt" || this.mode === "tap"; // deliberate input, never noise-filtered
    const voiced = this.voiced;
    this.frames = [];
    this.voiced = 0;
    this.speaking = false;
    this.above = 0;
    this.below = 0;
    const n = frames.reduce((a, f) => a + f.length, 0);
    // Nothing to transcribe: report idle, or the status would stay on "Listening…" forever.
    if (n < RATE * 0.35) return this.cb.onIdle?.(); // too short to be speech
    if (!ptt && voiced < 5) return this.cb.onIdle?.(); // hands-free: under ~0.5 s of real voice is usually a cough, click or TV
    const pcm = new Float32Array(n);
    let o = 0;
    for (const f of frames) {
      pcm.set(f, o);
      o += f.length;
    }
    this.cb.onUtterance(encodeWav(pcm, RATE), n / RATE, ptt);
  }
}

export function encodeWav(samples: Float32Array, rate: number): Uint8Array {
  const buf = new ArrayBuffer(44 + samples.length * 2);
  const v = new DataView(buf);
  const w = (o: number, s: string) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  w(0, "RIFF");
  v.setUint32(4, 36 + samples.length * 2, true);
  w(8, "WAVE");
  w(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  w(36, "data");
  v.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Uint8Array(buf);
}
