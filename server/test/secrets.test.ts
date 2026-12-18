import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { keychainKey } from "../src/secrets.ts";
import { openStore } from "../src/store.ts";

/** A Keychain in memory that answers as macOS's `security` does, and keeps how it was called. */
function keychain() {
  const items = new Map<string, string>();
  const calls: { args: string[]; input?: string }[] = [];
  const state = { locked: false };
  const security = (args: string[], input?: string) => {
    calls.push({ args, input });
    if (state.locked) return { status: 36, stdout: "" };
    if (args[0] === "-i") {
      const [, account, key] = /^add-generic-password -a (\S+) -s Sidebots -w (\S+)\n$/.exec(input ?? "")!;
      if (!items.has(account)) items.set(account, key);
      return { status: 0, stdout: "" };
    }
    const found = items.get(args[2]);
    return found ? { status: 0, stdout: `${found}\n` } : { status: 44, stdout: "" };
  };
  return { items, calls, state, security };
}
const folder = () => mkdtempSync(join(tmpdir(), "sidebots-secrets-"));
const FILES = ["api-keys.json", "connections.json", "mcp-servers.json", "machine.json"];

test("on a Mac the files that sign people in are sealed, those saved before among them, with a key that no command line shows", () => {
  const home = folder();
  const { calls, items, security } = keychain();
  const plain = openStore(home);
  const { id } = plain.addPerson({ name: "Alex", provider: "claude", configDir: "/config/alex" });
  plain.setApiKey(id, "claude", "sk-ant-secret");
  plain.setConnection(id, "gmail", { account: "alex@example.com", token: "lasting-secret" });
  plain.setServer(id, { id: "mcp-one", name: "One", url: "https://mcp.example.com/mcp?key=in-address", open: true });
  plain.setMachine({ privateKey: "relay-secret", tunnelToken: "tunnel-secret" });
  plain.close();

  const store = openStore(home, keychainKey(home, security));
  store.secureSecrets();
  for (const name of FILES) {
    const saved = readFileSync(join(home, name), "utf8");
    assert.doesNotMatch(saved, /secret|in-address|alex@|mcp-one/);
    assert.equal(statSync(join(home, name)).mode & 0o777, 0o600);
  }
  assert.deepEqual([store.apiKey(id, "claude"), store.connection(id, "gmail")?.token, store.servers(id)[0].name], ["sk-ant-secret", "lasting-secret", "One"]);
  const [key] = items.values();
  assert.ok(calls.every(({ args }) => !args.join(" ").includes(key)));
  store.close();

  // Another process, as a command in a terminal is, opens them with the same key, and what it saves is sealed too.
  const other = openStore(home, keychainKey(home, security));
  assert.deepEqual(other.machine(), { privateKey: "relay-secret", tunnelToken: "tunnel-secret" });
  other.setApiKey(id, "voice", "voice-secret");
  assert.deepEqual([other.apiKey(id, "voice"), items.size], ["voice-secret", 1]);
  assert.doesNotMatch(readFileSync(join(home, "api-keys.json"), "utf8"), /secret/);
  other.secureSecrets(false);
  other.close();
  const restored = openStore(home);
  assert.equal(restored.machine()?.tunnelToken, "tunnel-secret");
  assert.equal(restored.apiKey(id, "voice"), "voice-secret");
  assert.equal(restored.connection(id, "gmail")?.token, "lasting-secret");
  assert.equal(restored.servers(id)[0].name, "One");
  for (const name of FILES) assert.equal(statSync(join(home, name)).mode & 0o777, 0o600);
  restored.close();
});

test("a Keychain that is locked or has lost the key fails in words, and changes nothing that is saved", () => {
  const home = folder();
  const chain = keychain();
  const store = openStore(home, keychainKey(home, chain.security));
  const { id } = store.addPerson({ name: "Alex", provider: "claude", configDir: "/config/alex" });
  // A home with nothing to seal never asks the Keychain.
  store.secureSecrets();
  assert.equal(chain.calls.length, 0);
  chain.state.locked = true;
  assert.throws(() => store.setApiKey(id, "claude", "sk-ant-secret"), /Unlock the login keychain/);
  assert.equal(store.apiKey(id, "claude"), undefined);
  chain.state.locked = false;
  store.setApiKey(id, "claude", "sk-ant-secret");
  store.close();

  const saved = readFileSync(join(home, "api-keys.json"), "utf8");
  const lost = openStore(home, keychainKey(home, keychain().security));
  assert.throws(() => lost.secureSecrets(), /isn't in your Mac's Keychain/);
  lost.close();
  // A server started without the Keychain says the file is sealed, and doesn't take it for an empty one.
  const off = openStore(home);
  assert.throws(() => off.setApiKey(id, "voice", "voice"), /SIDEBOTS_KEYCHAIN=off/);
  off.close();
  assert.equal(readFileSync(join(home, "api-keys.json"), "utf8"), saved);

  // A file put in another's place doesn't open.
  writeFileSync(join(home, "connections.json"), saved);
  const swapped = openStore(home, keychainKey(home, chain.security));
  assert.throws(() => swapped.connection(id, "gmail"), /doesn't open connections\.json/);
  swapped.close();
});

test("without a Keychain, as on Linux, the files are plain and only the server's account reads them", () => {
  const home = folder();
  const store = openStore(home);
  const { id } = store.addPerson({ name: "Alex", provider: "claude", configDir: "/config/alex" });
  store.setApiKey(id, "claude", "sk-ant-secret");
  store.secureSecrets();
  assert.deepEqual(JSON.parse(readFileSync(join(home, "api-keys.json"), "utf8")), { [id]: { claude: "sk-ant-secret" } });
  assert.equal(statSync(join(home, "api-keys.json")).mode & 0o777, 0o600);
  store.close();
});
