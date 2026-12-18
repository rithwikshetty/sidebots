import { router } from "expo-router";
import { PairScanner } from "@/components/PairScanner";
import { addComputer } from "@/lib/api";

/** The scanner over Settings, which pairs the phone with one more computer. The phone stays on the one it is on, and the new one joins the list in Settings to switch to. */
export default function AddComputer() {
  return (
    <PairScanner
      computer="the other computer"
      onPair={async ({ host, code }) => {
        await addComputer(`sidebots://pair?host=${encodeURIComponent(host)}&code=${encodeURIComponent(code)}`);
        router.back();
      }}
    />
  );
}
