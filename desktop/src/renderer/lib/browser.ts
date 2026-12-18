// The browser the agents share with the person, as the main process says it
// stands, and handing its page back to the agent that waits for it.

import { useEffect, useRef, useSyncExternalStore } from "react";
import type { Message } from "@server/contract.ts";
import type { BrowserMove, BrowserState } from "../../bridge.ts";
import { problem } from "./alerts.ts";
import { answerAsk, loadMessages, useMessages } from "./store.ts";
import { openChat, showBrowser } from "./view.ts";

let state: BrowserState = { url: "", title: "", loading: false, back: false, forward: false, failed: null, agentId: null, mine: false, reason: null, files: [] };
const listeners = new Set<() => void>();

function set(next: BrowserState): void {
  // The page shows itself as an agent starts on it in the open chat.
  if (next.agentId && next.agentId !== state.agentId) showBrowser(next.agentId);
  state = next;
  listeners.forEach((listener) => listener());
}

void window.desktop.browser().then(set);
window.desktop.onBrowser(set);

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useBrowser(): BrowserState {
  return useSyncExternalStore(subscribe, () => state);
}

export function moveBrowser(move: BrowserMove): void {
  void window.desktop.moveBrowser(move).catch((failure) => problem("Couldn't do that in the browser", failure));
}

const waits = (message: Message) => message.question?.takeover === true && message.ask === "waiting";

/** Gives the page back to the agent. One that handed it over waits on an ask in its chat, which this answers. */
export function useHandBack(): () => void {
  const { agentId, reason } = useBrowser();
  const ask = useMessages(agentId ?? "").findLast(waits);
  useEffect(() => {
    if (agentId && reason !== null) void loadMessages(agentId).catch(() => undefined);
  }, [agentId, reason]);
  return () => {
    if (reason === null) return moveBrowser("hand-back");
    if (ask) return void answerAsk(ask, true).catch((failure) => problem("Couldn't hand it back", failure));
    if (agentId) openChat(agentId);
  };
}

// How long the page follows its place after something in the window moves, which outlasts the window's own motion.
const MOTION_MS = 300;

/**
 * Keeps the page over the element the ref is given to while `shown`. The page
 * is drawn above everything in the window, so it steps aside while a menu or a
 * dialog needs its room.
 */
export function usePlace(shown: boolean) {
  const place = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const at = place.current;
    if (!at || !shown) return;
    let last = "";
    let until = 0;
    let frame = 0;
    const put = () => {
      const { x, y, width, height, right, bottom } = at.getBoundingClientRect();
      const covered = [...document.querySelectorAll("[data-floating]")].some((each) => {
        const box = each.getBoundingClientRect();
        return !each.contains(at) && box.width > 0 && box.height > 0 && box.left < right && box.right > x && box.top < bottom && box.bottom > y;
      });
      const next = covered || !width || !height ? null : { x, y, width, height };
      if (JSON.stringify(next) !== last) window.desktop.placeBrowser(next);
      last = JSON.stringify(next);
      frame = performance.now() < until ? requestAnimationFrame(put) : 0;
    };
    const follow = () => {
      until = performance.now() + MOTION_MS;
      frame ||= requestAnimationFrame(put);
    };
    const sizes = new ResizeObserver(follow);
    sizes.observe(at);
    const floats = new MutationObserver(follow);
    floats.observe(document.body, { childList: true });
    for (const toasts of document.querySelectorAll("[data-floating]")) sizes.observe(toasts);
    window.addEventListener("resize", follow);
    document.addEventListener("transitionend", follow);
    document.addEventListener("animationend", follow);
    follow();
    return () => {
      cancelAnimationFrame(frame);
      sizes.disconnect();
      floats.disconnect();
      window.removeEventListener("resize", follow);
      document.removeEventListener("transitionend", follow);
      document.removeEventListener("animationend", follow);
      window.desktop.placeBrowser(null);
    };
  }, [shown]);
  return place;
}
