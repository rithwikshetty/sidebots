import { Stack, useRouter } from "expo-router";

/**
 * What the scroll view of a sheet that takes typing is given: it makes room
 * for the keyboard, and a drag lowers it. `scrollToOverflowEnabled` keeps the
 * page below the bar as the keyboard comes up, where React Native otherwise
 * rests it at the scroll view's top edge, under the bar.
 */
export const TYPING_SCROLL = { automaticallyAdjustKeyboardInsets: true, scrollToOverflowEnabled: true, keyboardShouldPersistTaps: "handled", keyboardDismissMode: "on-drag" } as const;

/** Done, at the right of a sheet's bar, which closes the sheet. */
export function SheetDone() {
  const router = useRouter();
  return (
    <Stack.Toolbar placement="right">
      <Stack.Toolbar.Button onPress={() => router.back()}>Done</Stack.Toolbar.Button>
    </Stack.Toolbar>
  );
}

/**
 * Cancel and Save, at the left and right of the bar of a sheet that edits
 * something. Cancel closes the sheet unless `onCancel` says what it does
 * instead. A sheet with nothing to save yet leaves `onSave` out.
 */
export function SheetEdits({ busy = false, canSave = true, onCancel, onSave }: { busy?: boolean; canSave?: boolean; onCancel?: () => void; onSave?: () => void }) {
  const router = useRouter();
  return (
    <>
      <Stack.Toolbar placement="left">
        <Stack.Toolbar.Button disabled={busy} onPress={onCancel ?? (() => router.back())}>Cancel</Stack.Toolbar.Button>
      </Stack.Toolbar>
      <Stack.Toolbar placement="right">
        <Stack.Toolbar.Button variant="done" hidden={!onSave} disabled={busy || !canSave} onPress={onSave}>Save</Stack.Toolbar.Button>
      </Stack.Toolbar>
    </>
  );
}
