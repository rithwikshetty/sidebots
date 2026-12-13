import { requireNativeModule } from "expo";

type CallAudioModule = {
  /** Makes the next call's audio session play through the loudspeaker, or a connected headset. Call it before the microphone opens. */
  prepare(): void;
};

export const CallAudio = requireNativeModule<CallAudioModule>("CallAudio");
