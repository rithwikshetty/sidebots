// A voice call with an agent, for either app. The app opens the microphone
// and the WebRTC audio leg; the server makes the call with OpenAI from the
// leg's offer and handles everything the agent does in it. This file keeps
// the call's state: connecting, live, ending, and what each side last said.

/** The events channel is pre-negotiated under this id, so the server's first event never waits for an in-band open. */
export const VOICE_CHANNEL_ID = 4;
const HANDSHAKE_MS = 15_000;
// The offer goes in one request with no trickle ICE, so it should carry the gathered candidates.
const ICE_GATHERING_MS = 2_000;
// After session.close the provider drains, and sends session.closed; this bounds the wait.
const CLOSE_MS = 5_000;
// The agent counts as speaking for this long after its last words arrive.
const SPEAKING_MS = 1_200;
const MAX_TURNS = 6;
const NOTICE_KEY = "voice-notice";

export type VoiceStatus = "idle" | "connecting" | "listening" | "speaking" | "ending";

/** A stretch of the call one side spoke, as the transcript has it so far. */
export type VoiceTurn = { speaker: "person" | "agent"; text: string };

export type VoiceSnapshot = {
  status: VoiceStatus;
  /** The agent on the call, from the moment it is asked for until it has ended. */
  agentId: string | null;
  muted: boolean;
  /** When the call went live, in milliseconds since 1970. */
  startedAt: number | null;
  /** The latest turns, oldest first. */
  turns: VoiceTurn[];
  /** Why the last call couldn't start or ended badly, or what the provider reported during it. */
  error: string | null;
  /** Rises with each new error, so the app tells each one once. */
  errorNonce: number;
  /** The agent whose live call dropped, which `redial` calls again when the person asks. */
  redial: string | null;
};

export const IDLE_VOICE: VoiceSnapshot = { status: "idle", agentId: null, muted: false, startedAt: null, turns: [], error: null, errorNonce: 0, redial: null };

/** The audio leg the call drives once the platform has built it. */
export type VoiceLeg = {
  /** The SDP offer, with the candidates gathered before it was read. */
  offer: string;
  accept(sdp: string): Promise<void>;
  /** Sends on the events channel; false when it isn't open. */
  send(data: string): boolean;
};

/** Each app's microphone and WebRTC audio leg. */
export type VoiceMedia = {
  /**
   * Opens the microphone, and resolves true once it is open, or false when
   * `signal` aborted first, with anything opened already released. Throws an
   * Error with words for the person when it can't.
   */
  openMicrophone(signal: AbortSignal): Promise<boolean>;
  /** Builds the peer with the microphone, the agent's voice playing, and the events channel negotiated under `channelId`. `onLost` fires when the peer or the channel fails or closes. */
  connect(options: { channelId: number; signal: AbortSignal; onMessage: (data: string) => void; onLost: () => void }): Promise<VoiceLeg>;
  setMuted(muted: boolean): void;
  /** Closes the leg and releases the microphone. Safe to call at any point, and again. */
  close(): void;
};

export type VoiceOptions = {
  /** Each app's call to the server. */
  request: <T>(path: string, init?: { method?: string; body?: unknown }) => Promise<T>;
  media: VoiceMedia;
  storage: { getItem(key: string): string | null; setItem(key: string, value: string): void };
  /** Words saying the microphone is taken, as by dictation, or null when it is free. */
  micBusy?: () => string | null;
};

/** What the person reads before their first call. */
export const VOICE_NOTICE = {
  title: "Before your first call",
  message: "While a call is on, your microphone streams live to OpenAI, along with up to six recent messages from this chat. OpenAI bills each call to your API account by how long it lasts, separately from any ChatGPT or Claude plan. Work you ask for runs in this chat and carries on after you hang up.",
  action: "Start call",
};

/** The word for where the call stands, for the header. */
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

/** How long the call has been live, as 0:42 or 1:02:05. */
export function callTime(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const two = (n: number) => String(n).padStart(2, "0");
  const minutes = Math.floor(seconds / 60);
  return minutes >= 60 ? `${Math.floor(minutes / 60)}:${two(minutes % 60)}:${two(seconds % 60)}` : `${minutes}:${two(seconds % 60)}`;
}

/** The part of a peer that ICE gathering is read from, in a browser or on the phone. */
type GatheringPeer = {
  readonly iceGatheringState: string;
  addEventListener(type: "icegatheringstatechange", listener: () => void): void;
  removeEventListener(type: "icegatheringstatechange", listener: () => void): void;
};

/** Waits for the peer's ICE candidates, for two seconds at most or until `signal` aborts. */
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

/** A message on the events channel, as far as the call needs it. */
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

/** The turns with a new piece of what someone said: it joins their turn, or starts one when the other side spoke last. */
export function addToTurns(turns: readonly VoiceTurn[], speaker: VoiceTurn["speaker"], delta: string): VoiceTurn[] {
  const last = turns.at(-1);
  if (last?.speaker === speaker) return [...turns.slice(0, -1), { speaker, text: last.text + delta }];
  if (!delta.trim()) return [...turns];
  return [...turns, { speaker, text: delta.trimStart() }].slice(-MAX_TURNS);
}

/**
 * One app's voice call, which lives outside any screen. One call runs at a
 * time: `start` does nothing while a call is on. `end` hangs up at any
 * point: a call still connecting stops at once and the server is told to
 * drop it, and a live one sends session.close and waits for session.closed.
 * A dropped call is never called again by itself, since each call is billed:
 * `redial` does it when the person asks.
 */
export class VoiceCall {
  private state: VoiceSnapshot = IDLE_VOICE;
  private readonly listeners = new Set<() => void>();
  // Rises each time a call is torn down, so the steps of one still under way find they are stale.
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

  /** Whether the person has yet to read the notice before their first call. */
  needsNotice(): boolean {
    return this.options.storage.getItem(NOTICE_KEY) === null;
  }

  /** The person has read the notice and went ahead. */
  acceptNotice(): void {
    this.options.storage.setItem(NOTICE_KEY, "accepted");
  }

  /** Calls the agent. Resolves once the call is live, or has failed or been ended. */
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
    // The wait covers the microphone too, so one that never opens can't hold the call at connecting.
    this.handshakeTimer = setTimeout(() => this.finish(run, "The call took too long to connect. Try again."), HANDSHAKE_MS);
    try {
      // The microphone first, so a refused prompt never leaves a call on the server.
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
      const answer = await request<{ id: string; sdp: string }>(`/agents/${encodeURIComponent(agentId)}/voice`, { method: "POST", body: { sdp: leg.offer, dcid: VOICE_CHANNEL_ID } });
      // A call hung up while the server made it is dropped there too.
      if (stale()) return this.hangUp(agentId, answer.id);
      this.callId = answer.id;
      await leg.accept(answer.sdp);
    } catch (failure) {
      if (!stale()) this.finish(run, failure instanceof Error && failure.message ? failure.message : "Couldn't start the call.");
    }
  }

  /** Calls back the agent whose call dropped, once the person asks. */
  redial(): Promise<void> {
    const { status, redial } = this.state;
    return status === "idle" && redial ? this.start(redial) : Promise.resolve();
  }

  /** Hangs up, whatever the call is doing. */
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

  /** Hangs up when the call is with this agent, as when its chat closes, and lets go of a dropped call with it. */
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
        // Before the call is live there is no call to carry on with.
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

  /** Tears the call down, with words for the person when it ended badly, and the agent kept for `redial` when it `dropped`. */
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

  /** Tells the server the call is over, so it lets go of its side. A failure leaves the server to notice by itself. */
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
