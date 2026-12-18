import { EventEmitter } from "node:events";
import { existsSync, writeFileSync } from "node:fs";
import { PassThrough } from "node:stream";
import { afterEach, expect, test, vi } from "vitest";
import { dictation } from "../src/main/dictation.ts";
import { insertDictation } from "../src/renderer/chat/dictation.ts";

const { access, spawn } = vi.hoisted(() => ({ access: vi.fn(), spawn: vi.fn() }));
vi.mock("electron", () => ({ app: { getAppPath: () => "/desktop" }, systemPreferences: { askForMediaAccess: access } }));
vi.mock("node:child_process", () => ({ spawn }));

afterEach(() => {
  dictation.cancel();
  vi.resetAllMocks();
});

function helper() {
  const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), kill: vi.fn() });
  spawn.mockReturnValueOnce(child);
  access.mockResolvedValueOnce(true);
  return child;
}

test.runIf(process.platform === "darwin")("permission denial and cancellation during the prompt never open a microphone", async () => {
  access.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  await expect(dictation.start(false, vi.fn())).rejects.toThrow("Privacy & Security");
  expect(access).toHaveBeenCalledWith("microphone");
  const pending = dictation.start(false, vi.fn());
  dictation.cancel();
  await expect(pending).resolves.toBeNull();
  expect(spawn).not.toHaveBeenCalled();
});

test.runIf(process.platform === "darwin")("stop waits for the final transcript and keeps status lines out of the draft", async () => {
  const child = helper();
  const status = vi.fn();
  const transcript = dictation.start(false, status);
  await Promise.resolve();
  child.stdout.write("downloading\nliste");
  child.stdout.write("ning\n");
  expect(status.mock.calls).toEqual([["downloading"], ["listening"]]);
  await expect(dictation.start(false, status)).rejects.toThrow("already running");
  dictation.stop();
  dictation.stop();
  expect(child.stdin.read().toString()).toBe("stop\n");
  child.stdout.end("listening\n");
  child.emit("close", 0);
  await expect(transcript).resolves.toEqual({ text: "listening", audio: null });
});

test.runIf(process.platform === "darwin")("a cancelled helper can't write or cancel a new chat's dictation", async () => {
  const old = helper();
  const status = vi.fn();
  const pending = dictation.start(false, status);
  await Promise.resolve();
  dictation.cancel();
  expect(old.kill).toHaveBeenCalledOnce();
  const next = helper();
  const current = dictation.start(false, status);
  old.stdout.end("listening\nold text\n");
  old.emit("close", 0);
  await expect(pending).resolves.toBeNull();
  expect(status).not.toHaveBeenCalled();
  next.stdout.end("listening\nDidn't hear any speech.\n");
  dictation.stop();
  next.emit("close", 1);
  await expect(current).rejects.toThrow("Didn't hear any speech.");
  expect(next.stdin.read().toString()).toBe("stop\n");
});

test.runIf(process.platform === "darwin")("a voice note comes with its sound, and leaves no copy of it behind", async () => {
  const child = helper();
  const pending = dictation.start(true, vi.fn());
  await Promise.resolve();
  const [file] = spawn.mock.calls[0]![1] as [string];
  writeFileSync(file, "the sound");
  dictation.stop();
  child.stdout.end("listening\nHello\n");
  child.emit("close", 0);
  const said = await pending;
  expect(said?.text).toBe("Hello");
  expect(Buffer.from(said!.audio!).toString()).toBe("the sound");
  expect(existsSync(file)).toBe(false);
});

test.each([
  ["", 0, 0, "Hello"],
  ["Already typed", 13, 13, "Already typed Hello"],
  ["First, world!", 7, 7, "First, Hello world!"],
  ["First\nreplace.", 6, 13, "First\nHello."],
] as const)("dictation uses the latest draft and selection in %j", (value, selectionStart, selectionEnd, expected) => {
  const field = {
    value, selectionStart, selectionEnd,
    setRangeText(text: string, start: number, end: number, mode: string) {
      expect(mode).toBe("end");
      expect(value.slice(0, start) + text + value.slice(end)).toBe(expected);
    },
  };
  expect.assertions(2);
  insertDictation(field as HTMLTextAreaElement, "Hello");
});
