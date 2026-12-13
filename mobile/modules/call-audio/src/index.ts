import { requireNativeModule } from "expo";

type CallAudioModule = {
  prepare(): void;
};

export const CallAudio = requireNativeModule<CallAudioModule>("CallAudio");
