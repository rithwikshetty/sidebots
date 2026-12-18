import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { app, systemPreferences } from "electron";
import type { Dictated, DictationStatus } from "../bridge.ts";

type Recording = { child?: ChildProcess; stopping?: boolean };
let active: Recording | undefined;

export const dictation = {
  /** Writes down what the person says until `stop`. A `note` keeps the sound of it too. */
  async start(note: boolean, status: (state: DictationStatus) => void): Promise<Dictated | null> {
    if (process.platform !== "darwin") throw new Error("Dictation needs a Mac.");
    if (active) throw new Error("Dictation is already running.");
    const recording: Recording = {};
    active = recording;
    let kept: string | undefined;
    try {
      const allowed = await systemPreferences.askForMediaAccess("microphone");
      if (active !== recording) return null;
      if (!allowed) throw new Error("Allow Sidebots to use the microphone in System Settings under Privacy & Security.");
      const folder = app.isPackaged ? process.resourcesPath : join(app.getAppPath(), "node_modules", ".cache");
      kept = note ? mkdtempSync(join(tmpdir(), "sidebots-note-")) : undefined;
      const child = spawn(join(folder, "Dictation"), kept ? [join(kept, "note.m4a")] : [], { stdio: ["pipe", "pipe", "ignore"] });
      recording.child = child;
      const text = await new Promise<string | null>((resolve, reject) => {
        let listening = false;
        const lines: string[] = [];
        createInterface({ input: child.stdout }).on("line", (line) => {
          if (active !== recording) return;
          if (!listening && (line === "downloading" || line === "listening")) {
            listening = line === "listening";
            status(line);
          } else lines.push(line);
        });
        child.stdin.on("error", () => child.kill());
        child.on("error", () => reject(new Error("Couldn't start Apple Speech on this Mac.")));
        child.on("close", (code) => {
          if (active !== recording) return resolve(null);
          const text = lines.join("\n").trim();
          if (code === 0 && recording.stopping && text) resolve(text);
          else reject(new Error((code === 1 && text) || "Dictation stopped unexpectedly. Try again."));
        });
      });
      return text === null ? null : { text, audio: kept ? readFileSync(join(kept, "note.m4a")) : null };
    } finally {
      if (kept) rmSync(kept, { recursive: true, force: true });
      if (active === recording) active = undefined;
    }
  },
  stop() {
    if (!active?.child || active.stopping) return;
    active.stopping = true;
    active.child.stdin?.end("stop\n");
  },
  cancel() {
    active?.child?.kill();
    active = undefined;
  },
};
