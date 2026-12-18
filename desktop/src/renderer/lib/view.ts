// What the window shows: the chat that is open, what the panel beside it
// shows, Settings, the new agent and commitment dialogs, search, and the
// sidebar, and each time the person asks to write. It lives outside React, so a shortcut, a
// menu item or a row anywhere can change it.
// The sizes the person gives the sidebar and the panel, and whether the
// sidebar is collapsed, are kept on this computer, with the chat that was
// open. It also says whether the person is looking at a chat.

import { useSyncExternalStore } from "react";
import type { Commitment } from "@server/contract.ts";
import { confirming, onConfirm } from "../ui/Confirm.tsx";
import { onFocusChange, onResize, onVisibility } from "./window.ts";

/** The tabs of an agent's page: its settings, and what it works on and from. */
export type AgentTab = "jobs" | "work" | "memory" | "settings";

/**
 * What the panel at the right shows, always about one agent: a page it sent,
 * its pictures from one message starting at `index`, what it and another
 * agent said to each other, the messages pinned in its chat, its page, skills, browser, or its
 * instructions or one of its memories. Its page opens on the requested job,
 * fact or tab, or the last tab used.
 */
export type PanelView =
  | { kind: "page"; agentId: string; path: string; title: string }
  | { kind: "images"; agentId: string; paths: string[]; index: number }
  | { kind: "exchange"; agentId: string; messageId: string }
  | { kind: "pins"; agentId: string }
  | { kind: "agent"; agentId: string; tab?: AgentTab; jobId?: string; factId?: string }
  | { kind: "note"; agentId: string; note: { kind: "instructions" } | { kind: "memory"; name: string } }
  | { kind: "skills"; agentId: string }
  | { kind: "browser"; agentId: string };

export type SettingsSection = "usage" | "connections" | "computers" | "phones" | "diagnostics" | "about";

/** The open chat, and the message to scroll to and flash when it was opened at one. */
export type OpenChat = { agentId: string; messageId?: string };

/** The commitment the dialog is open on, or none for a new one. */
export type OpenCommitment = { commitment?: Commitment };

/** The sidebar's width in pixels: what it starts at, and the least and most it can be dragged to. */
export const SIDEBAR = { initial: 236, least: 220, most: 420 };
/** The panel's width in pixels, and the most it takes of the window, as a fraction. */
export const PANEL = {
  least: 360,
  share: 0.6,
  initial(width: number) {
    return Math.max(this.least, Math.min(480, Math.round(width * 0.3)));
  },
};
/** The least the chat is ever given, in pixels. */
export const CHAT_LEAST = 380;
// Below this window width, the panel lies over the chat as a sheet.
const SHEET_BELOW = 980;

type View = {
  chat: OpenChat | null;
  panel: PanelView | null;
  settings: { section: SettingsSection } | null;
  newAgent: boolean;
  commitment: OpenCommitment | null;
  searching: boolean;
  sidebar: { collapsed: boolean; width: number };
  panelWidth: number | undefined;
  // How many times the person has asked to write. Each is a new value, so the open chat hears every one.
  writes: number;
};

const KEPT_KEY = "view-1";
type Kept = { sidebarCollapsed: boolean; widths: { sidebar?: number; panel?: number }; chat: string | null };

function kept(): Partial<Kept> {
  try {
    return JSON.parse(localStorage.getItem(KEPT_KEY) ?? "{}");
  } catch {
    return {};
  }
}

const saved = kept();
let view: View = {
  chat: null,
  panel: null,
  settings: null,
  newAgent: false,
  commitment: null,
  searching: false,
  sidebar: { collapsed: saved.sidebarCollapsed ?? false, width: saved.widths?.sidebar ?? SIDEBAR.initial },
  panelWidth: saved.widths?.panel,
  writes: 0,
};
const listeners = new Set<() => void>();

function set(patch: Partial<View>): void {
  view = { ...view, ...patch };
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function useView<T>(pick: (view: View) => T): T {
  return useSyncExternalStore(subscribe, () => pick(view));
}

/** Keeps the sizes, the sidebar's state and the open chat for the next time the window opens. */
function keep(): void {
  const kept: Kept = { widths: {}, sidebarCollapsed: view.sidebar.collapsed, chat: view.chat?.agentId ?? null };
  if (view.sidebar.width !== SIDEBAR.initial) kept.widths.sidebar = view.sidebar.width;
  if (view.panelWidth !== undefined) kept.widths.panel = view.panelWidth;
  localStorage.setItem(KEPT_KEY, JSON.stringify(kept));
}

/**
 * Opens an agent's chat. With `messageId`, the chat scrolls to that message
 * and flashes it; each call is a new value, so opening the same message again
 * flashes it again. A panel about another agent closes, and so does one that
 * lies over the chat as a sheet, which would cover the message.
 */
export function openChat(agentId: string, messageId?: string): void {
  const panel = view.panel?.agentId === agentId && !(messageId && sheetOverChat()) ? view.panel : null;
  set({ chat: { agentId, messageId }, panel });
  keep();
}

/** Closes the open chat, and the panel with it, so Today shows in its place, as when the person goes to Today or the chat's agent is deleted. */
export function closeChat(): void {
  set({ chat: null, panel: null });
  keep();
}

/** Opens the chat that was open when the window last closed, when its agent is among `agentIds`. */
export function openLastChat(agentIds: string[]): void {
  const last = kept().chat;
  if (last && agentIds.includes(last)) openChat(last);
}

export function useOpenChat(): OpenChat | null {
  return useView((view) => view.chat);
}

const tabs = new Map<string, AgentTab>();

export function openPanel(panel: PanelView): void {
  if (panel.kind === "agent") {
    const tab = panel.jobId ? "jobs" : panel.factId ? "memory" : panel.tab ?? tabs.get(panel.agentId) ?? "settings";
    tabs.set(panel.agentId, tab);
    panel = { ...panel, tab };
  }
  set({ panel });
}

/** Shows the shared browser beside an agent's chat as the agent starts on it: while its chat is open, with room beside it and nothing else in the panel. */
export function showBrowser(agentId: string): void {
  if (view.chat?.agentId === agentId && !view.panel && !columns(window.innerWidth, view.sidebar).sheet) openPanel({ kind: "browser", agentId });
}

export function closePanel(): void {
  set({ panel: null });
}

export function usePanel(): PanelView | null {
  return useView((view) => view.panel);
}

/** Whether the panel lies over the chat as a sheet, for want of room beside it. */
function sheetOverChat(): boolean {
  return view.panel !== null && columns(window.innerWidth, view.sidebar).sheet;
}

/**
 * Brings the person to where they write: the open chat's message field takes
 * the cursor, and what lies over the chat closes, as Settings, the new agent
 * and commitment dialogs and the panel as a sheet do. With no chat open there
 * is nowhere to write, and a confirm dialog waits for its answer first.
 */
export function write(): void {
  if (!view.chat || confirming()) return;
  set({ settings: null, newAgent: false, commitment: null, panel: sheetOverChat() ? null : view.panel, writes: view.writes + 1 });
}

/** How many times the person has asked to write, which the open chat answers by giving its message field the cursor. */
export function useWrites(): number {
  return useView((view) => view.writes);
}

/** Opens Settings, at `section` or at the first. */
export function openSettings(section: SettingsSection = "usage"): void {
  set({ settings: { section } });
}

export function closeSettings(): void {
  set({ settings: null });
}

export function useSettings(): { section: SettingsSection } | null {
  return useView((view) => view.settings);
}

export function openNewAgent(): void {
  set({ newAgent: true });
}

export function closeNewAgent(): void {
  set({ newAgent: false });
}

export function useNewAgent(): boolean {
  return useView((view) => view.newAgent);
}

/** Opens the commitment dialog, on `commitment` or on a new one. */
export function openCommitment(commitment?: Commitment): void {
  set({ commitment: { commitment } });
}

export function closeCommitment(): void {
  set({ commitment: null });
}

export function useOpenCommitment(): OpenCommitment | null {
  return useView((view) => view.commitment);
}

/** Opens search at the top of the sidebar, bringing the sidebar back when it is collapsed. */
export function openSearch(): void {
  set({ searching: true, sidebar: { ...view.sidebar, collapsed: false } });
  keep();
}

export function closeSearch(): void {
  set({ searching: false });
}

export function useSearching(): boolean {
  return useView((view) => view.searching);
}

/** Collapses the sidebar, or brings it back. Search closes with it. */
export function toggleSidebar(): void {
  const collapsed = !view.sidebar.collapsed;
  set({ sidebar: { ...view.sidebar, collapsed }, searching: collapsed ? false : view.searching });
  keep();
}

/** Sets the sidebar's width as the person drags it. `done` keeps it, once they let go. */
export function setSidebarWidth(width: number, done = false): void {
  set({ sidebar: { ...view.sidebar, width } });
  if (done) keep();
}

export function useSidebar(): { collapsed: boolean; width: number } {
  return useView((view) => view.sidebar);
}

/**
 * How a window `width` pixels wide is shared out beside the chat: the
 * sidebar's width, which always leaves the chat its least, the room left for
 * the panel, and whether the panel lies over the chat as a sheet for want of
 * that room.
 */
export function columns(width: number, sidebar: { collapsed: boolean; width: number }): { sidebarWidth: number; room: number; sheet: boolean } {
  const sidebarWidth = Math.max(SIDEBAR.least, Math.min(sidebar.width, SIDEBAR.most, width - CHAT_LEAST));
  const room = width - (sidebar.collapsed ? 0 : sidebarWidth) - CHAT_LEAST;
  return { sidebarWidth, room, sheet: width < SHEET_BELOW || room < PANEL.least };
}

/** Sets the panel's width as the person drags it. `done` keeps it, once they let go. */
export function setPanelWidth(width: number, done = false): void {
  set({ panelWidth: done && width === PANEL.initial(window.innerWidth) ? undefined : width });
  if (done) keep();
}

export function usePanelWidth(): number | undefined {
  return useView((view) => view.panelWidth);
}

/**
 * Whether the person is looking at an agent's chat: they are at the computer,
 * the window can be seen and has focus, the chat is open, and nothing lies
 * over it, as Settings, the new agent and commitment dialogs, a confirm
 * dialog and the panel as a sheet do. A chat left open in front of nobody, as when the person has
 * walked away or locked the screen, isn't looked at.
 */
export function looking(agentId: string): boolean {
  const covered = view.settings !== null || view.newAgent || view.commitment !== null || confirming() || sheetOverChat();
  return window.desktop.present() && document.visibilityState === "visible" && document.hasFocus() && view.chat?.agentId === agentId && !covered;
}

/** Calls `listener` when anything `looking` goes by changes. Returns a function that stops it. */
function onLooking(listener: () => void): () => void {
  const stops = [subscribe(listener), onConfirm(listener), onResize(listener), onVisibility(listener), onFocusChange(listener), window.desktop.onPresent(listener)];
  return () => stops.forEach((stop) => stop());
}

/** Whether the person is looking at an agent's chat, as `looking` says, kept up as it changes. */
export function useLooking(agentId: string): boolean {
  return useSyncExternalStore(onLooking, () => looking(agentId));
}
