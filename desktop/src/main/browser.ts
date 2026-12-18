// The browser the agents share with the person: one page of its own, in a
// session that shares nothing with the app's or with any browser of the
// person's, and keeps what sites store in it between runs. The server says
// what an agent does in it, and the person watches, takes the page over and
// hands it back in the panel. Nothing here tells an agent of a cookie, of what
// a site stores, or of what a private field holds.

import { randomUUID } from "node:crypto";
import { mkdirSync, openAsBlob, rmSync } from "node:fs";
import { join } from "node:path";
import { type BrowserWindow, type DownloadItem, WebContentsView, session } from "electron";
import type { BrowserMove, BrowserState, Place } from "../bridge.ts";
import { MAX_BYTES } from "../../../client/files.ts";
import { CONTRACT_HEADER, CONTRACT_VERSION, siteOf, type BrowserAction, type BrowserCommand, type BrowserResult } from "../../../server/src/contract.ts";
import { type Did, type Doing, hands } from "./hands.ts";
import { isPublicHost, isWeb } from "./links.ts";

const PARTITION = "persist:sidebots-browser";
// The world the app's own script runs in, apart from the page's.
const WORLD = 4317;
// How long a page is given to start on what it was told, to load, and to answer the app's script.
const START_MS = 400;
const LOAD_MS = 20_000;
const ANSWER_MS = 10_000;
const RETRY_MS = 2_000;
// The room a page lays itself out in until the panel shows it.
const UNSEEN = { x: 0, y: 0, width: 1024, height: 768 };
// The form a download goes to the server in takes a little room of its own.
const FILE_BYTES = MAX_BYTES - 64 * 1024;

const NO_PAGE = "The shared browser has no page open. Open one with `browser_open`.";
const INSIDE = "Sidebots doesn't open addresses on this computer or its network here.";

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const refused = (words: string): BrowserResult => ({ outcome: "failed", words });

type Download = { id: string; name: string; path: string; item: DownloadItem; saved: boolean; done: Promise<boolean> };
type Answer = { result: BrowserResult; files?: Download[] };

/** What the person typed as an address: as it is when it is a web page's, and otherwise as one over https. */
export function typedAddress(typed: string): string | undefined {
  const text = typed.trim();
  const address = isWeb(text) ? text : `https://${text}`;
  return /\s/.test(text) || !URL.canParse(address) || !isPublicHost(new URL(address).hostname) ? undefined : address;
}

export type Browser = ReturnType<typeof createBrowser>;

/**
 * `changed` hears how the browser stands each time that changes. `fetch`
 * reaches the server on `port` with the app's `key`, and downloads wait in a
 * folder of the app's own, under `userData`, until they go to the agent.
 */
export function createBrowser({ window, port, key, fetch, userData, changed }: {
  window: BrowserWindow;
  port: number | URL;
  key: () => string | undefined;
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  userData: string;
  changed: (state: BrowserState) => void;
}) {
  const folder = join(userData, "downloads");
  rmSync(folder, { recursive: true, force: true });

  let view: WebContentsView | undefined;
  let failed: string | null = null;
  // The agent whose turn uses the browser, the sites the person allowed it, and whether the person has the page meanwhile.
  let agentId: string | null = null;
  let sites: string[] = [];
  let mine = false;
  let reason: string | null = null;
  let handedBack = Promise.withResolvers<void>();
  // What an agent's last action ran into: a site it isn't allowed, and a download that waits for the person's yes.
  let beyond: string | undefined;
  let held: Download | undefined;
  // What the person downloaded while they had the page.
  let files: Download[] = [];

  const driving = () => agentId !== null && !mine;
  const contents = () => view?.webContents;
  const address = () => {
    const url = contents()?.getURL() ?? "";
    return isWeb(url) ? url : "";
  };
  const state = (): BrowserState => ({
    url: address(),
    title: address() ? contents()!.getTitle() : "",
    loading: contents()?.isLoadingMainFrame() ?? false,
    back: contents()?.navigationHistory.canGoBack() ?? false,
    forward: contents()?.navigationHistory.canGoForward() ?? false,
    failed,
    agentId,
    mine,
    reason,
    files: files.map(({ id, name, saved }) => ({ id, name, saved })),
  });
  const tell = () => void (window.isDestroyed() || changed(state()));

  const web = session.fromPartition(PARTITION);
  web.setPermissionRequestHandler((_contents, _permission, answer) => answer(false));
  web.setPermissionCheckHandler(() => false);
  web.setDevicePermissionHandler(() => false);
  // Nothing in the page reaches this computer or its network, by an address that names them or a name that leads there.
  web.webRequest.onBeforeRequest(({ url }, answer) => {
    const host = /^(https?|wss?):/.test(url) ? new URL(url).hostname : undefined;
    if (host === undefined) return answer({ cancel: !/^(data|blob|about):/.test(url) });
    if (!isPublicHost(host)) return answer({ cancel: true });
    web.resolveHost(host).then(
      ({ endpoints }) => answer({ cancel: !endpoints.length || endpoints.some((endpoint) => !isPublicHost(endpoint.address)) }),
      () => answer({ cancel: true }),
    );
  });
  web.on("will-download", (event, item) => {
    // With no agent at work the file is the person's alone, and the system asks them where it goes.
    if (agentId === null) return;
    if (held || item.getTotalBytes() > FILE_BYTES) return event.preventDefault();
    mkdirSync(folder, { recursive: true });
    const id = randomUUID();
    const path = join(folder, id);
    item.setSavePath(path);
    item.on("updated", () => void (item.getReceivedBytes() > FILE_BYTES && item.cancel()));
    const download: Download = { id, name: item.getFilename(), path, item, saved: false, done: new Promise((resolve) => item.once("done", (_event, ended) => resolve(ended === "completed"))) };
    if (driving()) {
      item.pause();
      held = download;
      return;
    }
    files.push(download);
    void download.done.then((saved) => {
      download.saved = saved;
      if (!saved) files = files.filter((each) => each !== download);
      tell();
    });
    tell();
  });

  /** Whether the page may go to an address: a web page's, and while an agent drives, one on a site it was allowed. */
  const mayGo = (url: string): boolean => {
    if (!isWeb(url)) return false;
    if (!driving() || sites.includes(siteOf(url)!)) return true;
    beyond = url;
    return false;
  };

  /** The page, made the first time it is needed. */
  function page(): WebContentsView {
    if (view) return view;
    const made = new WebContentsView({ webPreferences: { session: web, sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false, backgroundThrottling: false, focusOnNavigation: false } });
    view = made;
    const at = made.webContents;
    made.setVisible(false);
    made.setBounds(UNSEEN);
    window.contentView.addChildView(made);
    // A page that would open in a window of its own opens here instead.
    at.setWindowOpenHandler(({ url }) => {
      if (mayGo(url)) void at.loadURL(url).catch(() => undefined);
      return { action: "deny" };
    });
    at.on("will-navigate", (event) => void (mayGo(event.url) || event.preventDefault()));
    at.on("will-redirect", (event) => void (!event.isMainFrame || mayGo(event.url) || event.preventDefault()));
    at.on("will-prevent-unload", (event) => event.preventDefault());
    // While an agent drives, the person can look and scroll, and takes the page over to do more. F6 brings the keyboard back to the window.
    at.on("before-mouse-event", (event, { type }) => void (driving() && (type === "mouseDown" || type === "mouseUp") && event.preventDefault()));
    at.on("before-input-event", (event, input) => {
      if (input.key === "F6" && input.type === "keyDown") {
        event.preventDefault();
        window.webContents.focus();
      } else if (driving() && !input.meta) event.preventDefault();
    });
    at.on("did-start-navigation", (event) => {
      if (event.isMainFrame && !event.isSameDocument) failed = null;
    });
    at.on("did-fail-load", (_event, code, name, _url, isMainFrame) => {
      // A load that another took the place of, or that became a download, didn't fail.
      if (!isMainFrame || code === -3) return;
      failed = name === "ERR_BLOCKED_BY_CLIENT" ? INSIDE : `The page didn't load (${name}).`;
      tell();
    });
    at.on("render-process-gone", () => {
      failed = "The page stopped working. Load it again.";
      tell();
    });
    at.on("did-start-loading", tell);
    at.on("did-stop-loading", tell);
    at.on("did-navigate", tell);
    at.on("did-navigate-in-page", tell);
    at.on("page-title-updated", tell);
    return made;
  }

  /** Runs the app's script in the page. Undefined when the page doesn't answer, as while it shows a message that waits for the person. */
  const ask = (doing: Doing): Promise<Did | undefined> =>
    Promise.race([page().webContents.executeJavaScriptInIsolatedWorld(WORLD, [{ code: `(${hands})(${JSON.stringify(doing)})` }], true) as Promise<Did>, wait(ANSWER_MS).then(() => undefined)]).catch(() => undefined);

  /** Waits until the page has done what it was told, as far as it shows. */
  async function settle(): Promise<void> {
    await wait(START_MS);
    for (const until = Date.now() + LOAD_MS; contents()?.isLoadingMainFrame() && Date.now() < until; ) await wait(100);
  }

  /** What an agent sees now: what its action ran into, or the page as it stands. */
  async function look(outcome: "done" | "private" | "changed" | "interrupted" = "done", from = 0): Promise<BrowserResult> {
    if (held) return { outcome: "download", name: held.name };
    if (beyond) {
      const url = beyond;
      beyond = undefined;
      return { outcome: "beyond", url };
    }
    const url = address();
    if (failed) return refused(failed);
    if (!url) return refused(NO_PAGE);
    if (!sites.includes(siteOf(url)!)) return { outcome: "beyond", url };
    const did = await ask({ do: "read", from });
    if (!did?.page) return refused("The page isn't answering. It may be showing a message only the person can close, so hand it over.");
    if (url !== address()) return refused("The page changed. Read it again.");
    return { outcome, page: { url, title: contents()!.getTitle(), ...did.page } };
  }

  async function act(action: Exclude<BrowserAction, { do: "release" }>): Promise<Answer> {
    if (action.do === "handOver") {
      mine = true;
      reason = action.reason;
      tell();
      return { result: await look() };
    }
    if (action.do === "resume") {
      const taken = files;
      files = [];
      giveBack();
      if (!action.allowed) {
        for (const { item } of taken) item.cancel();
        return { result: await look() };
      }
      const saved = await Promise.all(taken.map(({ done }) => done));
      return { result: await look(), files: taken.filter((_, index) => saved[index]) };
    }
    if (mine) {
      await handedBack.promise;
      if (agentId === null) return { result: refused("Stopped.") };
      const taken = files;
      files = [];
      const saved = await Promise.all(taken.map(({ done }) => done));
      const changes = action.do === "press" || action.do === "fill" || action.do === "keep";
      if (changes || taken.length) return { result: await look("interrupted"), files: taken.filter((_, index) => saved[index]) };
    }
    if (action.do === "keep") {
      const download = held;
      held = undefined;
      if (!download) return { result: await look() };
      if (!action.allowed) {
        download.item.cancel();
        return { result: await look() };
      }
      download.item.resume();
      return (await download.done) ? { result: await look(), files: [download] } : { result: refused("The download didn't finish.") };
    }
    if (action.do === "read") return { result: await look("done", action.from) };
    beyond = undefined;
    if (action.do === "open") {
      failed = null;
      if (!mayGo(action.url)) return { result: await look() };
      void page().webContents.loadURL(action.url).catch(() => undefined);
    } else {
      if (!address() || !sites.includes(siteOf(address())!)) return { result: await look() };
      const did = await ask(action);
      if (!did) return { result: refused("The page isn't answering. It may be showing a message only the person can close, so hand it over.") };
      if (did.outcome !== "done") return { result: await look(did.outcome) };
    }
    await settle();
    return { result: await look() };
  }

  /** Gives the page back to the agent that uses it. */
  function giveBack(): void {
    mine = false;
    reason = null;
    handedBack.resolve();
    handedBack = Promise.withResolvers();
    tell();
  }

  let generation = 0;
  /** Ends an agent's use of the browser, and drops what it left waiting. The page stays. */
  function release(): void {
    generation++;
    agentId = null;
    sites = [];
    beyond = undefined;
    held?.item.cancel();
    held = undefined;
    for (const { item } of files) item.cancel();
    files = [];
    giveBack();
    rmSync(folder, { recursive: true, force: true });
  }

  // An agent's actions run one at a time, in the order they came.
  let line: Promise<unknown> = Promise.resolve();
  function take({ id, agent_id, sites: allowed, action }: BrowserCommand): void {
    if (action.do === "release") return release();
    const started = generation;
    line = line.then(async () => {
      if (started !== generation) return;
      agentId = agent_id;
      sites = allowed;
      tell();
      const { result, files: sent = [] } = await act(action).catch((failure): Answer => ({ result: refused(failure instanceof Error ? failure.message : String(failure)) }));
      if (started !== generation) return;
      try {
        const form = new FormData();
        form.append("result", JSON.stringify(result));
        for (const { name, path } of sent) form.append("files", await openAsBlob(path), name);
        await call(`/browser/actions/${id}`, { method: "POST", body: form });
      } catch {
        // The turn ended or the server went away, and nobody waits for the answer.
      }
      for (const { path } of sent) rmSync(path, { force: true });
    });
  }

  const call = (path: string, init: RequestInit) => fetch((typeof port === "number" ? `http://127.0.0.1:${port}` : port.origin) + path, { ...init, headers: { Authorization: `Bearer ${key()}`, [CONTRACT_HEADER]: String(CONTRACT_VERSION) } });

  /** Hears from the server what the agents do, for as long as `signal` lets it. */
  async function listen(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      try {
        const answer = await call("/browser/actions", { signal });
        const reader = answer.ok ? answer.body?.getReader() : undefined;
        const decoder = new TextDecoder();
        let buffer = "";
        for (let chunk = await reader?.read(); !signal.aborted && chunk && !chunk.done; chunk = await reader!.read()) {
          buffer += decoder.decode(chunk.value, { stream: true });
          const events = buffer.split("\n\n");
          buffer = events.pop()!;
          for (const event of events) {
            const data = event.split("\n").find((row) => row.startsWith("data: {"));
            if (data) take(JSON.parse(data.slice(6)) as BrowserCommand);
          }
        }
      } catch {
        // The server went away, and is asked again below.
      }
      if (signal.aborted) return;
      release();
      await wait(RETRY_MS);
    }
  }

  let listening: AbortController | undefined;
  window.on("closed", () => {
    listening?.abort();
    view?.webContents.close();
    view = undefined;
  });

  return {
    state,

    /** Listens to the server while the app is `ready`. */
    follow(ready: boolean): void {
      if (ready === (listening !== undefined)) return;
      listening?.abort();
      if (!ready) release();
      listening = ready ? new AbortController() : undefined;
      if (listening) void listen(listening.signal);
    },

    place(place: Place | null): void {
      if (!place) return view?.setVisible(false);
      if (!address() && !contents()?.isLoadingMainFrame()) return;
      const zoom = window.webContents.getZoomFactor();
      const [x, y, width, height] = [place.x, place.y, place.width, place.height].map((each) => Math.round(each * zoom));
      page().setBounds({ x, y, width, height });
      page().setVisible(true);
    },

    async move(move: BrowserMove): Promise<void> {
      if (typeof move === "object" && "drop" in move) {
        files.find(({ id }) => id === move.drop)?.item.cancel();
        files = files.filter(({ id }) => id !== move.drop);
        return tell();
      }
      if (move === "take-over") {
        mine = agentId !== null;
        return tell();
      }
      if (move === "hand-back") return giveBack();
      if (move === "focus") return contents()?.focus();
      if (driving()) throw new Error("Take over first. An agent is using the page.");
      if (typeof move === "object") {
        const url = typedAddress(move.go);
        if (!url) throw new Error("Type the address of a web page, such as example.com.");
        return void page().webContents.loadURL(url).catch(() => undefined);
      }
      if (move === "forget") {
        await web.clearStorageData();
        await web.clearCache();
        await web.clearAuthCache();
        view?.webContents.close();
        if (view) window.contentView.removeChildView(view);
        view = undefined;
        failed = null;
        return tell();
      }
      const at = contents();
      if (move === "back") at?.navigationHistory.goBack();
      if (move === "forward") at?.navigationHistory.goForward();
      if (move === "reload") at?.reload();
      if (move === "stop") at?.stop();
    },
  };
}
