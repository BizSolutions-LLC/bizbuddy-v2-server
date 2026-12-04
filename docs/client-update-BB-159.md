# Client update — BB-159: Roster from the patient's point of view

**Server:** built 2026-12-04, uncommitted, awaiting Carlo's test. **No schema change.**
**Mobile:** none.
**Only for companies with Patient billing on** (`patientBillingEnabled` on `GET /api/company-settings`, BB-154). Hide the view when it's off; the server answers 403 `PATIENT_BILLING_OFF`.

## 1. What to add
On **Schedules → Roster**, add a view switch: **Employees | Patients** (show "Patients" only while Patient billing is on).

The Patients view turns the roster around:
- one block per **patient** ("1234 – Mike A.");
- one row per **slot** (the patient's shift template times, e.g. 8a–10a; a split assignment with custom times gets its own row);
- one column per day (same date navigation as the Roster: 1 week / 2 weeks, Today, arrows);
- each cell = the employees scheduled on that slot that day.

```
               Tue 1            Wed 2                 Thu 3
1234 – Mike A.
  8a–10a       Jordan B.        Jordan B.             Jordan B.
  11a–1p       Jordan B.        SL · Jordan B.        Jordan B.
  2p–5p        Jordan B.        SL (pending) · Jordan Jordan B.
  Scheduled    7h               7h (2h on leave)      7h
```

## 2. `GET /api/usershifts/patient-roster?from&to[&departmentId][&patientIds]`
- Roles: admin, supervisor, superadmin. Whole company (same as the Roster's `/range`), real employees only.
- `from`, `to`: `YYYY-MM-DD`, required, at most **62 days**.
- `departmentId`: optional, filters by the **employee's** department.
- `patientIds`: optional, comma-separated (patient picker / search).

Response `data`:
```json
{
  "company": { "name": "…", "timeZone": "America/Los_Angeles" },
  "filters": { "from": "2026-11-29", "to": "2026-12-05", "departmentId": null, "patientIds": [], "rangeLabel": "Nov 29, 2026 – Dec 5, 2026" },
  "dates": ["2026-11-29", "…", "2026-12-05"],
  "patients": [
    {
      "id": "…", "patientNumber": "1234", "label": "Mike A.", "displayName": "1234 – Mike A.", "status": "active",
      "slots": [
        {
          "key": "shiftId|08:00|10:00",
          "shiftId": "…", "shiftName": "Mike A. AM",
          "startTime": "08:00", "endTime": "10:00",
          "label": "8a–10a", "timeLabel": "8:00 AM – 10:00 AM",
          "custom": false, "timeZone": null, "hours": 2,
          "needsCover": 0,
          "days": {
            "2026-12-01": [
              {
                "userShiftId": "…", "userId": "…",
                "name": "Jordan Baptiste", "firstName": "Jordan", "lastName": "Baptiste",
                "employeeId": "E-12", "department": { "id": "…", "name": "Care" },
                "status": "scheduled",
                "leave": null
              }
            ],
            "2026-12-02": [
              { "…": "…", "leave": { "code": "SL", "name": "Sick Leave", "status": "approved", "leaveIds": ["…"], "paid": true } }
            ]
          }
        }
      ],
      "days": { "2026-12-01": { "scheduledHours": 7, "coveredHours": 7, "leaveHours": 0, "approvedLeaveHours": 0, "pendingLeaveHours": 0, "people": 1, "needsCover": 0 } },
      "totals": { "scheduledHours": 35, "coveredHours": 33, "leaveHours": 2, "approvedLeaveHours": 2, "pendingLeaveHours": 0, "people": 1, "needsCover": 0 }
    }
  ],
  "unscheduledPatients": [ { "id": "…", "patientNumber": "5678", "label": "Ana R.", "displayName": "5678 – Ana R." } ],
  "dayTotals": { "2026-12-01": { "scheduledHours": 13, "coveredHours": 13, "leaveHours": 0, "approvedLeaveHours": 0, "pendingLeaveHours": 0, "people": 2, "needsCover": 0 } },
  "totals": { "scheduledHours": 66, "coveredHours": 64, "leaveHours": 2, "approvedLeaveHours": 2, "pendingLeaveHours": 0, "people": 2, "needsCover": 0, "patients": 2 },
  "legend": [ { "code": "SL", "name": "Sick Leave" } ]
}
```
- A day with nobody on a slot has **no key** in `slot.days`. Show an empty cell.
- `slots` are sorted by start time; people in a cell by name.
- Cancelled shifts are left out.
- Only patients with at least one scheduled slot are in `patients`. Active patients with nothing scheduled are in `unscheduledPatients` (show them like "1 person with no shifts this week").

## 3. Leave in a cell
`leave` is `null`, or the leave covering that assignment:
- **Approved and pending** leaves both show (`status: "approved" | "pending"`; pending includes waiting for a second approver). Approved wins when both cover the day.
- `code`: the same codes as the Payroll Grid (SL, VL, initials of other types; two types → "SL/VL"). `legend` lists them.
- A leave covers an assignment when its dates include the day and the employee didn't untick that shift in the leave request (same rule as the leave's hours). A day returned by a punch (BB-125 "reverted") doesn't count.

Suggested display:
- approved: **"SL · Jordan B."** on a light red cell;
- pending: **"SL (pending) · Jordan B."** on a light yellow cell;
- every person on the slot that day is on leave → the slot **needs cover**: bold red text. `slot.needsCover` = how many days that happens for the slot; `days[d].needsCover` / `totals.needsCover` count slots.

## 4. Hours
- `slot.hours` = the slot's shift times (start → end; overnight shifts count on the day they start). **No lunch or break deduction**: it's a schedule, not billable hours (those are in the Patient Hours report).
- Per patient per day (`patient.days[d]`), per day for everyone (`dayTotals[d]`) and in total:
  - `scheduledHours` = every scheduled person × slot hours;
  - `coveredHours` = the part where the person is not on leave;
  - `leaveHours` = on leave (`approvedLeaveHours` + `pendingLeaveHours`);
  - `people` = distinct employees.
- Suggested: a patient total row under each block ("7h", and "2h on leave" when > 0) and a "Day totals" row at the bottom, like the Roster.

## 5. Excel: `GET /api/usershifts/patient-roster/export?from&to[&departmentId][&patientIds]`
Same parameters and roles; returns an .xlsx (`BizBuddy_Patient_Roster_<company>_<from>_to_<to>.xlsx`) on the shared report template:
- **Summary:** totals + one line per patient.
- **Patient roster:** the grid above (patient band, one row per slot, names per day, leave colours, scheduled / on-leave rows, grand totals, legend).
- **Assignments:** one row per employee per slot per day, for filtering.

Add an **Export** button to the Patients view that calls it with the current range and filters.

## 6. Errors
| Status | `code` | When |
|---|---|---|
| 403 | `PATIENT_BILLING_OFF` | Patient billing is off for the company |
| 400 | `INVALID_QUERY` | missing / bad `from`/`to`, `to` before `from`, more than 62 days |
| 403 | `FORBIDDEN` | `departmentId` from another company |
