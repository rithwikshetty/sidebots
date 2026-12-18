// Talks to the Sidebots server on the computer this phone has paired with.
// For Apple's review that computer is the demo one inside the app, which
// answers the same calls.

import { useSyncExternalStore } from "react";
import { reloadAppAsync } from "expo";
import { CryptoDigestAlgorithm, digestStringAsync, randomUUID } from "expo-crypto";
import { deviceName } from "expo-device";
import * as SecureStore from "expo-secure-store";
import Storage from "expo-sqlite/kv-store";
import { CACHE_KEY, DRAFTS_KEY } from "@client/store";
import type { Paired } from "@server/contract";
import { ApiError, call, readPairingLink, type Behind } from "@client/api";
import { DEMO_HOST, demoFetch, demoFile, demoSheet, isDemo } from "./demo";

export { ApiError, readPairingLink, type Behind } from "@client/api";

const HOST_KEY = "host";
const MACHINE_KEY = "machine";
// Set while the phone waits to pair again after its computer removed it.
const REMOVED_KEY = "removed";
const DEVICE_KEY = "device-key";
// The notification extension reads this one by its name, from the Keychain group it shares with the app. The other extensions resolve the active computer there.
const NOTIFICATION_KEY = "notification-key";
// Readable while the phone is locked, once it has been unlocked since it started, as a notification needs.
const KEYCHAIN = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK };

/** What to update when the computer and this app speak different versions of the contract. */
export const UPDATE: Record<Behind, string> = { computer: "Update Sidebots on your computer", app: "Update Sidebots on this phone" };
// The phone's words for a call that never reached Sidebots.
const WORDS = {
  unreachable: "Can't reach Sidebots. Check that the phone is online.",
  notRunning: "Can't reach Sidebots. The computer is asleep or off, or Sidebots isn't running on it.",
  update: UPDATE,
};

/** A computer that has paired this phone: its address, the key that proves this phone to it, the key that opens its notifications, and its name. */
export type Pairing = { host: string; key: string; notificationKey: string; machine: string };
/** A file on the computer: its address, and the header that lets this phone fetch it. */
export type Remote = { uri: string; headers: Record<string, string> };

export type Computer = { id: string; machine: string; host: string };
const COMPUTERS_KEY = "paired-computers";
const ACTIVE_KEY = "active-computer";
let computers: Computer[] = JSON.parse(Storage.getItemSync(COMPUTERS_KEY) ?? "[]");
let active = Storage.getItemSync(ACTIVE_KEY);

function saveComputer(computer: Pairing, id: string): void {
  const { machine, host } = computer;
  SecureStore.setItem("computer." + id, JSON.stringify(computer), KEYCHAIN);
  computers = [...computers, { id, machine, host }];
  Storage.setItemSync(COMPUTERS_KEY, JSON.stringify(computers));
}

function savedComputer(id: string): Pairing | null {
  const value = SecureStore.getItem("computer." + id);
  return value ? JSON.parse(value) as Pairing : null;
}

function kept(): Pairing | null {
  if (active) return savedComputer(active);
  const host = Storage.getItemSync(HOST_KEY);
  const key = host && SecureStore.getItem(DEVICE_KEY);
  const notificationKey = host && SecureStore.getItem(NOTIFICATION_KEY);
  if (!host || !key || !notificationKey) return null;
  const computer = { host, key, machine: Storage.getItemSync(MACHINE_KEY) ?? host, notificationKey };
  saveComputer(computer, "original");
  Storage.setItemSync(ACTIVE_KEY, active = "original");
  return computer;
}

let pairing = kept();
SecureStore.setItem(ACTIVE_KEY, pairing && pairing.host !== DEMO_HOST ? active! : "", KEYCHAIN);
let switching = false;

export function computerKey(key: string, id = active): string {
  return id && id !== "original" ? id + "." + key : key;
}

export function useComputers() {
  useSyncExternalStore(onPairing, () => computers);
  return { computers, active };
}

export async function addComputer(link: string): Promise<string> {
  const target = readPairingLink(link);
  if (!target) throw new Error("Paste the pairing link from the other computer.");
  const computer = await requestPairing(target);
  const id = randomUUID();
  saveComputer(computer, id);
  listeners.forEach((listener) => listener());
  return id;
}

function activate(id: string, computer: Pairing): void {
  SecureStore.setItem(DEVICE_KEY, computer.key, KEYCHAIN);
  SecureStore.setItem(NOTIFICATION_KEY, computer.notificationKey, KEYCHAIN);
  SecureStore.setItem(ACTIVE_KEY, computer.host === DEMO_HOST ? "" : id, KEYCHAIN);
  Storage.setItemSync(ACTIVE_KEY, id);
  Storage.removeItemSync(REMOVED_KEY);
}

export async function switchComputer(id: string): Promise<void> {
  if (id === active || switching) return;
  const next = computers.some(item => item.id === id) && savedComputer(id);
  if (!next) throw new Error("Pair that computer again.");
  switching = true;
  try {
    if (pairing) {
      const { uri, headers } = remote("/push-token");
      await send(uri, headers.Authorization, { method: "DELETE" }).catch(() => undefined);
    }
    activate(id, next);
    await reloadAppAsync("Switch Sidebots computer");
  } catch (error) {
    switching = false;
    if (active && pairing) activate(active, pairing);
    else {
      Storage.removeItemSync(ACTIVE_KEY);
      SecureStore.setItem(ACTIVE_KEY, "", KEYCHAIN);
      if (removed) Storage.setItemSync(REMOVED_KEY, "yes");
      SecureStore.setItem(NOTIFICATION_KEY, "", KEYCHAIN);
      await SecureStore.deleteItemAsync(DEVICE_KEY);
    }
    throw error;
  }
}

let removed = Storage.getItemSync(REMOVED_KEY) !== null;
let fresh = false;
const listeners = new Set<() => void>();

/** Calls `listener` when the phone pairs with a computer or loses its pairing. Returns a function that stops it. */
export function onPairing(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function isPaired(): boolean {
  return pairing !== null;
}

export function usePaired(): boolean {
  return useSyncExternalStore(onPairing, isPaired);
}

/** The name of the computer this phone has paired with, or null when the phone holds none. */
export function useMachine(): string | null {
  return useSyncExternalStore(onPairing, () => pairing?.machine ?? null);
}

/** Whether the phone lost its pairing because the computer no longer knows it. It stays so, through relaunches, until the phone pairs again. */
export function wasRemoved(): boolean {
  return removed;
}

/**
 * Asks the computer at `host` to pair this phone, with a code the computer
 * made. The code works once. A key still in the Keychain is from a pairing
 * the app lost, as when it is deleted and installed again, since the Keychain
 * outlives the app. The phone sends that key's hash, which is all a computer
 * keeps of a key and lets nobody in, and the computer puts this pairing in
 * that one's place.
 */
export async function requestPairing({ host, code }: { host: string; code: string }): Promise<Pairing> {
  const target = readPairingLink("sidebots://pair?host=" + encodeURIComponent(host) + "&code=" + encodeURIComponent(code));
  if (!target) throw new Error("That isn't a Sidebots pairing code.");
  host = target.host;
  const lost = !computers.length && SecureStore.getItem(DEVICE_KEY);
  const replaces = lost ? await digestStringAsync(CryptoDigestAlgorithm.SHA256, lost) : undefined;
  const paired = await send<Paired>(`https://${host}/pair`, `Pairing ${code}`, { method: "POST", body: { name: deviceName ?? "Phone", replaces } });
  return { ...paired, host };
}

/** Keeps a pairing, from which point every call goes to that computer. The phone is fresh until the person has seen what it paired with. */
export function keepPairing({ host, key, notificationKey, machine }: Pairing): void {
  if (pairing) throw new Error("Use Add computer in Settings.");
  const id = randomUUID();
  saveComputer({ host, key, notificationKey, machine }, id);
  activate(id, { host, key, notificationKey, machine });
  active = id;
  pairing = { host, key, machine, notificationKey };
  removed = false;
  fresh = true;
  listeners.forEach((listener) => listener());
}

/** Whether the phone has just paired, and the person hasn't yet seen what with. It lasts until they have, or until the app next starts. */
export function useFresh(): boolean {
  return useSyncExternalStore(onPairing, () => fresh);
}

/** The person has seen what the phone paired with. */
export function greeted(): void {
  fresh = false;
  listeners.forEach((listener) => listener());
}

function forgetComputer(id: string): void {
  computers = computers.filter((computer) => computer.id !== id);
  Storage.setItemSync(COMPUTERS_KEY, JSON.stringify(computers));
  void SecureStore.deleteItemAsync("computer." + id);
  for (const key of [CACHE_KEY, DRAFTS_KEY]) Storage.removeItemSync(computerKey(key, id));
}

export async function disconnectComputer(id: string, untold = false): Promise<void> {
  if (switching || !computers.some(item => item.id === id)) return;
  if (active === id) return disconnect(untold);
  const computer = !untold && savedComputer(id);
  if (computer) await revoke(computer);
  forgetComputer(id);
  listeners.forEach((listener) => listener());
}

async function revoke(computer: Pairing): Promise<void> {
  try {
    await send("https://" + computer.host + "/device", "Bearer " + computer.key, { method: "DELETE" });
  } catch (failure) {
    if (!(failure instanceof ApiError && failure.status === 401)) throw failure;
  }
}

/**
 * Forgets the computer. `byComputer` says the computer let go of the phone,
 * having answered that it doesn't know it, which the welcome screen then
 * tells the person.
 */
export function unpair(byComputer = true): void {
  if (!pairing || switching) return;
  forgetComputer(active!);
  Storage.removeItemSync(ACTIVE_KEY);
  SecureStore.setItem(ACTIVE_KEY, "", KEYCHAIN);
  Storage.removeItemSync(HOST_KEY);
  Storage.removeItemSync(MACHINE_KEY);
  void SecureStore.deleteItemAsync(DEVICE_KEY);
  SecureStore.setItem(NOTIFICATION_KEY, "", KEYCHAIN);
  if (byComputer) Storage.setItemSync(REMOVED_KEY, "yes");
  pairing = null;
  removed = byComputer;
  active = null;
  listeners.forEach((listener) => listener());
}

/**
 * Disconnects from the computer, as the person asked. The computer forgets
 * the phone first, so it sends it nothing more, and then the phone forgets
 * the computer. It fails, with the phone still paired, when the computer
 * can't be told. `untold` disconnects the phone without telling it.
 */
export async function disconnect(untold = false): Promise<void> {
  if (!pairing) return;
  if (!untold) await revoke(pairing);
  unpair(false);
}

/** Where a path on the computer is, with the header that lets this phone fetch it. */
export function remote(path: string): Remote {
  return { uri: `https://${pairing?.host}${path}`, headers: { Authorization: `Bearer ${pairing?.key}` } };
}

/** An avatar's spritesheet. The demo computer's are in the app's own files. */
export function avatarSheet(avatarId: string): Remote {
  return pairing?.host === DEMO_HOST ? { uri: demoSheet(avatarId), headers: {} } : remote(`/avatars/${avatarId}/spritesheet`);
}

/** A file sent with a message, from its path in the agent's folder. The demo computer's are in the app's own files. */
export function attachment(agentId: string, path: string): Remote {
  return pairing?.host === DEMO_HOST ? { uri: demoFile(path), headers: {} } : remote(`/agents/${agentId}/${path}`);
}

/** Calls the computer this phone has paired with. A `body` is sent as JSON, or as it is when it is a form. It fails when the phone leaves that computer before the answer comes. */
export async function request<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  if (switching) throw new ApiError("Switching computers.", 0);
  if (!pairing) throw new ApiError("This phone isn't paired with a computer.", 0);
  const asked = pairing;
  const { uri, headers } = remote(path);
  try {
    const answer = await send<T>(uri, headers.Authorization, init);
    // An answer from a computer the phone has left since it asked is kept by nobody.
    if (pairing !== asked) throw new ApiError("This phone isn't paired with that computer.", 0);
    return answer;
  } catch (failure) {
    if (failure instanceof ApiError && failure.status === 401 && pairing === asked) unpair();
    throw failure;
  }
}

/** Calls a computer at `url`, or the demo computer when the address is its own. */
function send<T>(url: string, authorization: string, init: { method?: string; body?: unknown }): Promise<T> {
  return call<T>({ ...WORDS, fetch: isDemo(url) ? demoFetch : fetch }, url, { ...init, headers: { Authorization: authorization } });
}
