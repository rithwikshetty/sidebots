// Notifications. The server sends one through the relay and Apple's push
// service when an agent replies or a turn fails, encrypted for this phone, and
// the extension in targets/notifications opens it as it arrives. The app says
// whether they may come, which phone takes them, and what a tap on one opens.
// They are for when the person is away: while the app is open none shows or
// sounds, and the chat list carries the unread counts. One stays on the phone
// while its chat has something unread, and goes when the person reads the
// chat, here or on another device. A tap on one opens its chat through
// openChat, the one way into a chat, which knows the chat open on the stack.

import { useEffect, useSyncExternalStore } from "react";
import { AppState } from "react-native";
import * as Application from "expo-application";
import { isDevice } from "expo-device";
import * as Notifications from "expo-notifications";
import { router } from "expo-router";
import Storage from "expo-sqlite/kv-store";
import * as TaskManager from "expo-task-manager";
import type { AgentWithLatest, PushToken } from "@server/contract";
import { computerKey, isPaired, request } from "./api";
import { onAgents, useAgents } from "./state";

// The chat open on the stack, which openChat closes sheets down to or puts another in place of, and what listens for it.
let chatOnScreen: string | null = null;
// Where the phone keeps the agent whose chat was open last, which the app opens on.
const LAST_CHAT = "last-chat";
let chatShown = false;
const listeners = new Set<() => void>();
// The chat opened last, and what hears that a chat or Today is being opened, as the side menu, which shuts.
let opened: OpenChat | null = null;
const opening = new Set<() => void>();
// The buttons on a notification of an ask, which the extension in targets/notifications puts on it and modules/quick-actions answers with.
const ASK_ACTIONS: Notifications.NotificationAction[] = [
  { identifier: "allow", buttonTitle: "Allow once", options: { opensAppToForeground: false, isAuthenticationRequired: true } },
  { identifier: "refuse", buttonTitle: "Deny", options: { opensAppToForeground: false, isDestructive: true } },
];
const SILENT = { shouldShowBanner: false, shouldShowList: false, shouldPlaySound: false, shouldSetBadge: false };

// The task iOS runs when the server says, with a push that shows nothing, that the person read something on another device.
const READ_ELSEWHERE = "read-elsewhere";

/** The agent a notification is about, which the server sends as its data. */
function agentOf(notification: Notifications.Notification): string | null {
  const agentId = notification.request.content.data?.agent_id;
  return typeof agentId === "string" ? agentId : null;
}

/** Takes off the phone the notifications `read` picks. */
async function dismiss(read: (notification: Notifications.Notification) => boolean): Promise<void> {
  const presented = await Notifications.getPresentedNotificationsAsync();
  await Promise.all(presented.filter(read).map((notification) => Notifications.dismissNotificationAsync(notification.request.identifier)));
}

/**
 * Takes off the phone the notifications of the agents that, as the computer
 * said they stand, have nothing left unread, and those of agents that are
 * gone. Only those that came before `asked`, the time the app asked, in
 * seconds as iOS dates a notification: one that came later may be of
 * something newer than the answer.
 */
function follow(agents: AgentWithLatest[], asked = Infinity): Promise<void> {
  const unread = new Set(agents.filter((agent) => agent.unread > 0).map((agent) => agent.id));
  return dismiss((notification) => {
    const agentId = agentOf(notification);
    return agentId !== null && !unread.has(agentId) && notification.date < asked;
  });
}

// iOS wakes the app for that push, in the background and unseen, and the app asks the computer how the agents stand.
TaskManager.defineTask(READ_ELSEWHERE, async () => {
  if (!isPaired()) return;
  const asked = Date.now() / 1000;
  const agents = await request<AgentWithLatest[]>("/agents").catch(() => null);
  if (agents) await follow(agents, asked).catch(() => undefined);
});

/**
 * Which of Apple's push services issued this install's token. A build signed
 * for development names the sandbox in its provisioning profile. TestFlight
 * and the App Store remove the profile, so a phone without one is on
 * production. The simulator has none either and uses the sandbox.
 */
async function environment(): Promise<PushToken["environment"]> {
  const named = await Application.getIosPushNotificationServiceEnvironmentAsync().catch(() => null);
  return named === "development" || (named === null && !isDevice) ? "sandbox" : "production";
}

/** Where Apple delivers to this install under `token`, which is the phone's device token or one of its Live Activities'. */
export async function pushTokenOf(token: string): Promise<PushToken> {
  // A development build is an app of its own, which Apple delivers to under its own identifier.
  const app = Application.applicationId ?? undefined;
  return { token, environment: await environment(), ...(app ? { app } : {}) };
}

/** Gives the server this phone's token when the phone allows notifications. */
async function register(): Promise<void> {
  if (!isPaired() || (await Notifications.getPermissionsAsync()).status !== "granted") return;
  const token = (await Notifications.getDevicePushTokenAsync()).data;
  if (typeof token !== "string") return;
  await request("/push-token", { method: "PUT", body: await pushTokenOf(token) });
}

/** Whether the phone has yet to ask the person if Sidebots may notify them. */
export async function canAskForPush(): Promise<boolean> {
  const { status, canAskAgain } = await Notifications.getPermissionsAsync();
  return status !== "granted" && canAskAgain;
}

/**
 * Asks the phone once whether Sidebots may notify the person. The step after
 * pairing calls it, and so does the chat when they have just sent a message
 * and may leave while the agent works.
 */
export async function askForPush(): Promise<void> {
  if (!(await canAskForPush())) return;
  const answer = await Notifications.requestPermissionsAsync({ ios: { allowAlert: true, allowSound: true, allowBadge: true } });
  if (answer.status === "granted") await register();
}

/** A chat as it was opened: the agent's, and the message it was opened at. */
export type OpenChat = { agentId: string; messageId?: string };

/**
 * Opens an agent's chat. The side menu shuts, a sheet over home or over the
 * chat already open closes, and a different agent's chat takes that one's
 * place, so one chat is open at a time. With `messageId`, the chat scrolls to that message and flashes
 * it; each call is a new value, so opening the same message again flashes
 * it again.
 */
export function openChat(agentId: string, messageId?: string): void {
  opened = { agentId, messageId };
  opening.forEach((listener) => listener());
  router.dismissTo(chatOnScreen ? `/chat/${chatOnScreen}` : "/");
  if (!chatOnScreen) router.push(`/chat/${agentId}`);
  else if (agentId !== chatOnScreen) router.replace(`/chat/${agentId}`);
}

/**
 * Goes to Today, the home screen under every chat. The side menu shuts, and
 * the chat open and any sheet over it close.
 */
export function openToday(): void {
  opening.forEach((listener) => listener());
  if (router.canDismiss()) router.dismissTo("/");
}

/** Tells `listener` each time a chat or Today is opened, the one already open included, until the returned call. */
export function onOpenChat(listener: () => void): () => void {
  opening.add(listener);
  return () => opening.delete(listener);
}

function setChatOnScreen(agentId: string | null): void {
  chatOnScreen = agentId;
  if (agentId) {
    chatShown = true;
    void Storage.setItem(computerKey(LAST_CHAT), agentId);
  }
  listeners.forEach((listener) => listener());
}

/** The agent whose chat the person was last in on this phone, or their first. They have one at least. */
export function lastChat(agents: AgentWithLatest[]): string {
  const last = Storage.getItemSync(computerKey(LAST_CHAT));
  return agents.some((agent) => agent.id === last) ? last! : agents[0].id;
}

/**
 * Opens the chat the person was last in on this phone, or their first
 * agent's, when they have agents, no chat has been on screen since the app
 * started, and none is on its way to the screen already, as one a
 * notification's tap opens is. After that, the home screen stays Today, as
 * when the open chat's agent is deleted.
 */
export function openLastChat(agents: AgentWithLatest[]): void {
  if (chatShown || agents.length === 0 || agents.some((agent) => agent.id === opened?.agentId)) return;
  openChat(lastChat(agents));
}

/** How many of the person's messages from agents are unread, as the app's icon counts them: none of a muted agent's, and none of `but`, the agent whose chat is open. */
export function unreadOf(agents: AgentWithLatest[], but?: string): number {
  return agents.reduce((total, agent) => total + (agent.muted || agent.id === but ? 0 : agent.unread), 0);
}

function onChatOnScreen(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The agent whose chat is open on the stack, as the chat list marks it. */
export function useChatOnScreen(): string | null {
  return useSyncExternalStore(onChatOnScreen, () => chatOnScreen);
}

/** The chat opened last, which scrolls to the message it was opened at. */
export function useOpenChat(): OpenChat | null {
  return useSyncExternalStore(onOpenChat, () => opened);
}

/** Marks a chat as the one open on the stack until the returned release runs, and clears its notifications from the phone. */
export function showChatOnScreen(agentId: string): () => void {
  setChatOnScreen(agentId);
  void dismiss((notification) => agentOf(notification) === agentId).catch(() => undefined);
  return () => {
    if (chatOnScreen === agentId) setChatOnScreen(null);
  };
}

/**
 * The app's side of notifications, kept by the home screen: none shows while
 * the app is open, the app's icon carries the number of unread messages, the
 * notifications of a chat read on another device go, whether the app is open
 * or iOS wakes it to say so, the phone's token is kept with the server and
 * sent again on each return to the app, and a tapped notification opens its
 * chat.
 */
export function usePush(): void {
  const unread = unreadOf(useAgents());
  useEffect(() => {
    void Notifications.setBadgeCountAsync(unread).catch(() => undefined);
  }, [unread]);

  useEffect(() => onAgents((agents) => void follow(agents).catch(() => undefined)), []);

  useEffect(() => {
    Notifications.setNotificationHandler({ handleNotification: async () => SILENT });
    void Notifications.registerTaskAsync(READ_ELSEWHERE).catch(() => undefined);
    void Notifications.setNotificationCategoryAsync("ask", ASK_ACTIONS).catch(() => undefined);

    const sync = () => void register().catch(() => undefined);
    sync();
    const active = AppState.addEventListener("change", (next) => next === "active" && sync());

    const open = (response: Notifications.NotificationResponse | null) => {
      const agentId = response && agentOf(response.notification);
      if (!agentId || response.actionIdentifier !== Notifications.DEFAULT_ACTION_IDENTIFIER) return;
      const messageId = response.notification.request.content.data?.message_id;
      Notifications.clearLastNotificationResponse();
      openChat(agentId, typeof messageId === "string" ? messageId : undefined);
    };
    // The tap that opened the app, then every tap after.
    open(Notifications.getLastNotificationResponse());
    const taps = Notifications.addNotificationResponseReceivedListener(open);

    return () => {
      active.remove();
      taps.remove();
    };
  }, []);
}
