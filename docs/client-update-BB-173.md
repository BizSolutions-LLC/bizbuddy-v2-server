# Client update: BB-173, edit the Patient Roster by drag and drop

**Status 2026-12-15: server built (uncommitted, not tested yet).** Confirmed by the user: anyone who can view the roster can edit it (admin, supervisor, superadmin, B. Buddy), past and punched shifts are closed, Patients view only.
**Schema change:** none. **Mobile:** none.
**Screen:** Schedules → Roster → **Patients** (`SchedulesPatientRosterView.jsx`), only with Patient billing on (BB-154 / BB-159).

## 1. More room: "Expand"
- Add an **Expand** button (lucide `Maximize2`) at the right end of the toolbar. It opens the roster over the whole window (`fixed inset-0 z-50 bg-background`), with the toolbar fixed at the top and the grid scrolling under it.
- **Exit** with `Minimize2` or **Esc**. If there are unsaved changes, Esc leaves the expanded view but keeps them.
- Don't force it or ask each time: people often only want to look. Remember the last choice in `localStorage`. **Clicking "Edit roster" expands automatically**, since the employee panel needs the width.
- Use this overlay, not the browser's `requestFullscreen()`: that hides the browser tabs, and dialogs or toasts outside the element don't show.

## 2. Zoom: add "Fit"
Density becomes **Comfortable | Compact | Fit**.
- Fit: all day columns share the available width (`table-fixed w-full`, no column min-width), names at 10px, truncated with the full name in the tooltip.
- 1 week should then fit without sideways scrolling; 2 weeks fits when expanded.
- Keep the patient/slot column and the date header sticky. Don't go below 10px; don't use CSS `zoom` / `scale` (it breaks sticky cells and drag positions).

## 3. Edit mode
View mode stays as it is today. An **Edit roster** button turns on editing.

```
[ Edit roster ]  →  3 unsaved changes   [Discard]  [Save changes]
┌ Grid ──────────────────────────────┐ ┌ Available employees ───────┐
│ 8a–10a   Needs cover               │ │ Mike A. · 8a–10a · Tue 15  │
│          SL · Jordan B. (locked)   │ │ Search…                    │
│          + Ana R. (new)            │ │ FREE (4)                   │
│                                    │ │  Ana R.  Care · 24h → 26h  │
│                                    │ │ CHECK FIRST (1)            │
│                                    │ │  Leo P.  42h this week     │
│                                    │ │ NOT AVAILABLE (6) ▸        │
└────────────────────────────────────┘ └────────────────────────────┘
```

1. **Click a cell** (or its "Needs cover") to select it. The right panel lists employees for that slot and day, in the three groups the server returns.
2. **Drag an employee from the panel to a cell** = add. A **click on the employee** does the same for the selected cell (touch, keyboard).
3. **Drag a name to another cell** = move that assignment (another day, slot or patient).
4. **× on a name** = remove that assignment.
5. Nothing is saved until **Save changes**. New / moved names: dashed orange border; removed: struck through. Warn before leaving the page, changing week, department or view with unsaved changes.

Rules:
- **An employee on leave can't be dragged or removed** (approved or pending). Their leave is calculated from that shift. A replacement is **added next to** them, and "Needs cover" disappears once someone not on leave is in the cell.
- Rows whose `editable` is false can't be dragged or removed; show `lockedReason` as a tooltip. Cells whose day is in `lockedDates` can't receive drops.
- Dragging over a cell: green = allowed, red = locked. The server has the final say on Save.
- The panel doesn't know about unsaved changes. Mark someone already placed in this draft at an overlapping time as "Already added in your changes".
- The panel always lists the whole company. **Entering edit mode sets the department filter to All departments** and disables it: with a filter on, a replacement from another department wouldn't show and the cell would still read "Needs cover".

**Library:** none is installed. Suggested `@dnd-kit/core` (mouse, touch and keyboard). Native HTML drag events don't work on touch screens. Don't use fullscreen or drag on phones: there, use select cell → tap employee.

## 4. Messages
| Case | Text |
|---|---|
| Saved | "Roster updated. 2 employees were notified." |
| 409 `ROSTER_CHANGES_REFUSED` | Keep the draft, mark each failed change red with its `message`. "Nothing was saved. Fix the marked changes and save again." |
| Nobody free | "No one is free for this shift." Open the Check first group. |

After a successful save, reload the roster from the server. Don't compute totals on the client.

## 5. Server contract

### 5a. `GET /api/usershifts/patient-roster`: new fields
- `lockedDates: ["2026-12-13", …]`: days that can't be edited (before today, company time). A shift that already ended today is refused too: `slot.locked` in 5b.
- Each employee in a cell: `editable: true|false`, `lockedReason: "PAST" | "PUNCHED" | "ON_LEAVE" | null`.

### 5b. `GET /api/usershifts/patient-roster/available?shiftId=&date=YYYY-MM-DD[&startTime=HH:mm&endTime=HH:mm]`
Roles: admin, supervisor, superadmin. `startTime` / `endTime` only for a slot with `custom: true`.
```json
{ "data": {
  "slot": { "shiftId": "…", "date": "2026-12-15", "timeLabel": "8:00 AM – 10:00 AM", "hours": 2, "locked": false },
  "employees": [{
    "userId": "…", "name": "Ana Reyes", "firstName": "Ana", "lastName": "Reyes",
    "department": { "id": "…", "name": "Care" },
    "group": "free",
    "reasons": [],
    "weekHours": 24, "weekHoursAfter": 26,
    "knowsPatient": true
  }]
} }
```
- `group`: `free` | `check` | `unavailable`.
- `reasons[]` = `{ code, text }`, text ready to show:
  - `check`: `OVER_40H` ("42h this week with this shift").
  - `unavailable` (can't be dropped): `ON_LEAVE`, `PENDING_LEAVE` ("Sick Leave pending approval": a shift added that day would be counted into the leave request), `SHIFT_OVERLAP` ("Already on 9:00 AM – 12:00 PM"), `ALREADY_ON_SLOT`.
- `weekHours`: scheduled shift hours, Sunday to Saturday, no lunch deduction.
- `knowsPatient`: was scheduled with this patient in the last 60 days. Show a small "Knows patient" tag.
- Sorted by the server: free first, knows the patient first, then fewest hours. Keep that order.

### 5c. `POST /api/usershifts/patient-roster/changes`
```json
{ "changes": [
  { "ref": "c1", "action": "add",    "userId": "…", "shiftId": "…", "date": "2026-12-15" },
  { "ref": "c2", "action": "move",   "userShiftId": "…", "shiftId": "…", "date": "2026-12-16" },
  { "ref": "c3", "action": "remove", "userShiftId": "…" }
] }
```
- `ref`: your own id, returned with errors. At most 100 changes. For a `custom` slot also send `startTime` / `endTime`.
- **All or nothing.** 200: `{ data: { added, moved, removed, notified } }`.
- 409 `ROSTER_CHANGES_REFUSED`: `{ errors: [{ ref, code, message }] }`, codes: the `unavailable` reasons above, plus `PAST_DATE`, `HAS_PUNCH`, `ON_LEAVE_LOCKED`, `PATIENT_INACTIVE`, `NOT_FOUND` (changed by someone else meanwhile).
- Other errors (400 `INVALID_QUERY`, 403 `PATIENT_BILLING_OFF`, 500) have a `message` and no `errors`. Keep the draft.
- The server re-checks everything, and each affected employee gets **one** notification per save.

Don't use `PUT /api/usershifts/:id` or `POST /api/shift-assignments/assign` for this: the first has no overlap or leave check and can't change the day, the second sends a notification per call and doesn't check leave.

## 6. Good to know
- A moved or added assignment is a one-off and survives a later edit of the recurring schedule. But that edit **recreates the schedule's own shifts**, so a moved or removed one comes back on its old day. Show once in edit mode: "Changes apply to these days only. The recurring schedule stays the same."
- Dropping on an empty cell of an existing row is allowed. A new time row still needs a shift template.
- Employees view: stays view only in this ticket.

## 7. Test (Little Sprouts)
1. Tue 15, 8a–10a "Needs cover": select it, add someone free, save → both names show, "Needs cover" is gone, the person on leave keeps their leave hours.
2. Someone already on an overlapping shift is under Not available with the time.
3. Someone with pending leave that day is under Not available.
4. Move a name to another day, Discard → back as it was. Again, Save → it stays after a reload.
5. Past day, a punched shift and a person on leave can't be moved.
6. Two windows: remove a name in one, move it in the other → "Nothing was saved", draft kept.
7. Expand, Esc, Fit with 1 and 2 weeks, and a tablet.
