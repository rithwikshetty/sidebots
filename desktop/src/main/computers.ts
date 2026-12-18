import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readPairingLink } from "../../../client/api.ts";
import { CONTRACT_HEADER, CONTRACT_VERSION, type Paired } from "../../../server/src/contract.ts";
import type { Computer } from "../bridge.ts";
import { sameContract } from "./pairing.ts";

type Vault = {
  isEncryptionAvailable(): boolean;
  encryptString(value: string): Buffer;
  decryptString(value: Buffer): string;
};
type Saved = { id: string; machine: string; host: string; sealed: string };
type Directory = { selected: string; computers: Saved[]; retired?: string };
const validId = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;

export function computersAt(folder: string) {
  const file = join(folder, "computers.json");
  const directory: Directory = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : { selected: "local", computers: [] };
  const active = directory.computers.find((item) => item.id === directory.selected);
  if (active && !validId.test(active.id)) throw new Error("Invalid computer id.");
  const save = (next: Directory) => {
    writeFileSync(file + ".new", JSON.stringify(next), { mode: 0o600 });
    renameSync(file + ".new", file);
    Object.assign(directory, next);
  };
  const retire = (id: string) => {
    if (validId.test(id) && !directory.computers.some(item => item.id === id)) {
      rmSync(join(folder, "computers", id), { recursive: true, force: true });
    }
  };
  if (directory.retired) {
    retire(directory.retired);
    save({ ...directory, retired: undefined });
  }
  const list = (name: string): Computer[] => [
    { id: "local", machine: name, host: null, active: !active },
    ...directory.computers.map(({ id, machine, host }) => ({ id, machine, host, active: active?.id === id })),
  ];
  function unlock(item: Saved, vault: Vault): string {
    const { host, key, id } = JSON.parse(vault.decryptString(Buffer.from(item.sealed, "base64")));
    if (host !== item.host || id !== item.id || !key) throw new Error("Pair this computer again.");
    return key;
  }
  return {
    active,
    get restarting() { return !!directory.retired; },
    list,
    key: (vault: Vault) => active && unlock(active, vault),
    async add(link: string, name: string, vault: Vault, send: typeof fetch) {
      const target = readPairingLink(link);
      if (!target) throw new Error("Paste the pairing link from the other computer.");
      if (!vault.isEncryptionAvailable()) throw new Error("Unlock the keychain before pairing.");
      const { host, code } = target;
      const previous = directory.computers.find((item) => item.host === host);
      let replaces: string | undefined;
      if (previous) {
        try {
          replaces = createHash("sha256").update(unlock(previous, vault)).digest("hex");
        } catch {
          throw new Error("Remove the saved computer first. Its key could not be unlocked.");
        }
      }
      const reply = await send("https://" + host + "/pair", {
        method: "POST", redirect: "error", credentials: "omit", signal: AbortSignal.timeout(10000),
        headers: { Authorization: "Pairing " + code, [CONTRACT_HEADER]: String(CONTRACT_VERSION), "Content-Type": "application/json" },
        body: JSON.stringify({ name, kind: "desktop", replaces }),
      }).catch(() => { throw new Error("Can't reach " + host + ". Check that Sidebots is running there."); });
      sameContract(reply);
      const paired = await reply.json() as Partial<Paired> & { error?: string };
      if (!reply.ok || !paired.key || typeof paired.machine !== "string") throw new Error(paired.error || "Pairing failed.");
      const id = randomUUID();
      const sealed = vault.encryptString(JSON.stringify({ id, host, key: paired.key })).toString("base64");
      const remaining = directory.computers.filter((item) => item !== previous);
      const replacingActive = previous && previous.id === active?.id;
      save({ selected: replacingActive ? id : directory.selected, retired: replacingActive ? previous.id : undefined, computers: [...remaining, { id, host, machine: paired.machine, sealed }] });
      if (previous && !replacingActive) retire(previous.id);
      return id;
    },
    select(id: string) {
      if (id !== "local" && !directory.computers.some((item) => item.id === id)) throw new Error("Unknown computer.");
      save({ ...directory, selected: id });
    },
    async remove(id: string, vault: Vault, send: typeof fetch, untold = false) {
      const item = directory.computers.find((item) => item.id === id);
      if (!item || item.id === active?.id) throw new Error("Switch to another computer first.");
      if (!untold) {
        const reply = await send("https://" + item.host + "/device", {
          method: "DELETE", redirect: "error", credentials: "omit", signal: AbortSignal.timeout(10000),
          headers: { Authorization: "Bearer " + unlock(item, vault), [CONTRACT_HEADER]: String(CONTRACT_VERSION) },
        }).catch(() => undefined);
        if (!reply?.ok && reply?.status !== 401) throw new Error("Couldn't disconnect from " + item.machine + ".");
      }
      save({ ...directory, computers: directory.computers.filter((entry) => entry.id !== id) });
      retire(id);
    },
  };
}
