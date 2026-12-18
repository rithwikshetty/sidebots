// The files that hold what signs people in: their API keys, and their
// connections with the tokens for them. On a Mac each is sealed with a key
// that is kept in the person's login Keychain, so neither the files nor a
// backup of them give anything away. Elsewhere, as on a Linux server with no
// Keychain, each is a file only the server's account can read.

import { spawnSync } from "node:child_process";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

/** A file's contents sealed with AES-256-GCM, each part in base64. */
type Sealed = { sealed: 1; iv: string; tag: string; data: string };
const isSealed = (saved: object): saved is Sealed => "sealed" in saved;

/** Gives the key the files are sealed with. With `make`, it makes one when there is none yet. */
export type Key = (make: boolean) => Buffer;

/** Runs macOS's `security` with arguments or with a command on its input, and answers its exit status and what it printed. */
type Security = (args: string[], input?: string) => { status: number | null; stdout: string };
const runSecurity: Security = (args, input) => spawnSync("/usr/bin/security", args, { input, encoding: "utf8", timeout: 60_000 });

const SERVICE = "Sidebots";
const NOT_FOUND = 44;

/** The key for a data folder, which the login Keychain holds. It is asked for once, and kept in memory after. */
export function keychainKey(home: string, security: Security = runSecurity): Key {
  const account = createHash("sha256").update(resolve(home)).digest("hex").slice(0, 16);
  let held: Buffer | undefined;
  const find = () => {
    const { status, stdout } = security(["find-generic-password", "-a", account, "-s", SERVICE, "-w"]);
    if (status === NOT_FOUND) return undefined;
    if (status !== 0 || !/^[0-9a-f]{64}$/.test(stdout.trim())) {
      throw new Error("Sidebots couldn't open your Mac's Keychain, which keeps its API keys and sign-ins safe. Unlock the login keychain and try again. On a Mac nobody logs in to, start the server with SIDEBOTS_KEYCHAIN=off.");
    }
    return Buffer.from(stdout.trim(), "hex");
  };
  return (make) => {
    held ??= find();
    if (!held && make) {
      // The command goes in on its input, since any process can read another's arguments. Adding fails when another Sidebots process has just made the key, so the one the Keychain has is the one used.
      security(["-i"], `add-generic-password -a ${account} -s ${SERVICE} -w ${randomBytes(32).toString("hex")}\n`);
      held = find();
    }
    if (!held) throw new Error("The key to Sidebots' saved API keys and sign-ins isn't in your Mac's Keychain. Restore the login keychain, or delete api-keys.json, connections.json and mcp-servers.json from Sidebots' data folder and sign in again.");
    return held;
  };
}

/** Writes a file only this account can read. It is swapped in whole, since the server reads it for a turn that may start while it is being saved. */
export function swapIn(path: string, contents: unknown): void {
  const written = `${path}.new`;
  writeFileSync(written, JSON.stringify(contents), { mode: 0o600 });
  renameSync(written, path);
}

/** A file of secrets in a data folder, sealed when there is a `key`. */
export function secretFile<Contents extends object>(home: string, name: string, key?: Key) {
  const path = join(home, name);
  const saved = (): object => (existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as object) : {});
  const open = (contents: object): Contents => {
    if (!isSealed(contents)) return contents as Contents;
    if (!key) throw new Error(`${name} is sealed with a key in a Mac's Keychain. Start Sidebots there, without SIDEBOTS_KEYCHAIN=off.`);
    const opener = createDecipheriv("aes-256-gcm", key(false), Buffer.from(contents.iv, "base64"), { authTagLength: 16 });
    opener.setAAD(Buffer.from(name)).setAuthTag(Buffer.from(contents.tag, "base64"));
    try {
      return JSON.parse(Buffer.concat([opener.update(contents.data, "base64"), opener.final()]).toString()) as Contents;
    } catch {
      throw new Error(`The key in your Mac's Keychain doesn't open ${name}. Restore the login keychain, or delete the file from Sidebots' data folder and sign in again.`);
    }
  };
  const write = (contents: Contents): void => {
    if (!key) return swapIn(path, contents);
    const iv = randomBytes(12);
    const sealer = createCipheriv("aes-256-gcm", key(true), iv).setAAD(Buffer.from(name));
    const data = Buffer.concat([sealer.update(JSON.stringify(contents)), sealer.final()]).toString("base64");
    swapIn(path, { sealed: 1, iv: iv.toString("base64"), tag: sealer.getAuthTag().toString("base64"), data } satisfies Sealed);
  };
  return {
    read: (): Contents => open(saved()),
    write,
    /** Seals a file that was saved without a key, and has the key in hand for one that is sealed. */
    secure(): void {
      if (!key || !existsSync(path)) return;
      const contents = saved();
      if (isSealed(contents)) open(contents);
      else write(contents as Contents);
    },
  };
}
