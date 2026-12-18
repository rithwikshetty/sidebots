// What starts a job from outside Sidebots: files added to a folder on this
// computer, and calls to a job's webhook. Anyone may have written what comes
// this way, so it is sized, checked and named here before a job has it.

import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, readdir, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve, sep } from "node:path";
import { webhookFilter } from "./contract.ts";
import type { JobEvent, Upload } from "./store.ts";

/** The largest body a webhook takes. */
export const CALL_BYTES = 64 * 1024;
const FOLDER_FILES = 2000;
// What a browser or a copy under way calls a file it hasn't finished.
const UNFINISHED = /\.(?:download|crdownload|part|partial|tmp)$/i;
// The headers senders name a delivery in, which stays the same as they send it again.
const DELIVERY_HEADERS = ["idempotency-key", "webhook-id", "svix-id", "x-github-delivery"];

/** A folder's path in full, from one that may start at the home folder with `~`. */
export const fullPath = (path: string) => resolve(path.replace(/^~(?=\/|$)/, homedir()));

const fileKey = (name: string, { size, mtimeMs }: { size: number; mtimeMs: number }) => `${name}:${size}:${mtimeMs}`;

function folderFailure(error: unknown): Error {
  const code = (error as NodeJS.ErrnoException).code;
  if (code === "ENOENT") return new Error("That folder isn't on this computer.");
  if (code === "ENOTDIR") return new Error("That is a file. Pick a folder.");
  if (code === "EPERM" || code === "EACCES") return new Error("Sidebots can't open that folder. Allow it in System Settings, under Privacy & Security, Files and Folders.");
  return error instanceof Error ? error : new Error(String(error));
}

/** The folder as it really is on the disk, once it is known to be none of Sidebots' own in `home`, which holds every person's agents. */
async function watched(path: string, home: string): Promise<string> {
  const [folder, own] = await Promise.all([realpath(path), realpath(home)]);
  if (folder === own || folder.startsWith(own + sep)) throw new Error("Sidebots keeps its own files there. Pick another folder.");
  return folder;
}

/**
 * The files in a folder, each by a key that changes when the file does. It
 * leaves out folders, links, hidden files, empty ones and downloads that
 * haven't finished. It fails in words for the person.
 */
export async function folderFiles(path: string, home: string): Promise<JobEvent[]> {
  try {
    const folder = await watched(path, home);
    const names = (await readdir(folder, { withFileTypes: true })).filter((entry) => entry.isFile() && !entry.name.startsWith(".") && !UNFINISHED.test(entry.name)).map((entry) => entry.name);
    if (names.length > FOLDER_FILES) throw new Error(`That folder has more than ${FOLDER_FILES.toLocaleString("en")} files. Pick one kept for this job.`);
    const files = await Promise.all(names.sort().map(async (name) => {
      const file = await lstat(join(folder, name)).catch(() => undefined);
      return file?.isFile() && file.size ? [{ key: fileKey(name, file), body: name, size: file.size }] : [];
    }));
    return files.flat();
  } catch (error) {
    throw folderFailure(error);
  }
}

/** Reads a file that was found in a folder, if it is still there as it was. A file of more than `room` bytes is never read, and is answered as too big. */
export async function readDropped(path: string, home: string, { key, body: name }: JobEvent, room: number): Promise<Upload | "too big" | undefined> {
  try {
    await using file = await open(join(await watched(path, home), name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const now = await file.stat();
    if (!now.isFile() || fileKey(name, now) !== key) return undefined;
    return now.size > room ? "too big" : { name, bytes: await file.readFile() };
  } catch {
    return undefined;
  }
}

/** The key a webhook's sender gave: as `Bearer <key>`, or as the password of a sender that signs in with a name and a password. */
export function senderKey(authorization = ""): string | undefined {
  const [, scheme = "", value = ""] = /^(Bearer|Basic) +(\S+)$/i.exec(authorization) ?? [];
  if (scheme.toLowerCase() !== "basic") return value || undefined;
  const pair = Buffer.from(value, "base64").toString();
  return pair.slice(pair.indexOf(":") + 1) || undefined;
}

/** The value at a path in a call's body, as `data.status`, in words, or nothing when no plain value is there. */
function valueAt(body: unknown, path: string): string | undefined {
  let value = body;
  for (const name of path.split(".")) {
    if (!value || typeof value !== "object" || !Object.hasOwn(value, name)) return undefined;
    value = (value as Record<string, unknown>)[name];
  }
  return value !== null && typeof value === "object" ? undefined : String(value);
}

/**
 * Reads a call to a webhook. Answers with what the job is given, `filtered`
 * when the job's filter leaves the call out, or `unreadable` for a body that
 * isn't text. `named` says the sender named the delivery, so a repeat of it
 * is known however much later it comes. Without a name, a repeat is a call
 * with the same body.
 */
export function readCall(filter: string | undefined, header: (name: string) => string | undefined, bytes: Uint8Array): { event: JobEvent; named: boolean } | "filtered" | "unreadable" {
  let body: string;
  try {
    body = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return "unreadable";
  }
  if (body.includes("\0")) return "unreadable";
  const wanted = webhookFilter(filter ?? "") ?? [];
  if (wanted.length) {
    let fields: unknown;
    if (header("content-type")?.startsWith("application/x-www-form-urlencoded")) fields = Object.fromEntries(new URLSearchParams(body));
    else {
      try {
        fields = JSON.parse(body);
      } catch {
        return "filtered";
      }
    }
    if (!wanted.every(([path, value]) => valueAt(fields, path) === value)) return "filtered";
  }
  const delivery = DELIVERY_HEADERS.map(header).find(Boolean);
  const key = createHash("sha256").update(delivery ? `delivery ${delivery}` : `body ${body}`).digest("hex");
  return { event: { key, body, size: body.length }, named: delivery !== undefined };
}
