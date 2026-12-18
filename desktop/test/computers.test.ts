import { existsSync, mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { CONTRACT_HEADER, CONTRACT_VERSION } from "../../server/src/contract.ts";
import { computersAt } from "../src/main/computers.ts";
import { createPairing } from "../src/main/pairing.ts";
import { apiAddress, attachmentAddress, pageAddress } from "../src/main/protocol.ts";

const vault = {
  isEncryptionAvailable: () => true,
  encryptString: (s: string) => Buffer.from(s.split("").reverse().join("")),
  decryptString: (b: Buffer) => b.toString().split("").reverse().join(""),
};
const headers = { [CONTRACT_HEADER]: String(CONTRACT_VERSION) };

test("pairing a second computer keeps the secret in the main process and isolates device keys", async () => {
  const folder = mkdtempSync(join(tmpdir(), "sb-hosts-"));
  const computers = computersAt(folder);
  const send = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    expect(String(url)).toBe("https://host.example/pair");
    expect(init?.redirect).toBe("error");
    expect(new Headers(init?.headers).get("Authorization")).toBe("Pairing one-use");
    expect(JSON.parse(String(init?.body))).toEqual({ name: "Mac", kind: "desktop" });
    return Response.json({ key: "remote-secret", machine: "Mini" }, { headers });
  });
  const id = await computers.add("sidebots://pair?host=host.example&code=one-use", "Mac", vault, send);
  expect(computers.key(vault)).toBeUndefined();
  expect(JSON.stringify(computers.list("Mac"))).not.toContain("sealed");
  expect(readFileSync(join(folder, "computers.json"), "utf8")).not.toContain("remote-secret");
  expect(() => computers.select("other")).toThrow();
  computers.select(id);
  const again = computersAt(folder);
  expect(again.key(vault)).toBe("remote-secret");
  expect(again.list("Mac").filter(c => c.active).map(c => c.machine)).toEqual(["Mini"]);
  await expect(again.remove(id, vault, send)).rejects.toThrow("Switch");
  again.select("local");
  const local = computersAt(folder);
  await local.remove(id, vault, async (url, init) => {
    expect(String(url)).toBe("https://host.example/device");
    expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer remote-secret");
    return Response.json({}, { headers });
  });
  expect(computersAt(folder).list("Mac")).toHaveLength(1);
});

test("the selected computer owns API requests, pages and attachments even when its pairing expires", async () => {
  const remote = new URL("https://host.example:4443");
  expect(apiAddress(new URL("sidebots-desktop://app/api//other.com/file"), remote)).toBe(remote.origin + "//other.com/file");
  expect(attachmentAddress(remote, "x", "attachments/test.pdf")).toBe(remote.origin + "/agents/x/attachments/test.pdf");
  expect(pageAddress(new URL("sidebots-page://page/x/attachments/test.html"), remote)).toBe(remote.origin + "/agents/x/attachments/test.html");
  const command = vi.fn();
  const pairing = createPairing({
    remote: { host: remote.host, key: () => "only-this-host" }, file: "", name: async () => "Mac", port: 4317, command,
    fetch: async (url, init) => {
      expect(url).toBe(remote.origin + "/status");
      expect(new Headers(init.headers).get("Authorization")).toBe("Bearer only-this-host");
      return new Response(null, { status: 401, headers });
    },
  });
  await expect(pairing.ensure("Alex")).rejects.toThrow("Pair this computer again");
  expect(command).not.toHaveBeenCalled();
});

test("pairing the same host again isolates the new session and an offline removal needs confirmation", async () => {
  const folder = mkdtempSync(join(tmpdir(), "sb-hosts-"));
  const one = computersAt(folder);
  const link = "sidebots://pair?host=mini.example&code=";
  const original = await one.add(link + "first", "Mac", vault, async () => Response.json({ key: "revoked", machine: "Mini" }, { headers }));
  one.select(original);
  const old = join(folder, "computers", original);
  mkdirSync(old, { recursive: true });
  const again = computersAt(folder);
  const id = await again.add(link + "another", "Mac", vault, async (_, init) => {
    expect(JSON.parse(String(init?.body)).replaces).toMatch(/^[0-9a-f]{64}$/);
    return Response.json({ key: "new", machine: "Mini" }, { headers });
  });
  expect(id).not.toBe(original);
  expect(existsSync(old)).toBe(true);
  const saved = computersAt(folder);
  expect(existsSync(old)).toBe(false);
  mkdirSync(join(folder, "computers", id));
  expect(saved.list("Mac").map(item => item.id)).toEqual(["local", id]);
  expect(saved.key(vault)).toBe("new");
  saved.select("local");
  const local = computersAt(folder);
  const offline = vi.fn(async () => { throw new Error("offline"); });
  await expect(local.remove(id, vault, offline)).rejects.toThrow("Couldn't disconnect");
  expect(local.list("Mac")).toHaveLength(2);
  await local.remove(id, { ...vault, decryptString: () => { throw new Error("locked"); } }, offline, true);
  expect(offline).toHaveBeenCalledTimes(1);
  expect(existsSync(join(folder, "computers", id))).toBe(false);
  expect(computersAt(folder).list("Mac")).toHaveLength(1);
});
