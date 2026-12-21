import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { BrowserAction, BrowserResult } from "../../server/src/contract.ts";

const electron = vi.hoisted(() => ({ made: undefined as any, options: undefined as any, session: undefined as any, partition: "" }));

vi.mock("electron", async () => {
  const { EventEmitter } = await import("node:events");
  class Contents extends EventEmitter {
    url = "";
    newWindow: any;
    sent: string[] = [];
    navigationHistory = { canGoBack: () => false, canGoForward: () => false };
    getURL = () => this.url;
    getTitle = () => "A page";
    isLoadingMainFrame = () => false;
    setWindowOpenHandler = (handler: unknown) => void (this.newWindow = handler);
    loadURL = async (url: string) => void (this.url = url);
    executeJavaScriptInIsolatedWorld = async (_world: number, [{ code }]: { code: string }[]) => {
      this.sent.push(code);
      return { outcome: "done", page: { text: "Hello", elements: [] } };
    };
    close = () => undefined;
  }
  return {
    WebContentsView: class {
      webContents = new Contents();
      visible = false;
      bounds: unknown;
      constructor(options: unknown) {
        electron.made = this;
        electron.options = options;
      }
      setVisible = (visible: boolean) => void (this.visible = visible);
      setBounds = (bounds: unknown) => void (this.bounds = bounds);
    },
    session: {
      fromPartition: (partition: string) => {
        electron.partition = partition;
        return electron.session;
      },
    },
  };
});

const { createBrowser, typedAddress } = await import("../src/main/browser.ts");

let userData: string;
let stream: ReadableStreamDefaultController<Uint8Array>;
let answers: { id: string; result: BrowserResult; files: { name: string; text: string }[] }[];
let browser: ReturnType<typeof createBrowser>;
let asked: { url: string; init: RequestInit }[];

beforeEach(() => {
  userData = mkdtempSync(join(tmpdir(), "sidebots-browser-test-"));
  answers = [];
  asked = [];
  electron.session = Object.assign(new EventEmitter(), {
    setPermissionRequestHandler: vi.fn(),
    setPermissionCheckHandler: vi.fn(),
    setDevicePermissionHandler: vi.fn(),
    webRequest: { onBeforeRequest: vi.fn() },
    resolveHost: vi.fn(async () => ({ endpoints: [{ address: "93.184.216.34" }] })),
  });
  const window = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    contentView: { addChildView: () => undefined, removeChildView: () => undefined },
    webContents: { getZoomFactor: () => 2, focus: vi.fn() },
  });
  browser = createBrowser({
    window: window as never,
    port: 4391,
    key: () => "the-key",
    userData,
    changed: () => undefined,
    fetch: async (url, init) => {
      asked.push({ url, init });
      if (init.method !== "POST") return new Response(new ReadableStream({
        start(controller) {
          stream = controller;
          init.signal?.addEventListener("abort", () => controller.close(), { once: true });
        },
      }));
      if (rejectPost) {
        rejectPost = false;
        return new Response(null, { status: 413 });
      }
      const form = init.body as FormData;
      const files = await Promise.all((form.getAll("files") as File[]).map(async (file) => ({ name: file.name, text: await file.text() })));
      answers.push({ id: url.split("/").pop()!, result: JSON.parse(form.get("result") as string), files });
      return new Response();
    },
  });
  browser.follow(true);
});

afterEach(() => {
  browser.follow(false);
  rmSync(userData, { recursive: true, force: true });
});

let count = 0;
let rejectPost = false;
/** Sends the app an agent's action as the server does. */
const tell = (action: BrowserAction, sites = ["https://example.com"]): string => {
  const id = `action-${++count}`;
  stream.enqueue(new TextEncoder().encode(`event: action\ndata: ${JSON.stringify({ id, agent_id: "nova", sites, action })}\n\n`));
  return id;
};
const answer = (id: string) => vi.waitFor(() => {
  const found = answers.find((each) => each.id === id);
  if (!found) throw new Error("No answer yet");
  return found;
}, { timeout: 3_000 });
const act = (action: BrowserAction, sites?: string[]) => answer(tell(action, sites));
const contents = () => electron.made.webContents;
/** Whether the page may move to `url` by itself. */
const moves = (url: string, event = "will-navigate") => {
  const preventDefault = vi.fn();
  contents().emit(event, { url, isMainFrame: true, preventDefault });
  return preventDefault.mock.calls.length === 0;
};
/** A file that a page starts to send. */
const download = (name: string, text: string, bytes = text.length) => {
  let path = "";
  const item = Object.assign(new EventEmitter(), {
    getFilename: () => name,
    getTotalBytes: () => bytes,
    getReceivedBytes: () => bytes,
    setSavePath: (to: string) => void (path = to),
    pause: vi.fn(),
    cancel: vi.fn(() => void item.emit("done", {}, "cancelled")),
    resume: vi.fn(() => {
      writeFileSync(path, text);
      item.emit("done", {}, "completed");
    }),
  });
  const preventDefault = vi.fn();
  electron.session.emit("will-download", { preventDefault }, item);
  return { item, refused: () => preventDefault.mock.calls.length > 0, path: () => path };
};

test("the page has a session of its own that is kept, no reach into the app, and no permission", async () => {
  await act({ do: "open", url: "https://example.com/" });
  expect(electron.partition).toBe("persist:sidebots-browser");
  expect(electron.options.webPreferences).toMatchObject({ sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false });
  expect(electron.options.webPreferences.preload).toBeUndefined();
  const grant = vi.fn();
  electron.session.setPermissionRequestHandler.mock.calls[0][0]({}, "media", grant);
  expect(grant).toHaveBeenCalledWith(false);
  expect(electron.session.setPermissionCheckHandler.mock.calls[0][0]()).toBe(false);
  expect(asked[0]!.init.headers).toMatchObject({ Authorization: "Bearer the-key" });
});

test("no request goes to this computer or its network, by address or by a name that leads there", async () => {
  const filter = electron.session.webRequest.onBeforeRequest.mock.calls[0][0];
  const cancelled = (url: string, resourceType = "image") => new Promise((resolve) => filter({ url, resourceType }, ({ cancel = false }) => resolve(cancel)));
  expect(await cancelled("https://example.com/a.png")).toBe(false);
  expect(await cancelled("http://127.0.0.1:4317/agents")).toBe(true);
  expect(await cancelled("ws://192.168.1.4/")).toBe(true);
  expect(await cancelled("file:///etc/passwd")).toBe(true);
  expect(await cancelled("data:image/png;base64,AA")).toBe(false);
  electron.session.resolveHost.mockResolvedValue({ endpoints: [{ address: "127.0.0.1" }] });
  expect(await cancelled("https://rebound.example/", "mainFrame")).toBe(true);
  expect(await cancelled("https://rebound.example/icon.png")).toBe(true);
  electron.session.resolveHost.mockRejectedValue(new Error("Offline"));
  expect(await cancelled("https://unknown.example/")).toBe(true);
});

test("an agent's page stays on the sites the person allowed, and says where it would have gone", async () => {
  const { result } = await act({ do: "open", url: "https://example.com/" });
  expect(result).toEqual({ outcome: "done", page: { revision: 0, url: "https://example.com/", title: "A page", text: "Hello", elements: [] } });
  expect(moves("https://example.com/next")).toBe(true);
  expect(moves("https://www.example.com/next")).toBe(false);
  expect(moves("http://example.com/next")).toBe(false);
  expect(moves("https://other.example/")).toBe(false);
  expect((await act({ do: "read" })).result).toEqual({ outcome: "beyond", url: "https://other.example/" });
  expect(moves("https://other.example/", "will-redirect")).toBe(false);
  expect(contents().newWindow({ url: "javascript:alert(1)" })).toEqual({ action: "deny" });

  // A page the person left on another site isn't read either.
  contents().url = "https://bank.example/";
  contents().sent = [];
  expect((await act({ do: "press", revision: 0, element: { ref: "e1", role: "button", name: "Pay" } })).result).toMatchObject({ outcome: "beyond", url: expect.stringContaining("example") });
  expect((await act({ do: "press", revision: 0, element: { ref: "e1", role: "button", name: "Pay" } })).result).toEqual({ outcome: "beyond", url: "https://bank.example/" });
  expect(contents().sent).toEqual([]);
});

test("the person takes the page over, and the agent's next press waits for it and isn't made", async () => {
  await act({ do: "open", url: "https://example.com/" });
  const click = () => {
    const preventDefault = vi.fn();
    contents().emit("before-mouse-event", { preventDefault }, { type: "mouseDown" });
    return preventDefault.mock.calls.length === 0;
  };
  expect(click()).toBe(false);
  await expect(browser.move({ go: "example.org" })).rejects.toThrow("Take over first");

  await browser.move("take-over");
  expect(browser.state()).toMatchObject({ agentId: "nova", mine: true, reason: null });
  expect(click()).toBe(true);
  expect(moves("https://login.example/")).toBe(true);
  contents().sent = [];
  const press = tell({ do: "press", revision: 0, element: { ref: "e1", role: "button", name: "Next" } });
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(answers.some(({ id }) => id === press)).toBe(false);
  await browser.move("hand-back");
  expect((await answer(press)).result).toMatchObject({ outcome: "interrupted" });
  expect(contents().sent.some((code: string) => code.endsWith('"name":"Next"}})'))).toBe(false);
});

test("what the person downloads while they have the page goes to the agent as they hand it back, without what they dropped", async () => {
  await act({ do: "open", url: "https://example.com/" });
  contents().sent = [];
  expect((await act({ do: "handOver", reason: "Sign in and download the bill." })).result).toEqual({ outcome: "handed" });
  expect(contents().sent).toEqual([]);
  expect(browser.state()).toMatchObject({ mine: true, reason: "Sign in and download the bill." });
  download("Bill.pdf", "the bill", 50 * 1024 * 1024).item.resume();
  expect(download("Too much.pdf", "", 50 * 1024 * 1024).refused()).toBe(true);
  download("Other.pdf", "not this").item.resume();
  await vi.waitFor(() => expect(browser.state().files.map(({ name, saved }) => [name, saved])).toEqual([["Bill.pdf", true], ["Other.pdf", true]]));
  await browser.move({ drop: browser.state().files[1]!.id });
  expect((await act({ do: "resume", allowed: true })).files).toEqual([{ name: "Bill.pdf", text: "the bill" }]);
  expect(browser.state()).toMatchObject({ mine: false, reason: null, files: [] });
});

async function waitingFile(name: string) {
  const { result } = await act({ do: "read" });
  if (result.outcome !== "download") throw new Error("No download");
  expect(result.name).toBe(name);
  return result.id;
}

test("a download an agent sets off waits for the person's yes", async () => {
  await act({ do: "open", url: "https://example.com/" });
  const first = download("Report.csv", "a,b");
  expect(first.item.pause).toHaveBeenCalled();
  expect(await act({ do: "keep", id: await waitingFile("Report.csv"), allowed: true })).toMatchObject({ result: { outcome: "done" }, files: [{ name: "Report.csv", text: "a,b" }] });
  await vi.waitFor(() => expect(existsSync(first.path())).toBe(false));

  const second = download("Again.csv", "c");
  expect((await act({ do: "keep", id: await waitingFile("Again.csv"), allowed: false })).files).toEqual([]);
  expect(second.item.cancel).toHaveBeenCalled();
  expect(download("Huge.iso", "", 200 * 1024 * 1024).refused()).toBe(true);
});

test("with no agent at work the browser is the person's alone", async () => {
  await act({ do: "open", url: "https://example.com/" });
  tell({ do: "release" });
  await vi.waitFor(() => expect(browser.state().agentId).toBeNull());
  expect(moves("https://anywhere.example/")).toBe(true);
  const { item, refused } = download("Mine.pdf", "mine");
  expect(refused()).toBe(false);
  expect(item.pause).not.toHaveBeenCalled();
  browser.place({ x: 10, y: 20, width: 300, height: 200 });
  expect(electron.made).toMatchObject({ visible: true, bounds: { x: 20, y: 40, width: 600, height: 400 } });
  browser.place(null);
  expect(electron.made.visible).toBe(false);
});

test("what the person types as an address goes to a page on the web over https, and nowhere else", () => {
  expect(typedAddress(" example.com/a ")).toBe("https://example.com/a");
  expect(typedAddress("http://example.com")).toBe("http://example.com");
  for (const typed of ["", "two words", "localhost:4317", "192.168.0.1", "file:///etc/passwd", "javascript:alert(1)"]) expect(typedAddress(typed)).toBeUndefined();
});

test("an approval from before takeover or navigation cannot change the page after handback", async () => {
  await act({ do: "open", url: "https://example.com/" });
  await browser.move("take-over");
  await browser.move("hand-back");
  const element = { ref: "e1", role: "button" as const, name: "Save" };
  expect((await act({ do: "press", revision: 0, element })).result.outcome).toBe("interrupted");
  contents().emit("did-start-navigation", { isMainFrame: true });
  expect((await act({ do: "press", revision: 1, element })).result.outcome).toBe("changed");
  expect(contents().sent.every((code: string) => code.endsWith('"do":"read","from":0})'))).toBe(true);
});

test("a read in progress is discarded when the person takes over", async () => {
  await act({ do: "open", url: "https://example.com/" });
  const reading = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<unknown>();
  vi.spyOn(contents(), "executeJavaScriptInIsolatedWorld").mockImplementationOnce(() => {
    reading.resolve();
    return finish.promise;
  });
  const id = tell({ do: "read" });
  await reading.promise;
  await browser.move("take-over");
  finish.resolve({ outcome: "done", page: { text: "private", elements: [] } });
  await new Promise((resolve) => setImmediate(resolve));
  expect(answers.find((answer) => answer.id === id)).toBeUndefined();
  await browser.move("hand-back");
  expect((await answer(id)).result).toMatchObject({ page: { text: "Hello" } });
});

test("a link opens its approved address without invoking page handlers and a refused upload gets an answer", async () => {
  await act({ do: "open", url: "https://example.com/" });
  contents().sent = [];
  const to = "https://example.com/report";
  await act({ do: "press", revision: 0, element: { ref: "e1", role: "link", name: "Report", to } });
  expect(contents().getURL()).toBe(to);
  expect(contents().sent).toHaveLength(1);
  expect(contents().sent[0]).toContain('"do":"read"');
  download("Report.csv", "x");
  const id = await waitingFile("Report.csv");
  rejectPost = true;
  expect(await act({ do: "keep", id, allowed: true })).toMatchObject({ result: { outcome: "failed" }, files: [] });
});

test("approval for a cancelled download cannot resume another file with the same name", async () => {
  await act({ do: "open", url: "https://example.com/" });
  const first = download("bill.pdf", "first");
  const id = await waitingFile("bill.pdf");
  await browser.move("take-over");
  await browser.move("hand-back");
  expect(first.item.cancel).toHaveBeenCalled();
  const second = download("bill.pdf", "second");
  const answer = await act({ do: "keep", id, allowed: true });
  expect(answer.result).toMatchObject({ outcome: "download", id: expect.not.stringMatching(id) });
  expect(second.item.resume).not.toHaveBeenCalled();
  expect(answer.files).toEqual([]);
});

test("unfinished downloads count after handback and Stop frees the next turn", async () => {
  await act({ do: "open", url: "https://example.com/" });
  await act({ do: "handOver", reason: "Download" });
  const first = download("first", "", 0).item;
  const second = download("second", "", 0).item;
  tell({ do: "resume", allowed: true });
  await vi.waitFor(() => expect(browser.state().mine).toBe(false));
  for (const item of [first, second]) {
    item.getReceivedBytes = () => 60 * 1024 * 1024;
    item.emit("updated");
  }
  expect(second.cancel).toHaveBeenCalled();
  tell({ do: "release" });
  expect((await act({ do: "read" })).result.outcome).toBe("done");
  expect(first.cancel).toHaveBeenCalled();
});

test("a handoff that cannot reach the server releases the browser instead of waiting for a missing card", async () => {
  await act({ do: "open", url: "https://example.com/" });
  rejectPost = true;
  tell({ do: "handOver", reason: "Sign in" });
  await vi.waitFor(() => expect(browser.state()).toMatchObject({ agentId: null, mine: false, reason: null }));
});
