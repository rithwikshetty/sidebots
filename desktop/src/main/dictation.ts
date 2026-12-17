import { spawn, type ChildProcess } from "node:child_process";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { app, systemPreferences } from "electron";
import type { DictationStatus } from "../bridge.ts";

type Recording = { child?: ChildProcess; stopping?: boolean };
let active: Recording | undefined;

export const dictation = {
  async start(status: (state: DictationStatus) => void): Promise<string | null> {
    if (process.platform !== "darwin") throw new Error("Dictation needs a Mac.");
    if (active) throw new Error("Dictation is already running.");
    const recording: Recording = {};
    active = recording;
    try {
      const allowed = await systemPreferences.askForMediaAccess("microphone");
      if (active !== recording) return null;
      if (!allowed) throw new Error("Allow Sidebots to use the microphone in System Settings under Privacy & Security.");
      const folder = app.isPackaged ? process.resourcesPath : join(app.getAppPath(), "node_modules", ".cache");
      const child = spawn(join(folder, "Dictation"), [], { stdio: ["pipe", "pipe", "ignore"] });
      recording.child = child;
      return await new Promise<string | null>((resolve, reject) => {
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
    } finally {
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
