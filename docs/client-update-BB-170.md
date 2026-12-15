# BB-170: Fixed-hours employees lose their absent days

**For:** the web client (cutoff review: List and Calendar).
**Server:** done (not yet released). No new endpoint, no schema change. Mobile: no change.

## What changed

Fixed-hours employees (BB-089, e.g. PadPro's Staff Supervisors) used to get their department's flat hours (80h) per cutoff, whatever their attendance. Now **80h is the cap**, and each **absent** rostered day comes off.

- **Daily rate:** 80h ÷ the employee's rostered days in the cutoff. 10 rostered days → 8h a day. Full attendance is always exactly 80h.
- **Absent day:** a day that has **all** of the following:
  - it's on the employee's **roster** (a shift that isn't cancelled);
  - it's **over**: days before today count, today and later don't yet;
  - there's **no punch** that day (any punch counts, including an auto-excluded or still-open one);
  - there's **no paid leave** that day;
  - it's **not an Identified Holiday Leave** for that employee (BB-169, coming later; until then, no day is a holiday leave).
- **Unpaid leave** on a rostered day counts as absent. A day that is partly paid and partly unpaid leave loses only the unpaid share.
- **No roster in the cutoff:** the employee stays at 80h, flagged as "no schedule".
- **Manual hours** (an admin edited the hours) are **never recalculated**. The admin can switch the row back to the calculated value.
- **Locked and processed cutoffs keep their stored hours.**
- **Days off are unchanged:** a punch on a day with no shift is still off-day work, approvable as OT.

## API

### `GET /api/cutoff-periods/:id/approvals`: each `fixedHours[]` row gets `absences`

```json
{
  "id": "…", "userId": "…", "status": "approved",
  "hours": 64, "leaveHours": 0, "regularHours": 64,
  "editedBy": null, "editedAt": null, "notes": null,
  "absences": {
    "baseHours": 80,
    "rosteredDays": 10,
    "dailyRate": 8,
    "absentDates": [
      { "date": "2026-12-11", "reason": "no_punch",            "deductedHours": 8 },
      { "date": "2026-12-15", "reason": "unpaid_leave",        "deductedHours": 8 },
      { "date": "2026-12-16", "reason": "partly_unpaid_leave", "deductedHours": 3.2 }
    ],
    "deductedHours": 19.2,
    "hours": 60.8,
    "noSchedule": false,
    "countedThrough": "2026-12-14",
    "manualOverride": false
  }
}
```

- `hours` (on the row) is what is paid. Without a manual override it equals `absences.hours`.
- `absences` is `null` on locked or processed cutoffs. Show the stored `hours` only.
- `countedThrough`: the last day counted (yesterday, or the period end). Later days aren't checked yet.
- `reason`: `no_punch`, `unpaid_leave` or `partly_unpaid_leave`.
- `noSchedule: true` means no roster in the cutoff: `hours` = `baseHours` and `absentDates` is empty.
- `manualOverride: true` means an admin set `hours` by hand. `absences.hours` is what the calculation would give.

### `PATCH /api/cutoff-periods/:id/fixed-hours/:fixedHoursId`

| Body | Effect |
|---|---|
| `{ "hours": 72, "notes": "…" }` | Manual override, as before. The row is no longer recalculated. |
| `{ "auto": true }` (new) | Removes the override. `hours` goes back to the calculated value; the response includes `absences`. |

Both work on open cutoffs only (otherwise `400`).

## UI (fixed-hours card / row, List and Calendar)

1. **Hours line:**
   - with absences: "**80h − 2 absent days (16h) = 64h**";
   - full attendance: "80h · no absences".
2. **Absent dates:** a short list under the hours, e.g. "Fri Dec 11 · no punch · −8h", "Tue Dec 15 · unpaid leave · −8h". In the Calendar, mark those days in the employee's month with an **"Absent −8h"** chip.
3. **"Counted through Dec 14"** in small grey text while the cutoff is still running, so it's clear later days aren't checked yet.
4. **No schedule:** "80h · no roster in this cutoff, absences can't be checked", in amber.
5. **Manual override:**
   - show "Set by {editor} · calculated: 64h";
   - add a **"Use calculated hours"** button that sends `{ auto: true }`.
6. **Edit hours** (existing) stays as is. Add a hint that a manual value stops the automatic recalculation.
7. **Paid leave** is still part of the hours (`leaveHours` / `regularHours` as before).

## Employee header for fixed-hours employees

**Seen 2026-12-15:** PadPro, Peter Magtagad, Staff Supervisor, Dec 9 – 22 (and the locked Nov 25 – Dec 8). The header shows **Approved 0h · Waiting 0h · OT to decide 0h · Clocked 6.8h** while the card above the calendar says 80h. His punches are auto-excluded (the fixed hours cover them), so the header adds up to 0h even though he's paid 80h.

**Fix:** for a fixed-hours employee, the header shows what is paid.

| Header box | Show |
|---|---|
| **Approved** | The row's `hours`, e.g. **80h**, or **64h** after absences. Add the label "fixed", e.g. "80h fixed". |
| **Waiting** | Only off-day punches still pending (the ones with the note "Off-day work (BB-089) — paid as OT if approved"). Usually 0h. |
| **OT to decide** | Unchanged: pending OT blocks, which for these employees are off-day work only. |
| **Clocked** | Unchanged: the real punched hours, for attendance. |

- **Approved on open cutoffs** follows the calculated hours, so it changes when an absence is found.
- **On locked or processed cutoffs** it shows the stored `hours` (`absences` is `null` there).
- **Same rule in the employee list** on the right: "80h fixed" in place of "1 of 1 days approved", or next to it.
- **The week column's "Paying"** can stay at 0h per week. The fixed hours are per cutoff, not per week.
