// What the window may ask of the main process, over IPC: the main process's
// side of `window.desktop`. Every request is answered only for the window's
// own top frame, so a page inside the window can ask for nothing.

import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { type BrowserWindow, type IpcMainEvent, type IpcMainInvokeEvent, Notification, app, dialog, ipcMain, powerMonitor, safeStorage, shell } from "electron";
import { CHANNELS, type BrowserMove, type BrowserState, type Connection, type DictationStatus, type MenuAction, type Notice, type NoticeAnswer, type OpenChat, type Phone, type PhonePairing, type Place, type Startup } from "../bridge.ts";
import type { Browser } from "./browser.ts";
import type { computersAt } from "./computers.ts";
import type { Watch } from "./connection.ts";
import { dictation } from "./dictation.ts";
import type { Host, Status } from "./host.ts";
import { isDocument, isWeb } from "./links.ts";
import { attachmentAddress, attachmentName } from "./protocol.ts";
import { editedName, textFormat } from "../../../client/documents.ts";
import { MAX_BYTES } from "../../../client/files.ts";
import { signInReply, signInState } from "../../../server/src/contract.ts";
import { session } from "./signIn.ts";
import { show } from "./window.ts";

// How long the computer goes unused before its person counts as away from it, in seconds, and how often the main process looks, in milliseconds.
const AWAY_AFTER_SECONDS = 2 * 60;
const LOOK_MS = 1_000;

// The buttons on an ask's notification, in order.
const ANSWERS = ["Allow", "Don't allow"];

/** A device as the server's `devices --json` command lists it. */
type Device = { remote?: boolean; id: string; name: string; kind: "phone" | "desktop"; paired_at: number };

/** Tells the window something on a channel. */
export function tell(window: BrowserWindow, channel: string, value?: boolean | BrowserState | Connection | OpenChat | NoticeAnswer | MenuAction | DictationStatus): void {
  if (!window.isDestroyed()) window.webContents.send(channel, value);
}

/**
 * Answers the window. `key` is the app's key to the server, `fetch` reaches
 * the server, and `userData` is the app's own folder, where a file the person
 * opens is put first. `welcome` says the app was opened as setup ended for
 * someone new.
 */
export function answerWindow({ window, host, computers, watch, browser, key, fetch, userData, welcome }: {
  window: BrowserWindow;
  host: Host;
  computers: ReturnType<typeof computersAt>;
  watch: Watch;
  browser: Browser;
  key: () => string | undefined;
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  userData: string;
  welcome: boolean;
}): void {
  const fromWindow = (event: IpcMainEvent | IpcMainInvokeEvent) => !window.isDestroyed() && event.senderFrame === window.webContents.mainFrame;
  /** Answers a request on a channel, which fails for anything but the window's own top frame. */
  const answer = (channel: string, respond: (...values: unknown[]) => unknown) =>
    ipcMain.handle(channel, (event, ...values) => {
      if (!fromWindow(event)) throw new Error("Only the Sidebots window may ask that.");
      return respond(...values);
    });
  /** Hears what the window sends on a channel without waiting for an answer. */
  const hear = (channel: string, heard: (value: unknown) => void) => ipcMain.on(channel, (event, value) => void (fromWindow(event) && heard(value)));

  ipcMain.on(CHANNELS.readStartup, (event) => {
    event.returnValue = fromWindow(event) ? ({ version: app.getVersion(), fullScreen: window.isFullScreen(), welcome } satisfies Startup) : null;
  });
  window.on("enter-full-screen", () => tell(window, CHANNELS.changeFullScreen, true));
  window.on("leave-full-screen", () => tell(window, CHANNELS.changeFullScreen, false));
  window.on("close", () => {
    dictation.cancel();
    tell(window, CHANNELS.closeWindow);
  });

  // The person is at the computer while its screen is unlocked and they have used it lately. A chat they left open in front isn't one they are looking at, so the window hears when they leave and when they come back.
  let present = true;
  const looks = setInterval(() => {
    const state = powerMonitor.getSystemIdleState(AWAY_AFTER_SECONDS);
    const now = state !== "idle" && state !== "locked";
    if (now !== present) tell(window, CHANNELS.changePresent, (present = now));
  }, LOOK_MS);
  window.on("closed", () => clearInterval(looks));

  answer(CHANNELS.readConnection, () => watch.connection());
  answer(CHANNELS.retryConnection, () => watch.retry());
  answer(CHANNELS.openSetup, async () => {
    if (!(await host.openSetup())) throw new Error("Set Sidebots up from its menu bar app on this computer.");
  });

  answer(CHANNELS.computers, async () => computers.list(await host.name()));
  answer(CHANNELS.addComputer, async (link) => {
    const id = await computers.add(String(link), await host.name(), safeStorage, globalThis.fetch);
    if (computers.restarting) {
      app.relaunch();
      app.quit();
    }
    return id;
  });
  answer(CHANNELS.removeComputer, (id, untold) => computers.remove(String(id), safeStorage, globalThis.fetch, untold === true));
  answer(CHANNELS.switchComputer, (id) => {
    computers.select(String(id));
    app.relaunch();
    app.quit();
  });
  const localOnly = () => {
    if (computers.active) throw new Error("Switch to this Mac to manage its phones.");
  };
  answer(CHANNELS.listPhones, async (): Promise<Phone[]> => {
    localOnly();
    const devices = JSON.parse(await host.command(["devices", "--json"])) as Device[];
    return devices.filter((device) => device.kind === "phone" || device.remote).map(({ id, name, paired_at, remote }) => ({ id, name, pairedAt: paired_at, remote }));
  });
  answer(CHANNELS.pairPhone, async (): Promise<PhonePairing> => {
    localOnly();
    const status = JSON.parse(await host.command(["status", "--json"])) as Status;
    // A computer gets the address phones reach it at from the relay, once it is online. The server can't make a link before then.
    if (!status.address) throw new Error("This computer is still getting ready for phones. It needs an internet connection.");
    const { link, expires_at } = JSON.parse(await host.command(["pair", status.people[0]?.name ?? "", "--json"])) as { link: string; expires_at: number };
    return { link, expiresAt: expires_at };
  });
  answer(CHANNELS.removePhone, async (id) => {
    localOnly();
    await host.command(["remove-device", String(id)]);
  });

  answer(CHANNELS.dictate, (note) => dictation.start(note === true, (status) => tell(window, CHANNELS.dictationStatus, status)));
  hear(CHANNELS.stopDictation, dictation.stop);
  hear(CHANNELS.cancelDictation, dictation.cancel);
  window.on("hide", dictation.cancel);
  window.on("minimize", dictation.cancel);
  window.webContents.on("render-process-gone", dictation.cancel);
  window.webContents.on("destroyed", dictation.cancel);

  answer(CHANNELS.readBrowser, () => browser.state());
  answer(CHANNELS.moveBrowser, (move) => browser.move(move as BrowserMove));
  hear(CHANNELS.placeBrowser, (place) => browser.place(place as Place | null));

  hear(CHANNELS.cancelSignIn, () => session.cancel());
  window.on("closed", () => session.cancel());
  window.webContents.on("did-start-navigation", (event) => {
    if (event.isMainFrame && !event.isSameDocument) {
      session.cancel();
      dictation.cancel();
      browser.place(null);
    }
  });
  answer(CHANNELS.signIn, async (url, redirect) => {
    if (typeof url !== "string" || typeof redirect !== "string") throw new Error("Invalid sign-in page.");
    const state = signInState({ url, redirect });
    const address = await new Promise<string | null>((resolve) => session.start(url, redirect.split(":")[0], resolve));
    if (!window.isDestroyed()) show(window);
    if (address === "") throw new Error("Your Mac couldn't open the sign-in window. Try again.");
    if (address !== null) signInReply(address, redirect, state);
    return address;
  });
  answer(CHANNELS.openExternal, async (url) => {
    if (typeof url === "string" && isWeb(url)) await shell.openExternal(url);
  });

  /** Reads a file an agent sent from the server: its own name, the folder of the agent's and the attachment's that is its alone, and what it holds. */
  const target = computers.active ? new URL("https://" + computers.active.host) : host.port;
  const attachment = async (agentId: unknown, path: unknown): Promise<{ name: string; folder: string; bytes: Uint8Array }> => {
    const address = typeof agentId === "string" && typeof path === "string" ? attachmentAddress(target, agentId, path) : undefined;
    const read = address ? await fetch(address, { headers: { Authorization: `Bearer ${key()}` } }).catch(() => undefined) : undefined;
    if (!read?.ok) throw new Error("Sidebots couldn't read that file.");
    return { name: attachmentName(path as string)!, folder: join(agentId as string, basename(path as string)), bytes: new Uint8Array(await read.arrayBuffer()) };
  };
  // Files the person opens are put here for the system's apps to read. They go when the app next starts.
  const opened = join(userData, "opened");
  rmSync(opened, { recursive: true, force: true });
  // A document opens in the system's own app for it. Any other file an agent sent could run something, so it is shown in its folder, and the person decides.
  answer(CHANNELS.openFile, async (agentId, path) => {
    const { name, folder, bytes } = await attachment(agentId, path);
    const file = join(opened, folder, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, bytes);
    if (!isDocument(name)) return shell.showItemInFolder(file);
    const failed = await shell.openPath(file);
    if (failed) throw new Error(`This computer has no app that opens ${name}.`);
  });
  /** The person's edited copy of a text file an agent sent: the copy's own name, and the text as UTF-8. */
  const editedCopy = (agentId: unknown, path: unknown, edited: unknown): { name: string; bytes: Uint8Array } => {
    const name = typeof agentId === "string" && typeof path === "string" && attachmentAddress(target, agentId, path) ? attachmentName(path) : undefined;
    const bytes = typeof edited === "string" ? Buffer.from(edited, "utf8") : undefined;
    if (!name || !textFormat(name) || !bytes || bytes.length > MAX_BYTES) throw new Error("That copy can't be saved.");
    return { name: editedName(name), bytes };
  };
  answer(CHANNELS.saveFile, async (agentId, path, edited) => {
    const { name, bytes } = edited === undefined ? await attachment(agentId, path) : editedCopy(agentId, path, edited);
    const { filePath } = await dialog.showSaveDialog(window, { defaultPath: join(app.getPath("downloads"), name) });
    if (!filePath) return false;
    writeFileSync(filePath, bytes);
    return true;
  });
  answer(CHANNELS.chooseFolder, async () => {
    if (computers.active) throw new Error("Enter the path on " + computers.active.machine + ".");
    const { filePaths } = await dialog.showOpenDialog(window, { properties: ["openDirectory", "createDirectory"], buttonLabel: "Choose" });
    return filePaths[0] ?? null;
  });

  // A notification is kept until it goes, since one nothing holds can't be clicked, with the agent it is about.
  const shown = new Map<Notification, string>();
  hear(CHANNELS.showNotice, (value) => {
    const { title, body, agentId, messageId, answerable } = value as Notice;
    if (!Notification.isSupported() || typeof title !== "string" || typeof body !== "string") return;
    const notification = new Notification({ title, body, ...(answerable === true ? { actions: ANSWERS.map((text) => ({ type: "button" as const, text })) } : {}) });
    const open = () => {
      shown.delete(notification);
      show(window);
      tell(window, CHANNELS.openChat, { agentId, messageId });
    };
    shown.set(notification, agentId);
    notification.on("close", () => shown.delete(notification));
    notification.on("click", open);
    // A notification on a locked screen can be reached by anyone, so an answer given there opens the chat instead.
    notification.on("action", ({ actionIndex }) => {
      if (!ANSWERS[actionIndex] || powerMonitor.getSystemIdleState(AWAY_AFTER_SECONDS) === "locked") return open();
      shown.delete(notification);
      tell(window, CHANNELS.answerNotice, { agentId, messageId, allow: ANSWERS[actionIndex] === "Allow" });
    });
    notification.show();
  });
  hear(CHANNELS.clearNotices, (unread) => {
    const keep = new Set(unread as string[]);
    for (const [notification, about] of shown) {
      if (keep.has(about)) continue;
      shown.delete(notification);
      notification.close();
    }
  });
  hear(CHANNELS.setBadge, (count) => void app.setBadgeCount(Number(count) || 0));
}
