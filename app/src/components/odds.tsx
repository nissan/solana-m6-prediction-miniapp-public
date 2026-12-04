import { Meter, MeterIndicator, MeterTrack } from "@ui-sdk/react/meter";

import { percent } from "../lib/format";

/** The two sides' shares of the pooled money, as text either side of one bar for YES. */
export function Odds({ yes, no }: { yes: number; no: number }) {
  return (
    <div className="odds">
      <span>YES {percent(yes)}</span>
      <Meter value={yes * 100} min={0} max={100} aria-label={`Implied chance of YES: ${percent(yes)}`}>
        <MeterTrack>
          <MeterIndicator />
        </MeterTrack>
      </Meter>
      <span>NO {percent(no)}</span>
    </div>
  );
}
