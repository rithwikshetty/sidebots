// The window's voice call: the shared call in `client/voice.ts` over the
// Mac's microphone and a WebRTC leg, with the agent's voice in a hidden audio
// element. The main process lets the window's own page use the microphone.

import { useSyncExternalStore } from "react";
import { VOICE_NOTICE, VoiceCall, waitForIceGathering, type VoiceLeg, type VoiceMedia, type VoiceSnapshot } from "@client/voice.ts";
import { confirm } from "../ui/Confirm.tsx";
import { closeToast, showToast } from "../ui/Toast.tsx";
import { problem } from "./alerts.ts";
import { request } from "./store.ts";

/** What the person reads when the microphone won't open, by the error's name. */
function microphoneError(failure: unknown): Error {
  const name = failure instanceof DOMException ? failure.name : "";
  if (name === "NotAllowedError" || name === "SecurityError") return new Error("Allow Sidebots to use the microphone in System Settings, under Privacy & Security, then call again.");
  if (name === "NotFoundError") return new Error("Connect a microphone to make a call.");
  return new Error("Couldn't open the microphone.");
}

class WindowMedia implements VoiceMedia {
  private stream: MediaStream | null = null;
  private peer: RTCPeerConnection | null = null;
  private channel: RTCDataChannel | null = null;
  private audio: HTMLAudioElement | null = null;

  async openMicrophone(signal: AbortSignal): Promise<boolean> {
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    } catch (failure) {
      throw microphoneError(failure);
    }
    if (signal.aborted) {
      stream.getTracks().forEach((track) => track.stop());
      return false;
    }
    this.stream = stream;
    return true;
  }

  async connect({ channelId, signal, onMessage, onLost }: Parameters<VoiceMedia["connect"]>[0]): Promise<VoiceLeg> {
    const peer = new RTCPeerConnection();
    this.peer = peer;
    const audio = document.createElement("audio");
    audio.autoplay = true;
    this.audio = audio;
    peer.ontrack = (event) => {
      audio.srcObject = event.streams[0] ?? new MediaStream([event.track]);
      void audio.play().catch(() => {});
    };
    for (const track of this.stream?.getAudioTracks() ?? []) peer.addTrack(track, this.stream!);
    const channel = peer.createDataChannel("oai-events", { negotiated: true, id: channelId });
    this.channel = channel;
    channel.addEventListener("message", (event) => onMessage(typeof event.data === "string" ? event.data : ""));
    channel.addEventListener("close", onLost);
    channel.addEventListener("error", onLost);
    peer.addEventListener("connectionstatechange", () => {
      if (peer.connectionState === "failed" || peer.connectionState === "closed") onLost();
    });
    const offer = await peer.createOffer();
    await peer.setLocalDescription(offer);
    await waitForIceGathering(peer, signal);
    return {
      offer: peer.localDescription?.sdp ?? offer.sdp ?? "",
      accept: (sdp) => peer.setRemoteDescription({ type: "answer", sdp }),
      send: (data) => {
        if (channel.readyState !== "open") return false;
        channel.send(data);
        return true;
      },
    };
  }

  setMuted(muted: boolean): void {
    this.stream?.getAudioTracks().forEach((track) => {
      track.enabled = !muted;
    });
  }

  close(): void {
    const { channel, peer, audio, stream } = this;
    this.channel = this.peer = this.audio = this.stream = null;
    channel?.close();
    peer?.close();
    stream?.getTracks().forEach((track) => track.stop());
    if (audio) {
      audio.pause();
      audio.srcObject = null;
    }
  }
}

/** The window's one voice call. */
export const voice = new VoiceCall({ request, media: new WindowMedia(), storage: localStorage });

// Each error is told once, in a toast, wherever the person is in the window. A dropped call's toast offers to call again until the call is let go.
let told = 0;
let redialToast: string | null = null;
voice.subscribe(() => {
  const { error, errorNonce, redial } = voice.getSnapshot();
  if (!redial && redialToast) {
    closeToast(redialToast);
    redialToast = null;
  }
  if (errorNonce === told) return;
  told = errorNonce;
  if (!error) return;
  if (!redial) return problem("Voice call", new Error(error));
  redialToast = showToast({ title: "Voice call", description: error, problem: true, action: { label: "Call again", onClick: () => void voice.redial() } });
});
// A window that goes away hangs up, so the server isn't left holding the call.
window.addEventListener("pagehide", () => voice.end());

export function useVoice(): VoiceSnapshot {
  return useSyncExternalStore(voice.subscribe, voice.getSnapshot);
}

/** Calls the agent, after the notice the first time. */
export async function startCall(agentId: string): Promise<void> {
  if (voice.needsNotice()) {
    if (!(await confirm(VOICE_NOTICE))) return;
    voice.acceptNotice();
  }
  await voice.start(agentId);
}
