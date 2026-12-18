// What the window plays aloud: a message a voice reads, or a sound a message
// carries. One plays at a time, and a call and dictation, which listen, stop it.

import { useSyncExternalStore } from "react";
import { speechParts } from "@client/speech.ts";
import { problem } from "./alerts.ts";
import { voice } from "./voice.ts";

let stopPlaying: (() => void) | null = null;

/** Stops what is playing. */
export function quiet(): void {
  const stop = stopPlaying;
  stopPlaying = null;
  stop?.();
}

/** Stops what is playing to play something else, which `stop` stops in its turn. Returns what says it has ended. */
export function playing(stop: () => void): () => void {
  quiet();
  stopPlaying = stop;
  return () => {
    if (stopPlaying === stop) stopPlaying = null;
  };
}

voice.subscribe(() => {
  if (voice.getSnapshot().status !== "idle") quiet();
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

/** Reads a message aloud in the computer's own voice, or stops when it is the one being read. */
export function readAloud({ id, body }: { id: string; body: string }): void {
  if (reading === id) return quiet();
  const parts = speechParts(body);
  if (!parts.length) return problem("Nothing to read aloud", new Error("This message has no words to read."));
  if (voice.getSnapshot().status !== "idle") return problem("Can't read aloud in a call", new Error("End the voice call first."));
  const ended = playing(() => {
    setReading(null);
    speechSynthesis.cancel();
  });
  const done = () => {
    if (reading !== id) return;
    ended();
    setReading(null);
  };
  setReading(id);
  parts.forEach((part, index) => {
    const spoken = new SpeechSynthesisUtterance(part);
    if (index === parts.length - 1) spoken.onend = done;
    spoken.onerror = ({ error }) => {
      if (error === "canceled" || error === "interrupted" || reading !== id) return;
      quiet();
      problem("Couldn't read it aloud", new Error("Pick a voice in System Settings, under Accessibility, then try again."));
    };
    speechSynthesis.speak(spoken);
  });
}

window.addEventListener("pagehide", quiet);
window.desktop.onClose(quiet);
window.desktop.onDictationStatus(quiet);
