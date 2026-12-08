import { RANGES, setParams } from "../lib/router.js";

/** Segmented 7d / 30d / 90d control; stores the choice in `?days=`. */
export const RangePicker = ({ days }: { days: number }) => (
  <fieldset className="range" aria-label="Time range">
    {RANGES.map((r) => (
      <button
        key={r}
        type="button"
        title={`Last ${r} days`}
        aria-pressed={r === days}
        onClick={() =>
          setParams({
            days: r === 30 ? undefined : String(r),
          })
        }
      >
        {r}d
      </button>
    ))}
  </fieldset>
);
