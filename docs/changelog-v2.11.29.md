# Changelog — v2.11.29

**Branch:** `release/v2.11.29` (pushed 2026-12-01), from `origin/master` (after PR #144).

**Tickets:**
- BB-154 Patient billing: company setting, Patients registry, patient on shift templates, Patient Hours report (Excel). **Complete** (user: tested on a demo company, "good to go").
- BB-155 Assign a form: Patient scope, multiple selection, conflict flags. **Complete** (user: "seems fine").
- BB-157 Little Sprouts Learning Nest test account (demo company for patient billing). **Complete**: created by the user in the app; no code.

**Not in this version:** BB-121 (cutoff page work) stays uncommitted while the user tests it.

**Schema change:** YES, already applied in the database by the user (2026-12-01, `scripts/add-patient-billing-bb154.sql`; stays out of git):
- new table `Patient`;
- `Company.patientBillingEnabled` (default false);
- `Shift.patientId` (nullable, FK `ON DELETE SET NULL`), with an index.

Additive only, and the names match Prisma's, so Render's pre-deploy `prisma db push` finds nothing to change. **Order:** SQL (done) → merge → deploy (the deploy runs `prisma generate`). **Env:** none. **Data scripts:** none.

**Live impact:** none until a company turns Patient billing on. It's off for every company.

**Client impact:** all new screens, shown only when `patientBillingEnabled` is on. Hand-offs:
- `docs/client-update-BB-154.md`: setting, Patients page, patient on shifts.
- `docs/client-update-BB-154-patient-hours.md`: billing report.
- `docs/client-update-BB-155.md`: Assign a form.

**Mobile impact:** none. A questionnaire's `assignedVia` can now be `"patient"`.

---

# BB-154 — Patient billing

- **What:** some companies (patient care) bill by patient, not by department. A **Patient Number** is linked to shift templates, so several templates (e.g. three "Carlo C." visits) bill to one patient. A billing report shows the hours each employee worked for each patient. This replaces the Payroll Grid for **billing**; its Driver Aide AM/PM columns are PadPro-only.
- **User decisions:**
  - company setting, off by default;
  - registry = number + initials-style label, never full names or medical details;
  - the patient goes on the shift **template**;
  - billing = approved hours only, hours only (no rates);
  - demo phase: the patient is worked out when the report runs, so no punch freeze yet.
- **Changes:**
  - `src/prisma/schema.prisma`: `Patient` model, `Company.patientBillingEnabled` + `patients`, `Shift.patientId` + `patient` + index.
  - `src/controllers/Account/companySettingsController.js`: `patientBillingEnabled` on GET/PATCH `/api/company-settings`.
  - `src/services/Company/companySettingsEventService.js`: history label "Patient billing".
  - `src/services/Features/patientService.js`, `src/controllers/Features/patientController.js`, `src/routes/Features/patientRoutes.js` (new):
    - registry: list/search/status, detail with linked shifts, create, edit, set inactive;
    - delete only when no shift uses the patient;
    - number unique per company, case-insensitive;
    - 403 `PATIENT_BILLING_OFF` while the setting is off;
    - `resolveShiftPatient` for shifts.
  - `src/controllers/Features/shiftController.js`: optional `patientId` on create/update (null clears; an inactive patient can't be newly set); `GET /api/shifts` includes `patient`.
  - `src/services/Reports/patientHoursReportService.js`, `src/utils/generatePatientHoursXlsx.js`, `src/controllers/Reports/patientHoursReportController.js`, `src/routes/Reports/patientHoursReportRoutes.js` (new): the Patient Hours report.
    - Sheets: Summary / By patient (employees × days, worked days highlighted, every active patient shown even with no hours) / Punches.
    - Billable = approved `actualHours`; not billable yet = pending/unreviewed net hours; excluded punches skipped; Unassigned bucket.
  - `src/services/Features/taskReportFormAssignmentService.js`: `buildShiftMatcher` exported (punch → shift → patient).
  - `src/routes/index.js`: `/api/patients`, `/api/reports/patient-hours`.
- **Endpoints:**
  - `GET/POST /api/patients`, `GET/PATCH/DELETE /api/patients/:id`: read by admins and supervisors, write by admins.
  - `GET /api/reports/patient-hours?from&to|cutoffPeriodId&patientId&departmentId&employeeIds` (≤ 62 days): admins get the company, supervisors their team.
- **Open:**
  - freezing the patient on the punch (if billing must stop changing with template edits);
  - the patient number on questionnaires.
  - The shift matcher reads shifts by the company date. That's fine for same-zone companies; it'll switch to BB-121's shift-zone lookup when that ships.

# BB-157 — Little Sprouts Learning Nest (test account)

- **What:** the user created a demo company, **Little Sprouts Learning Nest**, to test and show patient billing (BB-154 / BB-155) end to end. It's in the production database, like every company (local and production share one database), and it's kept apart from live companies by `companyId`.
- **Setup used for the demo:**
  - Patient billing on;
  - patients linked to the "Mike A." / "Mike B." shift templates;
  - December shifts from the recurring schedule;
  - demo punches from `docs/punch_logs_demo_2026-12-01_to_2026-12-12.csv`, a local test file that isn't committed.
  - Minimum lunch should stay 0, or 60 min comes off each short visit.
- **Changes:** none in code.
- **Open:** if it should be hidden from system-admin counts and reports, it needs a test flag or retirement later (not built).

# BB-155 — Assign a form: Patient, multiple selection, conflict flags

- **What:** questionnaires can be assigned to a **patient**: every shift billed to that patient gets the form. Several targets can be assigned at once, and overlapping assignments that give different forms are flagged.
- **User decisions:**
  - precedence shift → patient → employee → department → everyone;
  - conflicts warn, never block;
  - overlaps with "Everyone" are **not** flagged.
- **Changes:**
  - `src/services/Features/taskReportFormAssignmentService.js`:
    - scope `patient` (from the punch's shift `patientId`; skipped while Patient billing is off, rows kept, listed `inactive: true`);
    - `scopesFor` (no patient tab while off);
    - `PUT /assignments` `targetIds[]` (1–200, one transaction; `{ assignments, created, replaced, conflicts }`; single `targetId` unchanged);
    - `conflicts[]` per assignment: shift ↔ its patient, employee ↔ department, employee/department ↔ shift/patient via UserShifts in the next 30 days.
  - `src/controllers/Features/taskReportFormController.js`: `scopes` from `scopesFor`.
- **Endpoints:** `GET/PUT /api/task-report-forms/assignments` (additive).
- **Open questions:** none.
