import { useEffect, useRef, useState } from "react";
import { RecordingPresets, requestRecordingPermissionsAsync, setAudioModeAsync, useAudioRecorder } from "expo-audio";
import { Directory, File, Paths } from "expo-file-system";
import { useSharedValue, type SharedValue } from "react-native-reanimated";
import { VOICE_NOTE } from "@server/contract";
import { Dictation } from "../../modules/dictation/src";
import { problem } from "./alerts";
import type { Picked } from "./files";
import { haptics } from "./haptics";
import { quiet } from "./sound";
import { holdForDictation, onCall } from "./voice";

/** Whether this phone can turn speech into text, which takes iOS 26. */
export const canDictate = Dictation.isAvailable();

export type DictationState = "idle" | "listening" | "transcribing";

/** What the person said, with the sound of it when it was a voice note. */
export type Said = { words: string; sound: Picked | null };

/** How many of the latest loudness samples the waveform can draw. */
export const LEVEL_COUNT = 64;
const SILENT: number[] = Array(LEVEL_COUNT).fill(0);
// How often the recorder is asked how loud the voice is.
const SAMPLE_MS = 80;
const RECORDING = { ...RecordingPresets.HIGH_QUALITY, isMeteringEnabled: true };
// Quieter than this counts as silence.
const NOISE_FLOOR_DB = -60;
const NOISE_FLOOR = 10 ** (NOISE_FLOOR_DB / 20);

/**
 * The composer's microphone. `start` records the person's voice, and while
 * it does `levels` holds how loud the latest moments were, from 0 to 1, and
 * `seconds` how long it has run. `stop` turns the recording into text on the
 * phone and resolves with the words, or with nothing when there were none or
 * it didn't work, which the person is told. Started as a `note`, it keeps the
 * recording too, for the message to carry. `cancel` drops the recording, or
 * the text still being made from it. Any other recording is deleted.
 * It won't start while a voice call holds the microphone, and a call won't
 * start while it listens.
 */
export function useDictation(): {
  state: DictationState;
  levels: SharedValue<number[]>;
  seconds: number;
  note: boolean;
  /** Resolves to whether it listens. */
  start(note?: boolean): Promise<boolean>;
  stop(): Promise<Said | null>;
  cancel(): void;
} {
  const recorder = useAudioRecorder(RECORDING);
  const [state, setState] = useState<DictationState>("idle");
  const levels = useSharedValue(SILENT);
  const [seconds, setSeconds] = useState(0);
  const [note, setNote] = useState(false);
  const keeps = useRef(false);
  const recording = useRef(false);
  // The language is made ready while the person speaks, as the first use downloads it.
  const locale = useRef<Promise<string> | null>(null);
  // Counts cancels, so text made from a cancelled recording is dropped.
  const generation = useRef(0);

  // Whether it holds the microphone, from the moment it checks for a call until recording is off again.
  const holding = useRef(false);
  // Turns recording off, and only then lets a call have the microphone, so the change can't land in the call's audio.
  const giveBack = () => {
    holding.current = false;
    return setAudioModeAsync({ allowsRecording: false }).finally(() => holdForDictation(false));
  };
  // Leaving the screen while it holds the microphone gives it back. The recorder itself goes with the screen.
  useEffect(
    () => () => {
      if (holding.current) void giveBack().catch(() => {});
    },
    [],
  );

  // The levels change many times a second, so they skip React and go straight to the waveform.
  useEffect(() => {
    if (state !== "listening") return;
    const timer = setInterval(() => {
      const status = recorder.getStatus();
      levels.set([...levels.get().slice(1), loudness(status.metering)]);
      setSeconds(Math.floor(status.durationMillis / 1000));
    }, SAMPLE_MS);
    return () => clearInterval(timer);
  }, [state, recorder, levels]);

  // Stops the recorder and gives the microphone back, resolving with the recording.
  const release = async () => {
    recording.current = false;
    try {
      await recorder.stop();
    } finally {
      await giveBack();
    }
    return recorder.uri;
  };

  const start = async (asNote = false) => {
    if (onCall()) {
      problem("Couldn't start listening", new Error("Hang up the call to dictate."));
      return false;
    }
    quiet();
    keeps.current = asNote;
    setNote(asNote);
    holding.current = true;
    holdForDictation(true);
    try {
      const permission = await requestRecordingPermissionsAsync();
      if (!permission.granted) throw new Error("Allow Sidebots to use the microphone in Settings to dictate a message.");
      const preparing = Dictation.prepare();
      // A failure here is told when the person stops, with the recording's.
      preparing.catch(() => {});
      locale.current = preparing;
      // iOS records only in the mode that also plays with the ringer off.
      await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
      await recorder.prepareToRecordAsync();
      recorder.record();
      recording.current = true;
      levels.set(SILENT);
      setSeconds(0);
      setState("listening");
      haptics.listen();
      return true;
    } catch (failure) {
      void giveBack().catch(() => {});
      problem("Couldn't start listening", failure);
      return false;
    }
  };

  const stop = async () => {
    const run = generation.current;
    setState("transcribing");
    haptics.listen();
    let uri: string | null = null;
    try {
      uri = await release();
      if (!uri || !locale.current) return null;
      const words = await Dictation.transcribe(uri, await locale.current);
      if (run !== generation.current) return null;
      if (words) return { words, sound: keeps.current ? kept(uri) : null };
      if (keeps.current) problem("No voice note sent", new Error("Your phone didn't hear any words. Try again a little closer to the microphone."));
      return null;
    } catch (failure) {
      if (run === generation.current) problem("Couldn't turn that into text", failure);
      return null;
    } finally {
      if (uri) remove(uri);
      if (run === generation.current) setState("idle");
    }
  };

  const cancel = () => {
    generation.current += 1;
    setState("idle");
    // While text is being made, the recording is deleted once that settles.
    if (recording.current) void release().then((uri) => uri && remove(uri), () => {});
  };

  return { state, levels, seconds, note, start, stop, cancel };
}

/** A recorder reading in decibels as 0 for silence to 1 for full scale, spread so speech fills the range. */
function loudness(decibels: number | undefined): number {
  if (decibels === undefined || !Number.isFinite(decibels) || decibels <= NOISE_FLOOR_DB) return 0;
  if (decibels >= 0) return 1;
  return Math.sqrt((10 ** (decibels / 20) - NOISE_FLOOR) / (1 - NOISE_FLOOR));
}

/** A recording as the file a message carries, in a folder of its own, since every voice note has the same name. */
function kept(uri: string): Picked {
  const folder = new Directory(Paths.cache, "voice-notes", String(Date.now()));
  folder.create({ idempotent: true, intermediates: true });
  const file = new File(folder, VOICE_NOTE);
  new File(uri).copySync(file);
  return { uri: file.uri, name: VOICE_NOTE, type: "audio/mp4", size: file.size, photo: false };
}

function remove(uri: string) {
  try {
    const file = new File(uri);
    if (file.exists) file.delete();
  } catch {
    // The recording sits in the cache, which the phone clears in time.
  }
}
