import { NativeModule, requireNativeModule } from "expo";

declare class QuickActionsModule extends NativeModule<{ onDictate(): void }> {
  /** Takes the request to dictate that Siri, Control Center or the Action Button left, if one came in the last minute: the id of the agent it is for, or "" when it named none. */
  takeDictation(): string | null;
  /** Has the Today widget look again, and tells Siri the agents' names. */
  agentsChanged(): void;
}

/** What is asked of the app from outside it. */
export const QuickActions = requireNativeModule<QuickActionsModule>("QuickActions");
