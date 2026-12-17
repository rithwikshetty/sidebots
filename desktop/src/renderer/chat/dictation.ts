import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { DictationStatus } from "../../bridge.ts";

export function insertDictation(field: HTMLTextAreaElement, text: string): void {
  const before = field.value.slice(0, field.selectionStart);
  const after = field.value.slice(field.selectionEnd);
  const left = /[\p{L}\p{N}.,!?;:]$/u.test(before) && !/^[.,!?;:]/.test(text) ? " " : "";
  const right = /^[\p{L}\p{N}]/u.test(after) ? " " : "";
  field.setRangeText(left + text + right, field.selectionStart, field.selectionEnd, "end");
}

type Phase = "starting" | DictationStatus | "finishing";

export function useDictation(field: RefObject<HTMLTextAreaElement | null>, inCall: boolean, failed: (error: unknown) => void) {
  const [phase, setPhase] = useState<Phase | null>(null);
  const current = useRef<(() => void) | null>(null);
  useLayoutEffect(() => () => current.current?.(), [inCall]);

  function stop() {
    field.current?.focus();
    setPhase("finishing");
    window.desktop.stopDictation();
  }

  async function start() {
    if (current.current || inCall) return;
    field.current?.focus();
    setPhase("starting");
    let limit: ReturnType<typeof setTimeout> | undefined;
    const off = window.desktop.onDictationStatus((status) => {
      setPhase(status);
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
      const text = await window.desktop.dictate();
      if (current.current !== cancel || !text || !field.current) return;
      insertDictation(field.current, text);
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

  return { phase, start, stop, cancel };
}
