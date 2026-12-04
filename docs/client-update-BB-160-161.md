# Client update — BB-160 Leave notice rule + BB-161 OT approval mode (pre / post)

Two company rules about approving time before it happens: leave notice (BB-160) and OT pre-approval (BB-161). Both are off by default.

**BB-161 REWORKED 2026-12-04:** pre-approval = request during **today's shift** (not N days ahead), with push notifications. The lead-days setting is gone. Part B below is the current version.

**Server:** built 2026-12-04, uncommitted, awaiting Carlo's test.
**Schema:** yes, two SQL scripts Carlo runs before `prisma generate`:
- `scripts/add-leave-notice-rule-bb160.sql`
- `scripts/add-ot-pre-approval-bb161.sql`

**Mobile:** yes, items 6b and 6c in `docs/mobile-update-2026-12-04-handover.md`.

| Ticket | Setting | Who |
|---|---|---|
| BB-160 | Leave notice rule (`leaveNoticeEnabled`, `leaveNoticeDays`) | any company, off by default |
| BB-161 | OT approval mode: off = post-approval, on = pre-approval (`otPreApprovalEnabled`) | Little Sprouts Learning Nest first, off (post) by default |

---

## Part A — BB-160: Leave notice rule

### 1. Company Settings (admin)
New setting in the Leave section:
- **Leave notice rule:** on/off (`leaveNoticeEnabled`, default off).
- **Notice:** `leaveNoticeDays`, whole **calendar** days, 1–365 (default 14). The UI may offer "days" or "weeks" (weeks × 7); the server stores days.

Read and save them like the other settings:
- `GET /api/company-settings` → `leaveNoticeEnabled`, `leaveNoticeDays`.
- `PATCH /api/company-settings` with either field. A bad `leaveNoticeDays` returns 400 "leaveNoticeDays must be a whole number of days from 1 to 365."
- Changes show in the Company Settings history as "Leave notice rule" and "Leave notice (days)".

Suggested copy: "Employees must file leave at least **14 days** before it starts. Applies to every leave type and every role."

### 2. The rule
When it's on, a leave's **From** date must be at least `leaveNoticeDays` after **today in the company's time zone**.
- Example: today Dec 14, 14 days → earliest From date **Dec 28**. Dec 27 or earlier is refused.
- Every leave type (sick leave included) and everyone who files (employees, supervisors, admins).
- Only checked when a leave is **filed**. Leaves already filed, pending or approved, are not touched, and approving them isn't blocked.

### 3. Leave form (web)
- Read `leaveNoticeEnabled` / `leaveNoticeDays` from `GET /api/company-settings` (every role can read it).
- When on, set the From date picker's minimum to today (company zone) + `leaveNoticeDays`, and show a hint: "Leave must be filed at least 14 days ahead (from Dec 28, 2026)."
- The server still checks. `POST /api/leaves/submit` can return:
```json
{
  "code": "LEAVE_NOTICE_REQUIRED",
  "message": "Leave must be requested at least 14 days ahead. The earliest start date is Dec 28, 2026.",
  "earliestDate": "2026-12-28",
  "noticeDays": 14
}
```
  Status 400. Show `message` and keep the form filled in; you can move the From date to `earliestDate`.

---

## Part B — BB-161: OT approval mode (pre-approval vs post-approval)

### 1. Company Settings (admin)
In the OT section, next to the OT basis and threshold, one choice:
- **OT approval:** "After the punch (post-approval)" = `otPreApprovalEnabled: false` (default) | "Before working it (pre-approval)" = `true`.
- **Remove the "Request at least N days ahead" field.** `otPreApprovalLeadDays` is no longer used (still returned by GET; ignore it, don't send it).

`GET` / `PATCH /api/company-settings` like the other settings. History label: "OT approval: pre-approval".

Suggested copy:
- Post-approval: "Employees request OT after their punch; approved OT is paid."
- Pre-approval: "Employees request OT during their shift, before working it. Only approved OT is paid; days without an approved request are paid up to the schedule."

### 2. The two modes
| | Post-approval (off, default) | Pre-approval (on) |
|---|---|---|
| Asking for OT | after/with the punch: `POST /api/overtime/submit` (unchanged) | **during today's shift** (or later the same day after clock-out): `POST /api/overtime/requests`. `/overtime/submit` → 403 `OT_PREAPPROVAL_REQUIRED` |
| Push notifications | unchanged: every admin/supervisor on submit, the employee on approve/reject | approver on submit, **employee gets a "request sent" confirmation**, employee on approve/reject, approver on cancel (section 6) |
| Cutoff approval of a punch | Schedule / Raw / Edit as today | paid window = **shift start → shift end + the day's approved OT hours**, in every mode (Schedule, Raw, Edit, bulk). Early clock-in and staying late beyond that are not paid |
| Day with a **pending** request | — | approving that punch → **409 `OT_REQUEST_PENDING`**: decide the request first (bulk skips it: `data.otRequestPending`) |
| OT block on the cutoff page | hours over the threshold | capped at the **approved** hours (daily basis: that day; cutoff basis: the cutoff's days). No approved request → no OT block |

Notes:
- "With OT" on Approve Schedule can't go past the approved hours either.
- A day with **no shift** has no schedule to cap to: Raw/Edit pay the punch as regular hours, and no OT block is created.
- Training and Driver/Aide punches aren't capped (unchanged).
- Approving or rejecting a request recalculates that day's OT block right away. A punch approved **before** its request was approved stays capped: Reset it and approve again.

### 3. Employee: "Request OT" (pre-approval)
Show a **Request OT** button on the punch / time clock screen while the employee has punched in **today** (open punch, or after clock-out the same day). Hide it in post-approval mode.

**`POST /api/overtime/requests`**
```json
{ "hours": 2, "reason": "Parent meeting after class", "approverId": "…" }
```
- Always for **today** (company time zone). `date` may be sent but must be today, else 400 `OT_REQUEST_TODAY_ONLY` (`today` in the response).
- Needs a punch today, else 400 `OT_REQUEST_NEEDS_PUNCH` ("Clock in first…").
- `hours`: 0.25–16, rounded to quarter hours.
- `approverId` **required** (400 `APPROVER_REQUIRED`), same choices as the leave form (`GET /api/leaves/approvers`).
- One open request per day: a second one → 409 `OT_REQUEST_EXISTS`.
- Post-approval mode → 403 `OT_PREAPPROVAL_OFF`.

**`GET /api/overtime/requests/my?from&to&status`** → `{ rule: { enabled, mode: "pre"|"post", today, earliestDate }, requests: [...] }`. Use `rule.enabled` to show the button; `today` is the date the request will be for.

**`PUT /api/overtime/requests/:id/cancel`**: own request while **pending** (approved → 400 `OT_REQUEST_LOCKED` "ask your approver"; rejected/cancelled → 400 `OT_REQUEST_CLOSED`).

A request:
```json
{
  "id": "…", "userId": "…", "employee": { "id": "…", "name": "Jane Cruz", "employeeId": "E-7", "department": { "id": "…", "name": "Toddlers" } },
  "date": "2026-12-04", "hours": 2, "reason": "…",
  "approverId": "…", "approver": { "id": "…", "name": "…" },
  "status": "pending | approved | rejected | cancelled",
  "decidedById": null, "decidedBy": null, "decidedAt": null, "decisionNote": null,
  "createdAt": "…"
}
```

### 4. Approvers (admin, supervisor)
- **`GET /api/overtime/requests?status&from&to&userId&departmentId`**: admins the company, supervisors their team. Returns `{ rule, requests, counts: { pending, approved } }`.
- **`PUT /api/overtime/requests/:id/approve`** `{ note?, hours? }`: `hours` may lower the amount (never above the request).
- **`PUT /api/overtime/requests/:id/reject`** `{ note? }`.
- Can't decide your own request (403). Already decided → 400 `OT_REQUEST_CLOSED`.

Suggested place: an "OT requests" tab next to the current OT list, with a pending badge (requests come in during the day, so they need a quick decision).

### 5. Cutoff approvals page
`GET /api/cutoff-periods/:id/approvals` adds:
```json
"otPreApproval": { "enabled": true, "mode": "pre" },
"otRequests": [ { "id": "…", "userId": "…", "date": "2026-12-04", "hours": 2, "status": "pending", "...": "…" } ]
```
(pending + approved requests on the period's days; empty in post-approval mode). `leadDays` was removed from `otPreApproval`.

When `otPreApproval.enabled`:
- On each punch row, show the day's request: "OT approved 2h" or "OT request pending 2h" (with Approve / Reject buttons calling section 4), or "No OT request" when the punch runs past the shift.
- Explain the cap near the approve buttons: "Pre-approval: paid up to the schedule + approved OT."
- Handle 409 `OT_REQUEST_PENDING` on approve, and `data.otRequestPending` (timeLogIds) on bulk approve.
- OT blocks already come capped from the server; no maths needed on the client.

### 6. Notifications (pre-approval)
In-app (bell, live via socket) **and** push to the phone when signed in to the app. Both sides see the same details, so they can check the request is right.

| When | Who | `type` / code | Title | Message (example) |
|---|---|---|---|---|
| Request sent | chosen approver | `OVERTIME_REQUEST_SUBMITTED` | OT approval requested | "Jane Cruz is asking for 2 hours of overtime for today (Dec 4). Reason: …" |
| Request sent | the employee | `OVERTIME_REQUEST_SENT` (new) | OT request sent | "Your request for 2 hours of overtime for today (Dec 4) was sent to Mark Lee. Reason: …" |
| Approved | the employee | `OVERTIME_REQUEST_APPROVED` | OT request approved | "Mark Lee approved 1.5 hours of the 2 hours you asked for for today (Dec 4)." |
| Rejected | the employee | `OVERTIME_REQUEST_REJECTED` | OT request not approved | "Mark Lee didn't approve your request for 2 hours of overtime for today (Dec 4). Note: …" |
| Cancelled | chosen approver | `OVERTIME_REQUEST_CANCELLED` (new) | OT request cancelled | "Jane Cruz cancelled the request for 2 hours of overtime for today (Dec 4)." |

`payload`: `{ "kind": "pre", "overtimeRequestId", "requesterId", "date", "hours", "status" }`. Post-approval notifications keep their old payload (`overtimeId`, no `kind`). Use `payload.kind === "pre"` to open the OT requests list (section 3 / 4) instead of the old OT list.

### 7. Cutoff / pay push paused (all companies)
"Cutoff locked", "Cutoff processed / Payroll updated" and "Payslip generated" **no longer push to phones** for now (user decision 2026-12-04). They still appear in the in-app notification list. No client change needed.
