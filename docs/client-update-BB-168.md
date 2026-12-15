# BB-168: Intelligent Leave Request (web hand-off)

Server built 2026-12-15. Needs `scripts/add-leave-day-trim-bb168.sql` + `prisma generate` + deploy. The mobile app needs the same form changes: `docs/mobile-update-BB-168.md`.

## The rule (user, 2026-12-15)
The employee never types times on a scheduled day: the system works out what the leave covers.

| The day has… | The leave covers |
|---|---|
| A shift, no punch | The whole shift (as before) |
| A shift + punches | **Only the part of the shift not worked**: punched 6:45–10:00 on a 6:45–2:45 shift → leave 10:00 AM – 2:45 PM, 4.75h |
| A shift, fully worked | Nothing: **refused** for that day |
| Still clocked in that day | **Refused** until they clock out |
| No shift | The company default / entered times, as before |

- Time outside the schedule is never leave.
- Driver/Aide: the leave uses the **rostered** shifts (Driver/Aide AM, Regular Shift, Driver/Aide PM). The shift checkboxes (BB-054 `excludedShiftIds`) pick which ones.
- **Leave notice rule (BB-160):** days the employee already punched are exempt, so leaving mid-day sick can be filed the same day.

## 1. Request form (web): use the per-day preview
`GET /api/leaves/affected-schedules?startDate=&endDate=&includeWeekends=&excludedShiftIds=id1,id2` (`excludedShiftIds` is new and optional, comma-separated). It now also returns:

```json
{
  "data": [ "…unchanged…" ],
  "punchOverlaps": [],
  "days": [{
    "date": "2026-12-24",
    "status": "partial",
    "scheduledHours": 8,
    "hours": 4.75,
    "shifts": [{ "shiftName": "Regular Shift", "start": "6:45 AM", "end": "2:45 PM", "hours": 8, "zoneLabel": "Los Angeles" }],
    "leave":  [{ "shiftName": "Regular Shift", "start": "10:00 AM", "end": "2:45 PM", "hours": 4.75, "zoneLabel": "Los Angeles" }],
    "punches": [{ "in": "6:45 AM", "out": "10:00 AM", "open": false }]
  }],
  "totalHours": 4.75,
  "refusedDays": []
}
```

Each shift in `data[]` now also has `startTimeLocal` / `endTimeLocal` ("8:00 AM"), `timeZone` and `zoneLabel`, in the shift's own zone. Show these as they are; never convert `startTime` / `endTime` in the browser (8:00 AM showed as 4:00 PM on a Manila computer). `LeaveLogs.jsx` already reads them.

`status` per day:
- `leave`: the whole shift;
- `partial`: part worked, the leave covers the rest;
- `worked`: the whole shift was worked (refused);
- `clocked_in`: still clocked in (refused);
- `default`: no shift, company default / entered times;
- `off`: nothing charged (weekend excluded, every shift deselected).

**Form changes:**
- Call the preview whenever the dates, the shift checkboxes or the weekend option change.
- **Hide the From/To time inputs when every day has a shift.** Show them only for days with no shift (status `default`), as today.
- **One line per day:**
  - `leave`: "Wed, Dec 24 · Regular Shift 6:45 AM – 2:45 PM · 8h"
  - `partial`: "Wed, Dec 24 · Leave **10:00 AM – 2:45 PM · 4.75h** (worked 6:45 – 10:00 AM)"
  - `worked`: red "You worked your whole shift on Dec 24, nothing to take"
  - `clocked_in`: red "You're still clocked in on Dec 24. Clock out first"
- **Total** = `totalHours`. Show it against the leave balance.
- **Disable Submit** while `refusedDays` isn't empty, and say which days to remove.

## 2. Submit errors (new)
`POST /api/leaves/submit`:

| HTTP | Code | When | Body |
|---|---|---|---|
| 409 | `LEAVE_DAY_WORKED` | a day's whole shift was worked | `message`, `days` (the plan entries) |
| 409 | `LEAVE_DAY_CLOCKED_IN` | still clocked in on a day | `message`, `days` |
| 400 | `LEAVE_NO_HOURS` | nothing to charge on any day | `message`, `days` |
| 409 | `LEAVE_OVERLAPS_PUNCH` | unchanged, now only for days **without** a shift | as before |
| 400 | `LEAVE_NOTICE_REQUIRED` | unchanged, but punched days are now exempt | as before |

## 3. Request details: per-day window
`GET /api/leaves/:id/days`: each day's `windows` now show **what the leave covers**, with punched time taken out (e.g. one window "10:00 AM – 2:45 PM, 4.75h"). New fields per day:
- `shortened` (bool), `shortenedAt`, `originalHours`: set when a punch was honored and the day was shortened (section 4).

In "Actual day-by-day outcome", show the time per day, replacing the single "Every day: Regular Shift · 8:00 AM–1:30 PM" line when the days differ:
- "Tue, Dec 24 · 10:00 AM – 2:45 PM · 4.75h · Paid"
- if shortened: "Tue, Dec 24 · 10:00 AM – 2:45 PM · 4.75h · Paid · shortened from 8h (worked 6:45 – 10:00 AM)"

**Pending requests (added after the 2026-12-15 test):** the same endpoint now also answers for `pending` / `pending_secondary`, with `preview: true`, `totalHours`, and per day `status`, `punches`, `windows` and `hours` (`isPaid` is null until approval). Call it for pending requests too, in both `LeaveLogs.jsx` and `EmployeesLeaveRequests.jsx`, and show "What this leave covers" in Request details with the times, the hours and "worked 4:20 – 4:26 AM".

## 3b. Findings from the 2026-12-15 test (client wording)
- **Request form, still clocked in:** the red line under the box says "Nothing to take on Dec 15. Change the dates to leave that day out." That's only right for `worked`. For `clocked_in` use "Clock out first to file leave for Dec 15."
- **Approve dialog:** "5 shifts · 4:00 AM – 5:00 PM" counts leave windows, not shifts (4 shifts, one split by a punch), and hides the gaps. Say "5 time blocks", or list them as the tooltip does.
- **Request form, several shifts:** the times appear twice (sentence + checkboxes). Show the sentence only when the day is `partial`.

## 4. Cutoff review (List + Calendar)
**A punch and a leave on the same day are no longer always a conflict.**
- **The leave covers only the time not worked** (filed through BB-168, or already shortened): **no conflict**.
  - The punch row's `leaveRecord.partOfDay = { window, hours }` (window may be null after an automatic shortening).
  - The day **also gets its leave row** (`leaves[]`) with `partOfDay` and `payableHours`.
  - Show both: "Punch 6:45 – 10:00 AM · Leave 10:00 AM – 2:45 PM (4.75h, Paid)". The day total = worked + paid leave.
- **The leave still charges time the employee worked** (a whole-day leave filed earlier, then part of the day worked): a conflict, as before. It follows the company setting **"Automatically resolve punch-vs-leave conflicts"**:
  - **on:** the punch is honored automatically and the leave day is **shortened** to the part of the shift not worked; the difference is refunded. If the whole shift was worked, the day is reverted (as before);
  - **off:** the approver chooses. **Honor punch** = shortened (or reverted if the whole shift was worked). **Honor leave** = the punch is excluded and the leave stays whole (unchanged).
- **Honor-punch response** (`PATCH …/approvals/:id/conflict`), new fields in `data`:
  - `leaveShortened` (bool), `keptHours`;
  - message e.g. "Punch honored. Leave shortened to 10:00 AM–2:45 PM (4.75h) — 3.25h returned to the employee's balance."
  - When shortened, `leaveReverted` is `false`: the day still counts as leave.
- **The decision sticks.** Reloading or Sync doesn't decide it again: after shortening, the leave fits the time not worked, so there's nothing left to conflict.

### 4b. Pay on a partly worked day (server, 2026-12-15): previews must follow
When approved leave covers part of a shift, the punch pays only what was worked in it:
- **Schedule** = the worked part of the shift, not the whole shift (that paid the leave's hours twice). None of it worked → 409 `SHIFT_ON_LEAVE`.
- **Raw:** no late / early-out grace on that shift.
- **No automatic lunch.** Only a punched lunch is deducted, at its real length. `lunchDeductionMinutes` already reflects it.

New in `/approvals`:
- `availableShifts[].onLeave` = `null` or `{ workedStart, workedEnd, workedHours }`;
- `segmentOnLeave` (Driver/Aide rows), same shape.

**Client (`staffAnalysis`, the segment rows, the List and the B&C picker):** when `onLeave` is set, Schedule hours = `workedHours` minus the punched lunch, and Actual has no grace. When `workedHours` is 0, disable Schedule for that shift: "On leave". Replace "Pays the full 8:00 – 10:00 AM shift" with "Pays the time worked; the leave pays the rest".

**Which shift is shown:** on a day with several shifts, use `suggestedShift` first (a 4:20 AM punch showed the 8:00 – 10:00 AM shift). `/api/timelogs` now puts the matching shift first in `userShifts`, which `buildShiftMap` reads; a shift with "regular" in its name still wins there, so `buildShiftMap` should use `userShift` (the match) first for non Driver/Aide punches.

**Week total:** Tue Dec 15 showed 10.91h (9.91h leave + 1h schedule). It should be about 10h (9.91h leave + 0.09h worked).

### 4c. Shorter leave line (user, 2026-12-15)
The day header lists every leave time: "Sick Leave 4:00 AM–4:20 AM, 4:26 AM–7:00 AM, 8:00 AM–10:00 AM, … (9.91h) · Paid". Too long to read.
- **Day header and List row:** "Sick Leave · 9.91h · Paid". With a single time block, keep it: "Sick Leave 10:00 AM – 2:45 PM · 4.75h · Paid". Two or more blocks: no times.
- **Details → Sick Leave → Covers:** keep the full list, one block per line.
- Same data as now (`partOfDay.window` is comma-separated, `partOfDay.hours`); no server change.
- **"late 20m" / "left 2h 34m early":** on a shift with `onLeave` set, the leave covers that time. Show "covered by leave" in grey instead of red, and leave "late 20m" off the day cell.

### 4d. "Which shift is this?" modal (user, 2026-12-15)
Picking a shift that's fully on leave is refused only after the click, in a toast (`SHIFT_ON_LEAVE`). The modal should show it first. Each shift in `availableShifts[]` has `onLeave`:
- `onLeave.workedHours === 0` → **disabled**, grey, with "On leave · already paid".
- `onLeave.workedHours > 0` → selectable, with "Pays 0.09h worked · the leave pays the rest".
- `onLeave` null → as today.
- If only one shift can be picked, skip the modal and send that shift's id.
- Text: "Scheduled pays the full shift you pick." → when any shift has `onLeave`: "Scheduled pays the time worked in the shift you pick. Leave pays the rest."
- Keep the toast for the 409, in case the page is out of date.
- Same for the List's shift picker. The server now sends the shifts earliest first; keep that order.

## 5. Payroll Grid
On locked cutoffs, SL now counts a leave day's paid hours even when the day has a punch (the shortened hours). Nothing to change on the client.
