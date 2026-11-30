# Client update — BB-155: Assign a form (Patient + multiple selection + conflict flags)

**Server:** built 2026-12-01, uncommitted, for local testing. **Web only.** **Schema:** none. It uses BB-154's patients, already in the database.
**Terms:** BB-154 hand-off `docs/client-update-BB-154.md` (patients, Patient billing setting).

## 1. "Patient" in Assign a form
`GET /api/task-report-forms/assignments` → `scopes` now lists the tabs to show:
- **Patient billing on:** `["shift", "patient", "employee", "department", "all"]`
- **Off:** the same without `"patient"`.

Build the tabs from `scopes` rather than hard-coding them.

- **Patient tab:** the list is `GET /api/patients?status=active`, shown as `displayName` ("1234 – Carlo C."). Inactive patients can't be picked (400 `PATIENT_INACTIVE`).
- **Shift tab:** use `GET /api/shifts`, which now returns `patient`. Show it under the time so the three "Carlo C." shifts look different, e.g. "8:00–10:00 AM · 1234".
- **Which form a punch gets:** shift → **patient** → employee → department → everyone. A punch on any shift billed to 1234 gets patient 1234's form, unless that exact shift has its own.
- **Billing turned off later:** patient assignments are kept and come back with `inactive: true`, and they're skipped until it's turned back on. Show them greyed out with "Patient billing is off".
- **Questionnaires:** `assignedVia` can now be `"patient"`. Label it "Patient" wherever you show how the form was assigned.

## 2. Multiple selection
```http
PUT /api/task-report-forms/assignments
{ "scope": "shift", "formId": "…", "targetIds": ["…", "…", "…"] }     (1–200 targets)
```
- **All or nothing:** every pick is saved together. If one target is invalid, nothing is saved and you get 404 `TARGET_NOT_FOUND` or 400 `PATIENT_INACTIVE`.
- **"Everyone"** has no targets; send it without `targetIds`.
- **Response:**
```json
{ "message": "Form assigned.", "data": {
    "assignments": [ { "id": "…", "scope": "shift", "target": { "id": "…", "name": "Carlo C. (8:00 AM – 10:00 AM) · 1234" }, "form": { … }, "conflicts": [ … ] } ],
    "created": 2,
    "replaced": [ { "target": { "id": "…", "name": "ABC (8:00 AM – 12:00 PM)" }, "previousForm": { "id": "…", "name": "Daily Check" } } ],
    "conflicts": 1 } }
```
- **After saving**, show a short summary, e.g. "Assigned to 3 shifts · replaced Daily Check on ABC", plus the conflicts (section 3).
- **The old single call** `{ scope, formId, targetId }` still works and returns the single assignment as before, now with `conflicts`.

## 3. Conflict flags
Every assignment from `GET /assignments` (and from the PUT) has **`conflicts[]`**. It's empty when there's nothing to resolve.
```json
{ "withAssignmentId": "…", "scope": "patient", "target": { "id": "…", "name": "1234 – Carlo C." },
  "form": { "id": "…", "name": "Visit Notes" }, "wins": "this",
  "message": "Patient \"1234 – Carlo C.\" has \"Visit Notes\". On that shift, \"Daily Check\" (Shift \"Carlo C. (8:00 AM – 10:00 AM) · 1234\") is used.",
  "upcomingShifts": 4 }
```
- **When there's a conflict:** two assignments give **different forms** to the same punches. The same form at two levels is fine and isn't flagged.
- **What's checked:**
  - a shift vs its patient;
  - an employee vs their department;
  - an employee or department vs a shift or patient they're **scheduled** on in the next 30 days. `upcomingShifts` counts those shifts.
- **What's not checked:**
  - **"Everyone":** it's the default and never counts as a conflict.
  - recurring schedules;
  - archived forms;
  - patients while billing is off.
- **`wins`:** `"this"` = this assignment's form is the one used there; `"other"` = it's overridden there.
- **They warn, never block.**
- **Suggested UI:**
  - an amber **"Conflict"** badge on the row, with the messages in a tooltip or expand;
  - in the dialog after saving: "Saved. 1 conflict: …".

## Errors (all `{ message, code }`)
| Code | When |
|---|---|
| `INVALID_ASSIGNMENT` (400) | Bad scope, no targets, more than 200, no form |
| `TARGET_NOT_FOUND` (404) | A selected target isn't in the company |
| `PATIENT_BILLING_OFF` (403) | Assigning to patients while the setting is off |
| `PATIENT_INACTIVE` (400) | An inactive patient is selected |
| `FORM_NOT_FOUND` (404), `FORM_ARCHIVED` (409) | Unchanged |
