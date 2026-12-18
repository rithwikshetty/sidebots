import { useLocalSearchParams } from "expo-router";
import { PairScanner } from "@/components/PairScanner";
import { keepPairing, requestPairing } from "@/lib/api";

/**
 * The scanner that pairs a phone with its first computer, opened from the
 * welcome screen. A pairing link opened anywhere on the phone lands here and
 * pairs the same way. Once paired, the screen that names the computer takes
 * its place.
 */
export default function Pair() {
  const { host, code } = useLocalSearchParams<{ host?: string; code?: string }>();
  return <PairScanner computer="your computer" opened={host && code ? { host, code } : undefined} onPair={async (target) => keepPairing(await requestPairing(target))} />;
}
