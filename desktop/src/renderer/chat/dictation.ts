import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { VOICE_NOTE } from "@server/contract.ts";
import type { DictationStatus } from "../../bridge.ts";

export function insertDictation(field: HTMLTextAreaElement, text: string): void {
  const before = field.value.slice(0, field.selectionStart);
  const after = field.value.slice(field.selectionEnd);
  const left = /[\p{L}\p{N}.,!?;:]$/u.test(before) && !/^[.,!?;:]/.test(text) ? " " : "";
  const right = /^[\p{L}\p{N}]/u.test(after) ? " " : "";
  field.setRangeText(left + text + right, field.selectionStart, field.selectionEnd, "end");
}

type Phase = "starting" | DictationStatus | "finishing";

// How long the microphone is pressed before it records a voice note instead of starting dictation, and how far the pointer goes from it to let the note go.
const HOLD_MS = 250;
const AWAY = 60;

/**
 * Writes down what the person says: into the field, or as a voice note, which
 * `said` takes with its sound. A press of the microphone dictates until it is
 * stopped. Held down, by the pointer or the keyboard, it records a note while
 * it is held, sends it on release, and lets it go when the pointer has moved
 * away from it.
 */
export function useDictation(field: RefObject<HTMLTextAreaElement | null>, inCall: boolean, failed: (error: unknown) => void, said: (text: string, sound: File) => void) {
  const [phase, setPhase] = useState<Phase | null>(null);
  // Whether it is a voice note, and the hold that records it, when it is held.
  const [note, setNote] = useState(false);
  const [hold, setHold] = useState<"held" | "away" | null>(null);
  const current = useRef<(() => void) | null>(null);
  const heard = useRef(false);
  const letGo = useRef<(() => void) | null>(null);
  useLayoutEffect(
    () => () => {
      letGo.current?.();
      current.current?.();
    },
    [inCall],
  );

  function stop() {
    field.current?.focus();
    setPhase("finishing");
    window.desktop.stopDictation();
  }

  async function start(asNote = false) {
    if (current.current || inCall) return;
    field.current?.focus();
    setPhase("starting");
    setNote(asNote);
    heard.current = false;
    let limit: ReturnType<typeof setTimeout> | undefined;
    const off = window.desktop.onDictationStatus((status) => {
      setPhase(status);
      heard.current = status === "listening";
      if (status === "listening") limit = setTimeout(stop, 5 * 60_000);
    });
    const close = window.desktop.onClose(() => current.current?.());
    const finish = () => {
      clearTimeout(limit);
      off();
      close();
      current.current = null;
      setPhase(null);
    };
    const cancel = () => {
      finish();
      window.desktop.cancelDictation();
    };
    current.current = cancel;
    try {
      const dictated = await window.desktop.dictate(asNote);
      if (current.current !== cancel || !dictated || !field.current) return;
      if (dictated.audio) return said(dictated.text, new File([dictated.audio as Uint8Array<ArrayBuffer>], VOICE_NOTE, { type: "audio/mp4" }));
      insertDictation(field.current, dictated.text);
      field.current.dispatchEvent(new Event("input", { bubbles: true }));
      field.current.focus();
    } catch (error) {
      if (current.current === cancel) failed(error);
    } finally {
      if (current.current === cancel) finish();
    }
  }

  function cancel() {
    current.current?.();
    field.current?.focus();
  }

  /** Follows a press of the microphone until it ends, wherever that is: the button goes as the recording starts. `from` is where the pointer pressed, when it was the pointer. */
  function press(from: { x: number; y: number } | null) {
    if (letGo.current || current.current) return;
    let away = false;
    let holding = false;
    const timer = setTimeout(() => {
      holding = true;
      setHold("held");
      void start(true);
    }, HOLD_MS);
    const listening = new AbortController();
    const end = () => {
      clearTimeout(timer);
      listening.abort();
      letGo.current = null;
      setHold(null);
    };
    letGo.current = end;
    const release = () => {
      end();
      if (!holding) return void start();
      // It stopped by itself, as when the microphone can't be used.
      if (!current.current) return;
      if (away) return cancel();
      if (heard.current) return stop();
      cancel();
      failed(new Error("Hold the microphone until it says it's recording, then speak."));
    };
    const options = { signal: listening.signal, capture: true };
    window.addEventListener("blur", () => (end(), holding && cancel()), { signal: listening.signal });
    if (!from) {
      window.addEventListener("keyup", (event) => (event.key === " " || event.key === "Enter") && (event.preventDefault(), release()), options);
      // The keys of a held button would otherwise be typed in the field, which has the cursor by then.
      window.addEventListener("keydown", (event) => (event.key === " " || event.key === "Enter" ? event.preventDefault() : event.key === "Escape" && end()), options);
      return;
    }
    window.addEventListener("pointermove", ({ clientX, clientY }) => {
      const now = Math.hypot(clientX - from.x, clientY - from.y) > AWAY;
      if (holding && now !== away) setHold((away = now) ? "away" : "held");
    }, options);
    window.addEventListener("pointerup", release, options);
    window.addEventListener("pointercancel", () => (end(), holding && cancel()), options);
  }

  return { phase, note, hold, start, stop, cancel, press };
}
