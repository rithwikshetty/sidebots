import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFile, execFileSync, spawn } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { CONTRACT_HEADER, CONTRACT_VERSION } from "../src/contract.ts";
import { openStore } from "../src/store.ts";

const MAIN = fileURLToPath(new URL("../src/main.ts", import.meta.url));

/** Resolves to whether `done` came to hold within five seconds. */
async function within5s(done: () => boolean): Promise<boolean> {
  for (let waited = 0; !done() && waited < 5_000; waited += 50) await wait(50);
  return done();
}

/** Listens on a port of the system's choosing, on this machine only. */
async function listen(): Promise<{ port: number; listener: Server }> {
  const listener = createServer().listen(0, "127.0.0.1");
  await once(listener, "listening");
  return { port: (listener.address() as { port: number }).port, listener };
}

/**
 * Starts the server on `port`, in a home whose machine has a tunnel, with a
 * `cloudflared` that runs until it is stopped and a relay nothing answers at.
 * `tunnelRuns` says whether that `cloudflared` runs, and `exit` resolves to the
 * code and signal the server ended with, or nothing when it still runs.
 */
function startServer(t: TestContext, port: number, args: string[] = []) {
  const home = mkdtempSync(join(tmpdir(), "sidebots-main-test-"));
  const store = openStore(home);
  store.setMachine({ privateKey: generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }).toString(), id: "abc", address: "abc.sidebots.app", tunnelToken: "token" });
  store.close();
  const cloudflared = join(home, "cloudflared");
  writeFileSync(cloudflared, "#!/bin/sh\nwhile :; do sleep 1; done\n", { mode: 0o755 });
  const child = spawn(process.execPath, [MAIN, ...args], {
    env: { ...process.env, SIDEBOTS_HOME: home, SIDEBOTS_KEYCHAIN: "off", PORT: String(port), SIDEBOTS_RELAY: "http://127.0.0.1:1", SIDEBOTS_CLOUDFLARED: cloudflared },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let printed = "";
  child.stdout.on("data", (chunk) => (printed += chunk));
  child.stderr.on("data", (chunk) => (printed += chunk));
  let ended: [number | null, NodeJS.Signals | null] | undefined;
  child.once("exit", (code, signal) => (ended = [code, signal]));
  const exit = async () => ((await within5s(() => ended !== undefined)) ? ended : undefined);
  // The shell that runs it has its path in its command line.
  const tunnelRuns = () => succeeds("/usr/bin/pgrep", ["-f", cloudflared]);
  t.after(() => {
    child.kill("SIGKILL");
    succeeds("/usr/bin/pkill", ["-KILL", "-f", cloudflared]);
  });
  return { child, tunnelRuns, exit, printed: () => printed };
}

/** Whether a program ran and ended well, which `pgrep` and `pkill` do when a process matched. */
function succeeds(program: string, args: string[]): boolean {
  try {
    execFileSync(program, args, { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

test("a server that stops with an error stops its cloudflared", async (t) => {
  // The port is taken, as it is while another Sidebots server runs on the machine.
  const { port, listener } = await listen();
  t.after(() => listener.close());
  const server = startServer(t, port);
  assert.deepEqual(await server.exit(), [1, null], server.printed());
  assert.ok(await within5s(() => !server.tunnelRuns()), "cloudflared still runs after its server stopped");
});

test("a server started with its parent stops, and stops its cloudflared, when its input ends", async (t) => {
  const { port, listener } = await listen();
  await new Promise((resolve) => listener.close(resolve));
  const server = startServer(t, port, ["--with-parent"]);
  assert.ok(await within5s(() => server.printed().includes("Sidebots is listening")), server.printed());
  assert.ok(server.tunnelRuns(), server.printed());
  // The pipe closes, as it does when the Mac app ends however it ends.
  server.child.stdin.end();
  assert.deepEqual(await server.exit(), [0, null], server.printed());
  assert.ok(await within5s(() => !server.tunnelRuns()), "cloudflared still runs after its server stopped");
});

test("status --json reads the server without asking at the machine's address", async (t) => {
  // A server answers on the port, as one already running does.
  const local = createHttpServer((_, response) => response.writeHead(204, { [CONTRACT_HEADER]: "1" }).end()).listen(0, "127.0.0.1");
  await once(local, "listening");
  // The address takes the request and never answers, as a network that swallows it does.
  const { port: silent, listener } = await listen();
  let asked = 0;
  listener.on("connection", () => asked++);
  t.after(() => {
    local.close();
    listener.close();
  });
  const home = mkdtempSync(join(tmpdir(), "sidebots-main-test-"));
  const store = openStore(home);
  store.setMachine({ privateKey: generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }).toString(), id: "abc", address: `127.0.0.1:${silent}`, tunnelToken: "token" });
  store.close();
  const { stdout } = await promisify(execFile)(process.execPath, [MAIN, "status", "--json"], {
    env: { ...process.env, SIDEBOTS_HOME: home, SIDEBOTS_KEYCHAIN: "off", PORT: String((local.address() as { port: number }).port) },
  });
  assert.equal(JSON.parse(stdout).running, true);
  assert.equal(asked, 0);
});

test("add-person gives the person the agent they start with, on the provider they were set up on", async () => {
  const home = mkdtempSync(join(tmpdir(), "sidebots-main-test-"));
  const { stdout } = await promisify(execFile)(process.execPath, [MAIN, "add-person", "Alex", "codex", "/config/alex"], { env: { ...process.env, SIDEBOTS_HOME: home, SIDEBOTS_KEYCHAIN: "off" } });
  assert.match(stdout, /^Added Alex, whose agents run on Codex\. They start with Ruby, who briefs them every morning at 8\.\n$/);
  const store = openStore(home);
  const [ruby, ...others] = store.agentsFor(store.personByName("Alex")!.id);
  assert.deepEqual([ruby.name, ruby.provider, ruby.unread, others.length], ["Ruby", "codex", 1, 0]);
  assert.deepEqual(store.jobs(ruby.id).map((job) => job.schedule), [{ type: "daily", time: "08:00" }]);
  store.close();
});

test("a standalone server with no terminal keeps its pairing and commitments across restarts", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "sidebots-standalone-"));
  const { listener, port } = await listen();
  await new Promise((resolve) => listener.close(resolve));
  const env = { ...process.env, SIDEBOTS_HOME: home, SIDEBOTS_KEYCHAIN: "off", PORT: String(port), SIDEBOTS_RELAY: "off" };
  const cli = (...args: string[]) => execFileSync(process.execPath, [MAIN, ...args], { env, encoding: "utf8" });
  cli("add-person", "Alex", "codex", join(home, "codex"), "--brief", "off");
  const { link } = JSON.parse(cli("pair", "Alex", "--host", "test.invalid", "--json"));
  const code = new URL(link).searchParams.get("code");
  const start = async () => {
    const child = spawn(process.execPath, [MAIN], { env, stdio: ["ignore", "pipe", "pipe"] });
    t.after(() => { if (child.exitCode === null && !child.signalCode) child.kill(); });
    let printed = "";
    child.stdout.on("data", (chunk) => (printed += chunk));
    child.stderr.on("data", (chunk) => (printed += chunk));
    assert.ok(await within5s(() => printed.includes("Sidebots is listening")), printed);
    return child;
  };
  const first = await start();
  const root = "http://127.0.0.1:" + port;
  const pair = await fetch(root + "/pair", {
    method: "POST",
    headers: { Authorization: "Pairing " + code, [CONTRACT_HEADER]: String(CONTRACT_VERSION), "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Test phone" }),
  });
  assert.equal(pair.status, 201);
  const headers = { Authorization: "Bearer " + (await pair.json()).key, [CONTRACT_HEADER]: String(CONTRACT_VERSION), "Content-Type": "application/json" };
  const saved = await fetch(root + "/commitments", { headers, method: "POST", body: JSON.stringify({ title: "Review quote" }) });
  assert.equal(saved.status, 201);
  first.kill();
  await once(first, "exit");
  const second = await start();
  const list = await fetch(root + "/commitments", { headers });
  assert.equal(list.status, 200);
  assert.deepEqual(await list.json(), [await saved.json()]);
  second.kill();
  await once(second, "exit");
});
