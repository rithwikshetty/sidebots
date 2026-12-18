import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

// What the main process asks of Electron, recorded: the window's requests by channel, and what was opened, shown or saved.
const electron = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...values: unknown[]) => unknown>(),
  opened: [] as string[],
  shown: [] as string[],
  saveTo: undefined as string | undefined,
  offered: [] as string[],
  folder: undefined as string | undefined,
  notifications: [] as { options: { title: string; body: string; actions?: { type: string; text: string }[] }; heard: Map<string, (details: { actionIndex: number }) => void> }[],
  idle: "active",
}));

vi.mock("electron", () => ({
  ipcMain: { handle: (channel: string, handler: (event: unknown, ...values: unknown[]) => unknown) => electron.handlers.set(channel, handler), on: (channel: string, handler: (event: unknown, ...values: unknown[]) => unknown) => electron.handlers.set(channel, handler) },
  shell: {
    openPath: async (path: string) => {
      electron.opened.push(path);
      return "";
    },
    showItemInFolder: (path: string) => void electron.shown.push(path),
    openExternal: async () => undefined,
  },
  dialog: {
    showSaveDialog: async (_window: unknown, { defaultPath }: { defaultPath: string }) => {
      electron.offered.push(defaultPath.split("/").pop()!);
      return { canceled: !electron.saveTo, filePath: electron.saveTo };
    },
    showOpenDialog: async (_window: unknown, { properties }: { properties: string[] }) => {
      expect(properties).toEqual(["openDirectory", "createDirectory"]);
      return { canceled: !electron.folder, filePaths: electron.folder ? [electron.folder] : [] };
    },
  },
  app: { getPath: () => tmpdir(), getVersion: () => "1.0.0", setBadgeCount: () => true },
  Notification: class {
    static isSupported = () => true;
    heard = new Map<string, (details: { actionIndex: number }) => void>();
    constructor(options: { title: string; body: string }) {
      electron.notifications.push({ options, heard: this.heard });
    }
    on(event: string, listener: (details: { actionIndex: number }) => void) {
      this.heard.set(event, listener);
    }
    show() {}
    close() {}
  },
  powerMonitor: { getSystemIdleState: () => electron.idle },
  BrowserWindow: class {},
  nativeTheme: {},
  screen: {},
  session: {},
}));

const { dictation } = await import("../src/main/dictation.ts");
const { session } = await import("../src/main/signIn.ts");
const { answerWindow } = await import("../src/main/bridge.ts");
const { CHANNELS } = await import("../src/bridge.ts");

const mainFrame = {};
let userData: string;
let windowEvents: Map<string, () => void>;
let told: [string, unknown][];

beforeEach(() => {
  userData = mkdtempSync(join(tmpdir(), "sidebots-bridge-test-"));
  electron.handlers.clear();
  electron.opened = [];
  electron.shown = [];
  electron.saveTo = undefined;
  electron.offered = [];
  electron.folder = undefined;
  electron.notifications = [];
  electron.idle = "active";
  windowEvents = new Map();
  told = [];
  const window = {
    isDestroyed: () => false,
    on: (event: string, listener: () => void) => void windowEvents.set(event, listener),
    webContents: { mainFrame, on: () => undefined, send: (channel: string, value: unknown) => void told.push([channel, value]) },
    isMinimized: () => false,
    show: () => {},
    focus: () => {},
  };
  answerWindow({
    browser: {} as never,
    window: window as never,
    host: { port: 4391 } as never,
    watch: {} as never,
    computers: {} as never,
    key: () => "the-key",
    fetch: async (url) => new Response(`bytes of ${url.split("/").pop()}`),
    userData,
    welcome: false,
  });
});

afterEach(() => rmSync(userData, { recursive: true, force: true }));

/** Asks what the window asks on a channel, as the window's own top frame. */
const ask = (channel: string, ...values: unknown[]) => electron.handlers.get(channel)!({ senderFrame: mainFrame }, ...values);

test("a document an agent sent opens in the system's own app, under its own name in a folder of its own", async () => {
  await ask(CHANNELS.openFile, "agent-1", "attachments/1a2b3c4d-Report.pdf");
  const file = join(userData, "opened", "agent-1", "1a2b3c4d-Report.pdf", "Report.pdf");
  expect(electron.opened).toEqual([file]);
  expect(electron.shown).toEqual([]);
  expect(readFileSync(file, "utf8")).toBe("bytes of 1a2b3c4d-Report.pdf");
});

test("any other file is shown in its folder and never opened, so a click runs nothing", async () => {
  for (const name of ["1a2b3c4d-install.command", "1a2b3c4d-Tool.app", "1a2b3c4d-run.sh", "1a2b3c4d-archive.zip", "1a2b3c4d-noextension"]) {
    await ask(CHANNELS.openFile, "agent-1", `attachments/${name}`);
  }
  expect(electron.opened).toEqual([]);
  expect(electron.shown.map((path) => path.split("/").pop())).toEqual(["install.command", "Tool.app", "run.sh", "archive.zip", "noextension"]);
});

test("a path that isn't an attachment's is refused, and nothing is written", async () => {
  for (const [agentId, path] of [["agent-1", "attachments/../../escape.pdf"], ["../x", "attachments/1a2b3c4d-a.pdf"], ["agent-1", "/etc/passwd"], [1, 2]]) {
    await expect(ask(CHANNELS.openFile, agentId, path)).rejects.toThrow("Sidebots couldn't read that file.");
  }
  expect(electron.opened).toEqual([]);
  expect(electron.shown).toEqual([]);
  expect(existsSync(join(userData, "opened"))).toBe(false);
});

test("Save as writes only where the save dialog said, and nothing when it was cancelled", async () => {
  expect(await ask(CHANNELS.saveFile, "agent-1", "attachments/1a2b3c4d-Report.pdf")).toBe(false);
  electron.saveTo = join(userData, "Chosen name.pdf");
  expect(await ask(CHANNELS.saveFile, "agent-1", "attachments/1a2b3c4d-Report.pdf")).toBe(true);
  expect(readFileSync(electron.saveTo, "utf8")).toBe("bytes of 1a2b3c4d-Report.pdf");
  expect(existsSync(join(userData, "opened"))).toBe(false);
});

test("Save as of an edited copy offers the copy's own name and writes the text the window sent", async () => {
  electron.saveTo = join(userData, "Chosen.md");
  expect(await ask(CHANNELS.saveFile, "agent-1", "attachments/1a2b3c4d-notes.md", "# Edited ✓\n")).toBe(true);
  expect(electron.offered).toEqual(["notes-edited.md"]);
  expect(readFileSync(electron.saveTo, "utf8")).toBe("# Edited ✓\n");
});

test("an edited copy that isn't a text file's, or isn't text, is refused before the save dialog opens", async () => {
  electron.saveTo = join(userData, "Chosen");
  const refused = [
    ["agent-1", "attachments/1a2b3c4d-Report.pdf", "words"],
    ["agent-1", "attachments/../../escape.md", "words"],
    ["../x", "attachments/1a2b3c4d-notes.md", "words"],
    ["agent-1", "attachments/1a2b3c4d-notes.md", 42],
    ["agent-1", "attachments/1a2b3c4d-notes.md", "x".repeat(95 * 1024 * 1024 + 1)],
  ];
  for (const [agentId, path, edited] of refused) {
    await expect(ask(CHANNELS.saveFile, agentId, path, edited)).rejects.toThrow("That copy can't be saved.");
  }
  expect(electron.offered).toEqual([]);
  expect(existsSync(electron.saveTo)).toBe(false);
});

test("a folder is the one the person chose in the open dialog, and none when they cancelled", async () => {
  expect(await ask(CHANNELS.chooseFolder)).toBe(null);
  electron.folder = "/Users/alex/Receipts";
  expect(await ask(CHANNELS.chooseFolder)).toBe("/Users/alex/Receipts");
});

test("sign-in opens the provider's own session, accepts only its reply and dismisses on cancel", async () => {
  const redirect = "app.sidebots:/oauth2redirect";
  const url = "https://mcp.notion.com/authorize?" + new URLSearchParams({
    client_id: "https://sidebots.app/oauth-client.json", redirect_uri: redirect, state: "first", response_type: "code", code_challenge_method: "S256", code_challenge: "challenge",
  });
  let reply!: (address: string | null) => void;
  const start = vi.spyOn(session, "start").mockImplementation((_, __, done) => { reply = done; });
  vi.spyOn(session, "cancel").mockImplementation(() => reply(null));
  for (const bad of [url.replace("https:", "http:"), url.replace("mcp.", "me@mcp."), url.replace("state=", "other=")]) {
    await expect(ask(CHANNELS.signIn, bad, redirect)).rejects.toThrow(/sign-in page/);
  }
  expect(start).not.toHaveBeenCalled();
  const open = () => ask(CHANNELS.signIn, url, redirect);
  for (const bad of ["?state=second&code=x", "?state=first&state=second&code=x", "/more?state=first&code=x", "?state=first&error=denied&code=x"]) {
    const pending = open();
    reply(redirect + bad);
    await expect(pending).rejects.toThrow(/doesn't match/);
  }
  const success = open();
  expect(start).toHaveBeenCalledWith(url, "app.sidebots", expect.any(Function));
  const address = `${redirect}?state=first&code=one`;
  reply(address);
  expect(await success).toBe(address);
  const cancelled = open();
  ask(CHANNELS.cancelSignIn);
  expect(await cancelled).toBeNull();
  const failed = open();
  reply("");
  await expect(failed).rejects.toThrow(/couldn't open/);
});

test("closing the window tells the page, which a Mac only hides", () => {
  expect(told).toEqual([]);
  windowEvents.get("close")!();
  expect(told).toEqual([[CHANNELS.closeWindow, undefined]]);
});

test("only the main frame can dictate, and closing the window cancels it", async () => {
  const start = vi.spyOn(dictation, "start").mockImplementation(async (_note, status) => {
    status("listening");
    return { text: "Draft", audio: null };
  });
  const cancel = vi.spyOn(dictation, "cancel");
  try {
    expect(() => electron.handlers.get(CHANNELS.dictate)!({ senderFrame: {} })).toThrow("Only the Sidebots window");
    expect(start).not.toHaveBeenCalled();
    await expect(ask(CHANNELS.dictate)).resolves.toEqual({ text: "Draft", audio: null });
    expect(told).toEqual([[CHANNELS.dictationStatus, "listening"]]);
    windowEvents.get("close")!();
    expect(cancel).toHaveBeenCalledOnce();
  } finally {
    start.mockRestore();
    cancel.mockRestore();
  }
});

test("an ask's notification answers that one ask, and opens the chat instead while the screen is locked", () => {
  const ask1 = { title: "Tidy", body: "Run a command: List\nls", agentId: "agent-1", messageId: "ask-1" };
  const press = (actionIndex: number) => electron.notifications.at(-1)!.heard.get("action")!({ actionIndex });
  void ask(CHANNELS.showNotice, { ...ask1, answerable: true });
  expect(electron.notifications[0].options.actions?.map((action) => action.text)).toEqual(["Allow", "Don't allow"]);
  press(0);
  press(1);
  electron.idle = "locked";
  press(0);
  expect(told).toEqual([
    [CHANNELS.answerNotice, { agentId: "agent-1", messageId: "ask-1", allow: true }],
    [CHANNELS.answerNotice, { agentId: "agent-1", messageId: "ask-1", allow: false }],
    [CHANNELS.openChat, { agentId: "agent-1", messageId: "ask-1" }],
  ]);
  void ask(CHANNELS.showNotice, ask1);
  expect(electron.notifications[1].options.actions).toBeUndefined();
});
