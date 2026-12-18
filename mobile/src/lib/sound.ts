// What the phone plays aloud: a message a voice reads, or a sound a message
// carries. One plays at a time, and a call and dictation, which listen, stop it.

import { useSyncExternalStore } from "react";
import { setAudioModeAsync } from "expo-audio";
import * as Speech from "expo-speech";
import { speechParts } from "@client/speech";
import { problem } from "./alerts";
import { haptics } from "./haptics";
import { onCall, voice } from "./voice";

let stopPlaying: (() => void) | null = null;

/** Stops what is playing. */
export function quiet(): void {
  const stop = stopPlaying;
  stopPlaying = null;
  stop?.();
}

/** Stops what is playing to play something else, heard with the ringer off too, which `stop` stops in its turn. Returns what says it has ended. It throws while a call holds the phone's sound. */
export async function playing(stop: () => void): Promise<() => void> {
  if (onCall()) throw new Error("Hang up the call first.");
  quiet();
  stopPlaying = stop;
  await setAudioModeAsync({ playsInSilentMode: true, allowsRecording: false });
  return () => {
    if (stopPlaying === stop) stopPlaying = null;
  };
}

voice.subscribe(() => {
  if (onCall()) quiet();
});

// The message being read aloud.
let reading: string | null = null;
const listeners = new Set<() => void>();

function setReading(id: string | null): void {
  reading = id;
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Whether a message is being read aloud. */
export function useReading(id: string): boolean {
  return useSyncExternalStore(subscribe, () => reading === id);
}

/** Reads a message aloud in the phone's own voice, or stops when it is the one being read. */
export async function readAloud({ id, body }: { id: string; body: string }): Promise<void> {
  haptics.select();
  if (reading === id) return quiet();
  const parts = speechParts(body);
  if (!parts.length) return problem("Nothing to read aloud", new Error("This message has no words to read."));
  const stop = () => {
    setReading(null);
    void Speech.stop();
  };
  try {
    const ended = await playing(stop);
    // Something else began to play, or a call came, as the phone got ready.
    if (stopPlaying !== stop) return;
    setReading(id);
    const done = () => {
      if (stopPlaying !== stop) return;
      ended();
      setReading(null);
    };
    parts.forEach((part, index) =>
      Speech.speak(part, {
        ...(index === parts.length - 1 ? { onDone: done } : {}),
        onError: (failure) => {
          if (stopPlaying !== stop) return;
          quiet();
          problem("Couldn't read it aloud", failure);
        },
      }),
    );
  } catch (failure) {
    problem("Couldn't read it aloud", failure);
  }
}
