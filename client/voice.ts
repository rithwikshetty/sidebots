import { KEY_TIMEOUT_MS } from "../server/src/contract.ts";

export const VOICE_CHANNEL_ID = 4;
const HANDSHAKE_MS = 15_000;
const ICE_GATHERING_MS = 2_000;
const CLOSE_MS = 5_000;
const SPEAKING_MS = 1_200;
const MAX_TURNS = 6;
const NOTICE_KEY = "voice-notice";

export type VoiceStatus = "idle" | "connecting" | "listening" | "speaking" | "ending";

export type VoiceTurn = { speaker: "person" | "agent"; text: string };

export type VoiceSnapshot = {
  status: VoiceStatus;
  agentId: string | null;
  muted: boolean;
  startedAt: number | null;
  turns: VoiceTurn[];
  error: string | null;
  errorNonce: number;
  redial: string | null;
};

export const IDLE_VOICE: VoiceSnapshot = { status: "idle", agentId: null, muted: false, startedAt: null, turns: [], error: null, errorNonce: 0, redial: null };

export type VoiceLeg = {
  offer: string;
  accept(sdp: string): Promise<void>;
  send(data: string): boolean;
};

export type VoiceMedia = {
  openMicrophone(signal: AbortSignal): Promise<boolean>;
  connect(options: { channelId: number; signal: AbortSignal; onMessage: (data: string) => void; onLost: () => void }): Promise<VoiceLeg>;
  setMuted(muted: boolean): void;
  close(): void;
};

export type VoiceOptions = {
  request: <T>(path: string, init?: { method?: string; body?: unknown }) => Promise<T>;
  media: VoiceMedia;
  storage: { getItem(key: string): string | null; setItem(key: string, value: string): void };
  micBusy?: () => string | null;
};

export const VOICE_NOTICE = {
  title: "Before your first call",
  message: "While a call is on, your microphone streams live to OpenAI, along with up to six recent messages from this chat. OpenAI bills each call to your API account by how long it lasts, separately from any ChatGPT or Claude plan. Work you ask for runs in this chat and carries on after you hang up.",
  action: "Start call",
};

export function voiceLabel(snapshot: Pick<VoiceSnapshot, "status" | "muted">): string {
  switch (snapshot.status) {
    case "connecting":
      return "Connecting";
    case "ending":
      return "Ending";
    case "speaking":
      return "Speaking";
    case "listening":
      return snapshot.muted ? "Muted" : "Listening";
    default:
      return "";
  }
}

export function callTime(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const two = (n: number) => String(n).padStart(2, "0");
  const minutes = Math.floor(seconds / 60);
  return minutes >= 60 ? `${Math.floor(minutes / 60)}:${two(minutes % 60)}:${two(seconds % 60)}` : `${minutes}:${two(seconds % 60)}`;
}

type GatheringPeer = {
  readonly iceGatheringState: string;
  addEventListener(type: "icegatheringstatechange", listener: () => void): void;
  removeEventListener(type: "icegatheringstatechange", listener: () => void): void;
};

export function waitForIceGathering(peer: GatheringPeer, signal: AbortSignal): Promise<void> {
  if (peer.iceGatheringState === "complete" || signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      peer.removeEventListener("icegatheringstatechange", check);
      signal.removeEventListener("abort", finish);
      resolve();
    };
    const check = () => {
      if (peer.iceGatheringState === "complete") finish();
    };
    const timer = setTimeout(finish, ICE_GATHERING_MS);
    peer.addEventListener("icegatheringstatechange", check);
    signal.addEventListener("abort", finish);
  });
}

type ServerEvent =
  | { type: "session.started" | "session.closed" }
  | { type: "transcript"; speaker: VoiceTurn["speaker"]; delta: string }
  | { type: "error"; message: string }
  | null;

export function readVoiceEvent(data: string): ServerEvent {
  let raw: unknown;
  try {
    raw = JSON.parse(data);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object") return null;
  const event = raw as { type?: unknown; delta?: unknown; error?: { message?: unknown } };
  switch (event.type) {
    case "session.started":
    case "session.closed":
      return { type: event.type };
    case "session.input_transcript.delta":
    case "session.output_transcript.delta":
      if (typeof event.delta !== "string") return null;
      return { type: "transcript", speaker: event.type === "session.input_transcript.delta" ? "person" : "agent", delta: event.delta };
    case "error": {
      const message = typeof event.error?.message === "string" && event.error.message.trim();
      return { type: "error", message: message || "The voice call reported a problem." };
    }
    default:
      return null;
  }
}

export function addToTurns(turns: readonly VoiceTurn[], speaker: VoiceTurn["speaker"], delta: string): VoiceTurn[] {
  const last = turns.at(-1);
  if (last?.speaker === speaker) return [...turns.slice(0, -1), { speaker, text: last.text + delta }];
  if (!delta.trim()) return [...turns];
  return [...turns, { speaker, text: delta.trimStart() }].slice(-MAX_TURNS);
}

export class VoiceCall {
  private state: VoiceSnapshot = IDLE_VOICE;
  private readonly listeners = new Set<() => void>();
  private run = 0;
  private controller: AbortController | null = null;
  private leg: VoiceLeg | null = null;
  private callId: string | null = null;
  private live = false;
  private handshakeTimer: ReturnType<typeof setTimeout> | null = null;
  private closeTimer: ReturnType<typeof setTimeout> | null = null;
  private speakingTimer: ReturnType<typeof setTimeout> | null = null;

  private readonly options: VoiceOptions;

  constructor(options: VoiceOptions) {
    this.options = options;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): VoiceSnapshot => this.state;

  needsNotice(): boolean {
    return this.options.storage.getItem(NOTICE_KEY) === null;
  }

  acceptNotice(): void {
    this.options.storage.setItem(NOTICE_KEY, "accepted");
  }

  async start(agentId: string): Promise<void> {
    if (this.state.status !== "idle") return;
    const busy = this.options.micBusy?.();
    if (busy) {
      this.set({ error: busy, errorNonce: this.state.errorNonce + 1 });
      return;
    }
    const run = ++this.run;
    const controller = new AbortController();
    this.controller = controller;
    this.set({ status: "connecting", agentId, muted: false, startedAt: null, turns: [], error: null, redial: null });
    const stale = () => run !== this.run;
    const { media, request } = this.options;
    const deadline = (ms = HANDSHAKE_MS) => {
      this.clearHandshake();
      this.handshakeTimer = setTimeout(() => this.finish(run, "The call took too long to connect. Try again."), ms);
    };
    deadline();
    try {
      if (!(await media.openMicrophone(controller.signal)) || stale()) return;
      media.setMuted(this.state.muted);
      const leg = await media.connect({
        channelId: VOICE_CHANNEL_ID,
        signal: controller.signal,
        onMessage: (data) => this.receive(run, data),
        onLost: () => this.lost(run),
      });
      if (stale()) return;
      this.leg = leg;
      deadline(HANDSHAKE_MS + KEY_TIMEOUT_MS);
      const answer = await request<{ id: string; sdp: string }>(`/agents/${encodeURIComponent(agentId)}/voice`, { method: "POST", body: { sdp: leg.offer, dcid: VOICE_CHANNEL_ID } });
      if (stale()) return this.hangUp(agentId, answer.id);
      deadline();
      this.callId = answer.id;
      await leg.accept(answer.sdp);
    } catch (failure) {
      if (!stale()) this.finish(run, failure instanceof Error && failure.message ? failure.message : "Couldn't start the call.");
    }
  }

  redial(): Promise<void> {
    const { status, redial } = this.state;
    return status === "idle" && redial ? this.start(redial) : Promise.resolve();
  }

  end(): void {
    const { status } = this.state;
    if (status === "idle" || status === "ending") return;
    if (!this.live || !this.leg?.send(JSON.stringify({ type: "session.close" }))) {
      this.finish(this.run, null);
      return;
    }
    const run = this.run;
    this.options.media.setMuted(true);
    this.clearSpeaking();
    this.closeTimer = setTimeout(() => this.finish(run, null), CLOSE_MS);
    this.set({ status: "ending" });
  }

  endWith(agentId: string): void {
    if (this.state.agentId === agentId) this.end();
    else if (this.state.redial === agentId) this.set({ redial: null });
  }

  setMuted(muted: boolean): void {
    const { status } = this.state;
    if (status === "idle" || status === "ending") return;
    this.options.media.setMuted(muted);
    this.set({ muted });
  }

  private receive(run: number, data: string): void {
    if (run !== this.run) return;
    const event = readVoiceEvent(data);
    if (!event) return;
    switch (event.type) {
      case "session.started":
        this.live = true;
        this.clearHandshake();
        this.set({ status: "listening", startedAt: Date.now() });
        break;
      case "transcript":
        if (this.state.status === "ending") break;
        if (event.speaker === "agent") {
          if (this.speakingTimer !== null) clearTimeout(this.speakingTimer);
          this.speakingTimer = setTimeout(() => {
            this.speakingTimer = null;
            if (this.state.status === "speaking") this.set({ status: "listening" });
          }, SPEAKING_MS);
        }
        this.set({ turns: addToTurns(this.state.turns, event.speaker, event.delta), ...(event.speaker === "agent" && this.live ? { status: "speaking" as const } : {}) });
        break;
      case "session.closed":
        this.finish(run, null);
        break;
      case "error":
        if (!this.live) this.finish(run, event.message);
        else this.set({ error: event.message, errorNonce: this.state.errorNonce + 1 });
        break;
    }
  }

  private lost(run: number): void {
    if (run !== this.run) return;
    if (this.state.status === "ending") this.finish(run, null);
    else if (this.live) this.finish(run, "The call dropped.", true);
    else this.finish(run, "Couldn't connect the call.");
  }

  private finish(run: number, error: string | null, dropped = false): void {
    if (run !== this.run || this.state.status === "idle") return;
    this.run += 1;
    this.controller?.abort();
    this.controller = null;
    this.clearHandshake();
    this.clearSpeaking();
    if (this.closeTimer !== null) clearTimeout(this.closeTimer);
    this.closeTimer = null;
    this.leg = null;
    this.live = false;
    this.options.media.close();
    const { agentId } = this.state;
    if (agentId && this.callId) this.hangUp(agentId, this.callId);
    this.callId = null;
    this.set({ ...IDLE_VOICE, error: error ?? this.state.error, errorNonce: error ? this.state.errorNonce + 1 : this.state.errorNonce, redial: dropped ? agentId : null });
  }

  private hangUp(agentId: string, callId: string): void {
    void this.options.request(`/agents/${encodeURIComponent(agentId)}/voice/${encodeURIComponent(callId)}`, { method: "DELETE" }).catch(() => {});
  }

  private clearHandshake(): void {
    if (this.handshakeTimer !== null) clearTimeout(this.handshakeTimer);
    this.handshakeTimer = null;
  }

  private clearSpeaking(): void {
    if (this.speakingTimer !== null) clearTimeout(this.speakingTimer);
    this.speakingTimer = null;
  }

  private set(patch: Partial<VoiceSnapshot>): void {
    const next = { ...this.state, ...patch };
    if ((Object.keys(patch) as (keyof VoiceSnapshot)[]).every((key) => Object.is(this.state[key], next[key]))) return;
    this.state = next;
    this.listeners.forEach((listener) => listener());
  }
}
