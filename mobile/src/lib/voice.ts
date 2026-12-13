// The phone's voice call: the shared call in `client/voice.ts` over the
// phone's microphone and a WebRTC leg, whose audio WebRTC plays itself.

import { useSyncExternalStore } from "react";
import { Alert } from "react-native";
import { requestRecordingPermissionsAsync } from "expo-audio";
import Storage from "expo-sqlite/kv-store";
import type { MediaStream, RTCPeerConnection } from "react-native-webrtc";
import { VOICE_NOTICE, VoiceCall, waitForIceGathering, type VoiceLeg, type VoiceMedia, type VoiceSnapshot } from "@client/voice";
import { CallAudio } from "../../modules/call-audio/src";
import { problem } from "./alerts";
import { request } from "./api";
import { haptics } from "./haptics";

const MICROPHONE_DENIED = "Allow Sidebots to use the microphone in Settings to make a call.";

/** react-native-webrtc, loaded by the first call: it starts its native side as it loads, which nothing needs before then. */
const webrtc = () => import("react-native-webrtc");

type Peer = InstanceType<typeof RTCPeerConnection>;

class PhoneMedia implements VoiceMedia {
  private stream: MediaStream | null = null;
  private peer: Peer | null = null;
  private channel: ReturnType<Peer["createDataChannel"]> | null = null;

  async openMicrophone(signal: AbortSignal): Promise<boolean> {
    const permission = await requestRecordingPermissionsAsync();
    if (!permission.granted) throw new Error(MICROPHONE_DENIED);
    if (signal.aborted) return false;
    CallAudio.prepare();
    let stream: MediaStream;
    try {
      stream = await (await webrtc()).mediaDevices.getUserMedia({ audio: true });
    } catch {
      throw new Error("Couldn't open the microphone.");
    }
    if (signal.aborted) {
      stream.release();
      return false;
    }
    this.stream = stream;
    return true;
  }

  async connect({ channelId, signal, onMessage, onLost }: Parameters<VoiceMedia["connect"]>[0]): Promise<VoiceLeg> {
    const { RTCPeerConnection } = await webrtc();
    // A call ended while the module loaded has already closed the leg, so nothing is built for it.
    if (signal.aborted) throw new Error("The call ended.");
    const stream = this.stream;
    const peer = new RTCPeerConnection();
    this.peer = peer;
    for (const track of stream?.getAudioTracks() ?? []) peer.addTrack(track, stream!);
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
    for (const track of this.stream?.getAudioTracks() ?? []) track.enabled = !muted;
  }

  close(): void {
    const { channel, peer, stream } = this;
    this.channel = this.peer = this.stream = null;
    channel?.close();
    peer?.close();
    stream?.release();
  }
}

// Dictation and a call each take the microphone, so one waits for the other.
let dictating = false;

/** Dictation took the microphone, or gave it back. */
export function holdForDictation(held: boolean): void {
  dictating = held;
}

/** The phone's one voice call. */
export const voice = new VoiceCall({
  request,
  media: new PhoneMedia(),
  storage: { getItem: (key) => Storage.getItemSync(key), setItem: (key, value) => void Storage.setItem(key, value) },
  micBusy: () => (dictating ? "Finish dictating to make a call." : null),
});

/** Whether a call holds the microphone. */
export function onCall(): boolean {
  return voice.getSnapshot().status !== "idle";
}

// Each error is told once, wherever the person is in the app.
let told = 0;
let wasOn = false;
voice.subscribe(() => {
  const { status, error, errorNonce, redial } = voice.getSnapshot();
  const on = status !== "idle";
  if (on !== wasOn) {
    wasOn = on;
    haptics.listen();
  }
  if (errorNonce === told) return;
  told = errorNonce;
  if (!error) return;
  if (!redial) return problem("Voice call", new Error(error));
  Alert.alert("Voice call", error, [
    { text: "Close", style: "cancel" },
    { text: "Call again", onPress: () => void voice.redial() },
  ]);
});

/** Calls the agent, after the notice the first time. */
export function startCall(agentId: string): void {
  if (!voice.needsNotice()) {
    void voice.start(agentId);
    return;
  }
  Alert.alert(VOICE_NOTICE.title, VOICE_NOTICE.message, [
    { text: "Cancel", style: "cancel" },
    {
      text: VOICE_NOTICE.action,
      onPress: () => {
        voice.acceptNotice();
        void voice.start(agentId);
      },
    },
  ]);
}

export function useVoice(): VoiceSnapshot {
  return useSyncExternalStore(voice.subscribe, voice.getSnapshot);
}
