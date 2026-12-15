# BB-171: PadPro Training is not overtime (web)

**No client change needed** (user, 2026-12-15). Server only: no SQL, no new endpoints, no mobile change. PadPro only; every other company keeps the BB-149 rule (Training counts toward OT).

## What the pages will show by themselves
- **Cutoff review, OT breakdown:** PadPro's Training rows are no longer in `otBlocks[].breakdown.days`, and `totalHours` / `otHours` leave them out. `trainingHours` (new, optional) holds their total. A cutoff processed before this change keeps its old breakdown, because that is what was paid.
- **Payroll Grid:** built by the server. Training total in TR, not in Regular or OT.

## Optional, wording only
- A fixed-hours employee's Training punch on a day off still has the tag "Off-day · OT". It is paid under TR.
- Any help text saying Training counts toward overtime (BB-149) is wrong for PadPro.
