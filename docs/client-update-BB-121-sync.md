# Client update — BB-121: Sync with live steps, shift picker list, "no shift" rule

**Server:** built 2026-11-27, uncommitted, for local testing. **Web only:** no mobile change.
**Schema:** none for this part. The approval columns `approvalMode` / `approvedShiftId` are already in
via `scripts/add-approval-mode-shift-bb121.sql`.
**Terms:** `docs/CUTOFF_PAGE_GLOSSARY.md`.

## 1. Sync Records as a job with steps

### What Sync does (unchanged meaning)
1. Finds people with punches in this cutoff who had no rows yet.
2. Creates **pending** rows for punches not yet listed.
3. Recalculates every punch of the **cutoff's people** with the current settings, restores approved hours, then recomputes OT.

Sync never approves anything and never changes times.

### Start it
```http
POST /api/cutoff-periods/:id/sync?async=1      → 202
```
```json
{ "message": "Sync started.", "data": { "syncId": "…", "status": "running", "startedAt": "…", "since": "…", "finishedAt": null, "error": null, "steps": [ … ] } }
```
- **A second call while one runs** returns the **same job** (202, "Sync already running.").
- **`since`:** when the previous Sync of this cutoff finished, or `null` if never synced.
- **Old call:** without `?async=1` it still works as before and waits until done, returning `{ created, total, recomputed, recomputeFailed, otRecomputed }`. If a sync is already running it now returns **409 `SYNC_IN_PROGRESS`**. Keep using it until the panel ships.
- **Who:** **admins and superadmins only** (B. Buddy included), as today. Supervisors can't sync; hide the button for them.
- **When:** locked and processed cutoffs stay refused (400).

### Follow it
```http
GET /api/cutoff-periods/:id/sync/:syncId     → 200 { data: job }
GET /api/cutoff-periods/:id/sync/current     → 200 { data: job | null }   (running, or the latest one kept)
```
- **Poll every 3 s**, not 1.5. Every request is written to the request log.
- Use `current` after a page reload to re-attach to a running sync.
- **404 `SYNC_NOT_FOUND`:** jobs live in server memory and are kept 10 min after they finish. A server restart mid-sync loses the job. Show **"Sync was interrupted. Run it again."**, not an endless spinner.

```json
{
  "syncId": "…", "status": "running", "since": "2026-11-27T01:58:00Z", "startedAt": "…", "finishedAt": null, "error": null,
  "steps": [
    { "key": "employees",   "status": "done",    "count": 1,
      "items": [{ "id": "…", "name": "Mara Lopez", "addedAt": "2026-11-20T…" }] },
    { "key": "punches",     "status": "done",    "count": 12 },
    { "key": "recalculate", "status": "running", "done": 120, "total": 340,
      "recomputed": 118, "failed": 2, "otChanged": null }
  ]
}
```

| Step | Meaning | Progress |
|---|---|---|
| `employees` | New to this cutoff: punches in the period, no rows before this sync. Real people only. `addedAt` = account created. | waiting → done |
| `punches` | New pending rows created. | waiting → done (one database call, **no bar**) |
| `recalculate` | Punches recalculated: `done` / `total` (**the bar**), `recomputed`, `failed`. At the end `otChanged` = OT blocks that changed (new, removed, or hours/status changed, i.e. back to pending). | waiting → running → done |

- **Job `status`:** `running | done | failed`. On `failed`, `error` holds a message to show. Finished steps stay `done`, and the running step shows `failed`.
- **When done:** reload `/approvals` once. Summary line, e.g. "1 new employee · 12 new punches · 340 recalculated · OT changed on 3".

### Last synced
`GET /api/cutoff-periods` (each period) and `GET /api/cutoff-periods/:id` now return:
```json
"lastSync": { "at": "2026-11-27T01:58:00Z", "by": { "id": "…", "name": "Jane Cruz" }, "bySupport": false, "supportCode": null }
```
- `null` until the first Sync on the new code.
- Support shows as "B. Buddy (123)", same as History.
- Sync runs are **not** listed in `statusHistory` (History stays status changes only).
- Opening a brand-new cutoff, which auto-creates its rows, does **not** count as a Sync.

### Actions while a sync runs (Option A)
Every write on **that cutoff** returns **409**:
```json
{ "message": "Sync is running on this cutoff. Actions are paused until it finishes.", "code": "SYNC_IN_PROGRESS", "syncId": "…" }
```
Applies to:
- approve / exclude (single and bulk), reset, set punch type, Honor Punch / Keep Leave;
- OT block decisions, fixed-hours edits;
- status change (lock / process), reopen, finalize, delete.

Viewing stays open. The page should disable action buttons with "Paused until sync finishes", and still handle the 409 if a click races the job.

### Fixed in Sync (server)
- **Scope:** a department cutoff used to recalculate the **whole company's** punches. For other departments' approved punches, it overwrote their net hours and never restored them. Now only the cutoff's people are recalculated, so `total` is the real count.
- **Driver/Aide:** after the recalculation, approved hours are now restored for AM-only and PM-only days too (before: full days only).

## 2. Shift picker list: `availableShifts` for every company
Each row of `GET /api/cutoff-periods/:id/approvals` now has `availableShifts`, for **every** company (before: B&C only):
```json
"availableShifts": [
  { "id": "…", "shiftName": "Whole Day 2", "startTime": "07:30", "endTime": "17:30", "timeZone": null, "crossesMidnight": false }
]
```
- **Same rule as the approval:** a shift belongs to its date **in the shift's own zone**. A Manila shift on Thu Nov 26 sits on the LA Wed Nov 25 punch. DayCare also falls back to the recurring schedule.
- **Times** are the shift's own clock ("HH:mm", in `timeZone`, null = company zone). Show them in the company zone, with the shift-zone times in small text, as agreed.
- **0 shifts:** grey out **Scheduled** only, with "No shift found for this day. Add the shift first, then approve." **Raw, Edit and Exclude stay available.**
- **1 shift:** no picker needed. Sending its `id` as `shiftId` is fine.
- **2 or more:** open the picker and send the chosen `id` as `shiftId`.
- **B&C:** the same list, now in the shift's zone and with `timeZone` / `crossesMidnight` added. Their picker keeps working.

## 3. Scheduled with no shift → refused
`PATCH /:id/approvals/:approvalId` with Scheduled on a day without a shift returns **400 `NO_SHIFT_FOR_DAY`** (DayCare). Before, it quietly paid the real times.

Bulk Scheduled leaves those punches pending and returns them in `data.noShift`, next to `data.needsShiftPick` (multi-shift days).

All approve errors are `{ message, code }`:

| Code | When |
|---|---|
| `NO_SHIFT_FOR_DAY` | Scheduled, no shift that day |
| `SHIFT_REQUIRED` | Scheduled on a multi-shift day without `shiftId` |
| `SHIFT_NOT_ON_DAY` | `shiftId` isn't one of that day's shifts |
| `EDIT_REASON_REQUIRED` | Edit without a 5–500 character reason |
| `SYNC_IN_PROGRESS` | (409) a sync is running on the cutoff |

## 4. Answers to your five questions
1. **Shift list:** done on the server: `availableShifts` for every company (section 2). Don't build it from `/api/timelogs`.
2. **Early Clock-Out Grace:** `GET /api/company-settings` already returns `earlyClockOutGraceMinutes`. Use it; 20 is only the fallback if it's empty.
3. **Older approved rows** (no `approvalMode`): show **"✓ Approved"**, no guessing.
4. **List page:**
   - **Edit reason:** needed on both pages, because the server enforces it.
   - **"Scheduled · shift name" label:** Calendar first, List later (not blocking).
   - **Shift picker and the "no shift" grey-out:** both pages, since Scheduled is shared.
5. **SQL + `prisma generate`:** done (Carlo). Restart the local server before testing.

## 5. Still open (not in this update)
- **B&C Scheduled** still cuts and doesn't fill. Switching it to "full shift, period" waits for B&C's confirmation.
- **Honor Punch** on a DayCare regular punch still uses the old cut rule.
- **Calendar previews** must follow the server rules in `CUTOFF_PAGE_GLOSSARY.md` section 5. The server is the source; the preview only mirrors it.
