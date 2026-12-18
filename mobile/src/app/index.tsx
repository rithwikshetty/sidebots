import { useEffect } from "react";
import { usePathname, useRouter } from "expo-router";
import { Today } from "@/components/Today";
import { useActivities } from "@/lib/activity";
import { useFresh } from "@/lib/api";
import { useSplit } from "@/lib/layout";
import { openLastChat, useChatOnScreen, usePush } from "@/lib/push";
import { useQuickActions } from "@/lib/quickActions";
import { useAgents, useBehind } from "@/lib/state";

/**
 * The home screen, Today, under every chat. It keeps the app's notifications,
 * Live Activities and quick actions. A phone that has just paired first shows what it
 * paired with. In a window of one column the app opens on the chat the person
 * was last in, or their first agent's, unless a chat is already on its way,
 * as one a notification's tap opens; Today is where the side menu's Today
 * leads after that. A split window keeps the agents in their own column, and
 * shows Today beside them while no chat is open.
 */
export default function Home() {
  usePush();
  useActivities();
  useQuickActions();
  const split = useSplit();
  const agents = useAgents();
  const behind = useBehind();
  const open = useChatOnScreen();
  // While a sheet or a chat is over it, the home screen opens nothing.
  const inFront = usePathname() === "/";
  const router = useRouter();
  const fresh = useFresh();
  useEffect(() => {
    if (!inFront) return;
    if (fresh) router.push("/paired");
    else if (!split && !behind && !open) openLastChat(agents);
  }, [inFront, fresh, router, split, behind, open, agents]);
  return <Today />;
}
