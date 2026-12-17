import { spawn, type ChildProcess } from "node:child_process";

export function keepMacAwake(platform = process.platform, launch: typeof spawn = spawn) {
  let running: ChildProcess | undefined;
  const active = new Set<AbortSignal>();

  return (signal: AbortSignal): Disposable | undefined => {
    if (platform !== "darwin" || signal.aborted) return;
    if (!running) {
      try {
        const child = launch("/usr/bin/caffeinate", ["-i", "-w", String(process.pid)], { stdio: "ignore" });
        running = child;
        child.unref();
        child.on("error", (error) => {
          if (running === child) running = undefined;
          console.error("Can't keep the Mac awake.", error);
        });
        child.once("exit", () => {
          if (running === child) running = undefined;
        });
      } catch (error) {
        console.error("Can't keep the Mac awake.", error);
      }
    }

    active.add(signal);
    const release = () => {
      signal.removeEventListener("abort", release);
      if (!active.delete(signal) || active.size) return;
      const child = running;
      running = undefined;
      try {
        child?.kill();
      } catch (error) {
        console.error("Can't stop caffeinate.", error);
      }
    };
    signal.addEventListener("abort", release);
    return { [Symbol.dispose]: release };
  };
}
