// The computers this app can show: the one it runs on, and the others it has
// paired with. The main process keeps them, and the window shows the agents
// of one at a time, the active one.

import { useSyncExternalStore } from "react";
import type { Computer } from "../../bridge.ts";

let computers: Computer[] = [];
const listeners = new Set<() => void>();

/** Asks the main process for the computers again, as after one is added or removed. */
export async function loadComputers(): Promise<void> {
  computers = await window.desktop.computers();
  listeners.forEach((listener) => listener());
}
void loadComputers().catch(() => undefined);

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const active = () => computers.find((computer) => computer.active);

/** Every computer, the one the app runs on first. Empty until the main process has answered. */
export function useComputers(): Computer[] {
  return useSyncExternalStore(subscribe, () => computers);
}

/** The computer whose agents the window shows. */
export function useActiveComputer(): Computer | undefined {
  return useSyncExternalStore(subscribe, active);
}

/** The active computer as a sentence names it: "this computer" when the app runs on it, and by its name when it is another. */
export function activeName(): string {
  const computer = active();
  return computer?.host ? computer.machine : "this computer";
}

export function useActiveName(): string {
  return useSyncExternalStore(subscribe, activeName);
}
