import { useId } from "preact/hooks";
import type { JSX } from "preact";

/** A row of choices with one pressed: `aria-pressed` buttons, since a pick applies on click. */
export function Segmented<T extends string>(props: {
  label: string;
  options: readonly T[];
  value: T;
  onPick: (value: T) => void;
  /** Extra text for an option, shown as its title and read as its description. */
  describe?: (option: T) => string | undefined;
}): JSX.Element {
  const labelId = useId();
  return (
    <div class="seg-field">
      <span class="seg-label" id={labelId}>
        {props.label}
      </span>
      <div class="seg" role="group" aria-labelledby={labelId}>
        {props.options.map((opt) => {
          const gloss = props.describe?.(opt);
          return (
            <button
              key={opt}
              type="button"
              aria-pressed={opt === props.value}
              aria-description={gloss}
              title={gloss}
              onClick={() => props.onPick(opt)}
            >
              {opt}
            </button>
          );
        })}
      </div>
    </div>
  );
}
