# BB-169: Holidays + Identified Holiday Leave (client hand-off)

Server built 2026-12-15. Needs the SQL `scripts/add-holiday-leave-bb169.sql` + `prisma generate` + deploy first.

## The rule (user, 2026-12-15)
- A holiday is a normal day unless the company marks it as **Holiday Leave** and picks who it applies to (departments and/or employees). On a holiday that isn't Holiday Leave, a rostered person with no punch is absent (or on leave), the same as any other day.
- Each recipient gets **their own rostered hours that day**: a 5.5h shift gives 5.5h. A Driver/Aide gets all their assigned shifts added up. Someone with nothing rostered gets nothing (shown as "skipped").
- HL is **paid whether or not they work**. Hours worked that day are paid on top. **Only worked hours count toward overtime.**
- **Fixed-hours employees:** HL is already inside the fixed rate. The holiday is just not deducted as an absence (BB-170). Reports show it in HL and take it out of Regular, so the total stays the same.
- **Leave filed by a recipient on that day:** only flagged in the preview. The admin reverts it by hand if needed.
- **Type (regular / special / double):** a label only. No pay multiplier.
- **Compute** = preview, saves nothing. **Apply** saves it. **Cancel** = close the preview, nothing saved.

## 1. Holidays page (company config)
Route: the setup guide's `page: "holidays"` (in `setupRoutes.js` it is `holidays: null` today; point it at this page). Admins edit. Supervisors can view.

A list for one year (year picker), in date order. Columns:
- Date
- Name
- Type
- Holiday Leave: off / "On · 2 departments, 3 employees"
- Status:
  - "Applied · 14 people · Dec 16" when `applied` is set;
  - "Not applied" (amber) when `isHolidayLeave` is on and `applied` is null;
  - "—" when Holiday Leave is off.

Add / Edit dialog:
- Name (required, up to 100 characters)
- Date (company calendar date)
- Type: Regular / Special / Double (label only)
- Description (optional, up to 500 characters)
- **Holiday Leave** switch. When on, show **Applies to**:
  - a multi-select of departments (`/api/departments`);
  - a multi-select of employees.
  - At least one pick is required.
- Saving a change to the date, the switch or the recipients **clears an applied result**. The response then has `applyCleared: true` and the message "The Holiday Leave was cleared: compute and apply it again." Show it as a toast, and warn before saving if `applied` is set: "This holiday's Holiday Leave was already applied. Changing the date or the people clears it until you apply again."

Delete: confirm. If `applied` is set, the confirm says "Its Holiday Leave for N people is removed from reports."

## 2. Compute → preview → Apply / Cancel
A **Compute** button on a Holiday Leave row (or inside the dialog after saving).

Calls `POST /api/holidays/:id/compute` and opens the preview:
- **Header:** "Dec 25 · Christmas Day · 14 people · 108.5h".
- **Table, one row per recipient:**
  - name, department;
  - shifts ("Driver/Aide AM Shift 06:45–08:45 · Regular 08:45–13:15 · …");
  - **HL hours**;
  - tag "Fixed hours: inside the fixed rate" when `fixedHours`;
  - "Worked 7.5h" when `worked` (an "open punch" tag when `worked.open`);
  - **amber tag** when `leave.length`: "Leave filed: Sick 8h paid". Hint: "Holiday Leave pays this day. Revert the leave if it shouldn't be charged too.";
  - "Last applied: 8h" when `savedHours` differs from `hours`.
- **Skipped (no roster that day):** a collapsible list with the hint "Nothing rostered on this date, so no Holiday Leave. Add a shift on the roster, then compute again."
- **Removed:** `removed` = user ids saved by the last Apply who aren't recipients any more. Show "N people from the last apply will be removed".
- **Processed cutoffs:** when `processedCutoffs.length`, a warning: "Cutoff Dec 23 – Jan 5 is already processed. Holiday Leave shows in reports, but that cutoff's payroll export stays as it was."
- **Buttons:**
  - **Apply** calls `POST /api/holidays/:id/apply`. The server recomputes, so it saves what is true at that moment, not what is on screen. Toast "Holiday Leave applied to 14 people." Refresh the row.
  - **Cancel** closes the preview. Nothing is saved.

## 3. Cutoff review (List + Calendar)
`GET /api/cutoff-periods/:id/approvals` has a new array `holidayLeave: [{ userId, date, hours, holidayId, holidayName }]`.
- **Day cell / day row for that person:**
  - an **"HL 8h"** chip (blue), with a hint showing the holiday name;
  - **never show the day as Absent**;
  - if they also punched, show the punch as usual plus the chip. The hint says "Paid Holiday Leave plus hours worked."
- **Employee header:** add "Holiday Leave 8h" next to the leave line. It isn't part of OT ("OT counts worked hours only").
- **Fixed-hours card (BB-170):** `absences.holidayLeaveDates` lists rostered days covered by HL. Show them as "Holiday Leave: Dec 25 (not deducted)".

## 4. Reports
- **Payroll Grid (CSV + Excel), server-built:**
  - new **HL** column after SL; employee `totals.holidayLeave` and `grand.holidayLeave`;
  - the day label is **"HL"** only for recipients of an applied Holiday Leave;
  - the old "HOL" label is gone: other holidays are normal days;
  - a recipient with no punch in the range is still listed;
  - like SL, HL is beside Total, not in it. Nothing to build on the client unless the page draws its own grid preview.
- **Payroll export JSON** (`/api/payroll-export/...`): each employee has a new `HLHours`. For fixed-hours employees, `RegularHours` = fixed − PTO − HL.

## API

| Method | Path | Body / query | Notes |
|---|---|---|---|
| GET | `/api/holidays` | `?year=2026` or `?from=&to=` (YYYY-MM-DD) | admin, supervisor |
| GET | `/api/holidays/:id` | | |
| POST | `/api/holidays` | `{ name, date, type?, description?, isHolidayLeave?, appliesTo?: { departmentIds: [], userIds: [] } }` | admin |
| PATCH | `/api/holidays/:id` | any of the same | `data.applyCleared` |
| DELETE | `/api/holidays/:id` | | removes its HL too |
| POST | `/api/holidays/:id/compute` | | preview, saves nothing |
| POST | `/api/holidays/:id/apply` | | recompute + save, replaces the last apply |

Holiday shape:
```json
{
  "id": "…", "name": "Christmas Day", "date": "2026-12-25", "description": null, "type": "regular",
  "isHolidayLeave": true,
  "appliesTo": { "departments": [{ "id": "…", "name": "Staff" }], "employees": [{ "id": "…", "name": "Robert Ramirez" }] },
  "applied": { "at": "2026-12-16T02:10:00.000Z", "byId": "…", "recipients": 14 }
}
```

Compute / apply `data`:
```json
{
  "holiday": { "…": "as above" },
  "date": "2026-12-25",
  "recipients": [{
    "userId": "…", "name": "Robert Ramirez", "department": { "id": "…", "name": "Driver/Aide" },
    "hours": 8,
    "shifts": [{ "name": "Driver/Aide AM Shift", "start": "06:45", "end": "08:45", "hours": 2 }],
    "fixedHours": false,
    "worked": null,
    "leave": [{ "leaveId": "…", "type": "Sick Leave", "hours": 8, "isPaid": true }],
    "cutoff": { "id": "…", "status": "open", "start": "2026-12-23", "end": "2027-01-05" },
    "savedHours": null
  }],
  "skipped": [{ "userId": "…", "name": "…", "department": { "…": "…" }, "reason": "no_roster" }],
  "removed": [],
  "totals": { "recipients": 14, "hours": 108.5, "worked": 2, "withLeave": 1, "fixedHours": 1 },
  "processedCutoffs": []
}
```

Errors (`code`):
- `HOLIDAY_INVALID` (400)
- `HOLIDAY_LEAVE_NO_RECIPIENTS` (400)
- `HOLIDAY_LEAVE_OFF` (400, compute/apply on a holiday that isn't Holiday Leave)
- `HOLIDAY_DATE_TAKEN` (409, one holiday per date)
- `HOLIDAY_NOT_FOUND` (404)

Shift times in `shifts` are the shift template's times (`HH:mm`), the same as the roster shows.

Recipients are **active** employees (current department). Hours are rostered shift lengths with no lunch taken off, the same way leave hours are priced.
