# Client update — BB-154: Patient billing (slice 1: setting, Patients page, patient on shifts)

**Server:** built 2026-12-01, uncommitted, for local testing. **Web only** for this slice.
**Schema:** YES. Carlo runs `scripts/add-patient-billing-bb154.sql` → `npx prisma generate` → restart the server.

**Coming in later slices:**
- punch → patient (frozen at clock-out);
- the Patient Hours report;
- the "Patient" scope in Assign a form, with conflict flags;
- the patient number on questionnaires.

## 1. Company setting
`GET /api/company-settings` → `patientBillingEnabled: false | true`
`PATCH /api/company-settings { "patientBillingEnabled": true }` (admins only, like the other settings; logged in Settings History as "Patient billing").

- **Off (default):** no Patients page, no patient field on shifts. The patient endpoints return **403 `PATIENT_BILLING_OFF`**.
- **Turning it off later:** hides everything, but nothing is deleted. Turning it back on brings it all back.
- **Suggested place:** Configurations, as a switch "Patient billing", described as: "Bill hours per patient. Adds a Patients page and a patient on each shift template."

## 2. Patients page (only when the setting is on)
```http
GET    /api/patients?status=active|inactive|all&q=        admin, supervisor
GET    /api/patients/:id                                  admin, supervisor  (+ shifts[] billed to it)
POST   /api/patients        { patientNumber, label }      admin
PATCH  /api/patients/:id    { patientNumber?, label?, status? }   admin
DELETE /api/patients/:id                                  admin
```
Each patient:
```json
{ "id": "…", "patientNumber": "1234", "label": "Carlo C.", "displayName": "1234 – Carlo C.",
  "status": "active", "shiftCount": 3, "createdAt": "…", "updatedAt": "…" }
```
- **Patient Number:** 1–30 characters (letters, digits, `-`, `_`), unique in the company, case-insensitive.
- **Label:** 1–60 characters, required.
  - Put this help text under the field: **"Use initials or a short name (e.g. Carlo C.). Don't enter full names or medical details."** Patient records are health information.
- **Status:** active / inactive. An inactive patient keeps its history but can't be picked for a shift.
- **Delete:** only when no shift uses the patient. Otherwise 409 `PATIENT_IN_USE`; offer "Set inactive" instead.
- **Supervisors:** can view (they build shifts) but not edit. Hide add/edit/delete for them.
- **Suggested table columns:** Patient # · Name · Shifts (`shiftCount`) · Status · Actions. Add a search box (`q`) and a status filter.

## 3. Shift Templates: patient field
- `POST /api/shifts/create` and `PUT /api/shifts/:id` accept **`patientId`** (optional):
  - send the id to set it;
  - send `null` to clear it;
  - leave it out to keep it unchanged.
- `GET /api/shifts` returns each shift with **`patient`**: `{ id, patientNumber, label, status }`, or `null`.
- **Shift form:** a "Patient (optional)" dropdown with **active** patients from `GET /api/patients?status=active`, shown as `displayName`. Only show it when `patientBillingEnabled` is on.
- **Shift list:** a **Patient** column ("1234 – Carlo C."). This tells the three "Carlo C." templates apart and shows they bill to the same patient.
- **Several templates can share one patient.** That's the point: 8–10, 10–12 and 4–6 all bill to 1234.

## Errors (all `{ message, code }`)
| Code | When |
|---|---|
| `PATIENT_BILLING_OFF` (403) | The setting is off, or a shift tries to set a patient while it's off |
| `INVALID_PATIENT` (400) | Bad number or label, or bad status |
| `PATIENT_NUMBER_TAKEN` (409) | Number already used in the company |
| `PATIENT_NOT_FOUND` (404 / 400 on shifts) | Unknown id, or another company's |
| `PATIENT_INACTIVE` (400) | Putting an inactive patient on a shift |
| `PATIENT_IN_USE` (409) | Deleting a patient that shifts still use |

---

## 4. Patient Hours report
Moved to its own hand-off: `docs/client-update-BB-154-patient-hours.md`.
