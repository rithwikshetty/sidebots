import { SegmentedControl } from "@expo/ui/community/segmented-control";

/** One choice out of a few, as the system's segmented control: an agent's tabs, a list's filter, a measure. */
export function Choices<Id extends string>({
  options,
  value,
  onChange,
}: {
  options: Partial<Record<Id, string>>;
  value: Id;
  onChange: (value: Id) => void;
}) {
  const ids = Object.keys(options) as Id[];
  return (
    <SegmentedControl
      values={ids.map((id) => options[id] ?? id)}
      selectedIndex={ids.indexOf(value)}
      onChange={({ nativeEvent }) => onChange(ids[nativeEvent.selectedSegmentIndex])}
    />
  );
}
