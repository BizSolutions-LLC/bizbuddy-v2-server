# Client update — BB-154: Patient Hours report (billing)

**Server:** built 2026-12-01, uncommitted, for local testing. **Web only.** **Schema:** none (uses BB-154's patients, already in the database).
**Before this:** `docs/client-update-BB-154.md` (Patient billing setting, Patients page, patient on shifts) and `docs/client-update-BB-155.md` (Assign a form).

## What it is
For companies with Patient billing on, this replaces the Payroll Grid for **billing**. The Payroll Grid stays for paying employees, but its Driver Aide AM / PM columns are PadPro-only.

```http
GET /api/reports/patient-hours?from=2026-12-01&to=2026-12-14        (or ?cutoffPeriodId=…)
    [&patientId=… | unassigned] [&departmentId=…] [&employeeIds=a,b]
→ 200 .xlsx  (Content-Disposition filename "BizBuddy_Patient_Hours_<Company>_<from>_to_<to>.xlsx")
```
- **Who:** admins and superadmins (company); supervisors (their team).
- **Errors:** 403 `PATIENT_BILLING_OFF` while the setting is off; 400 `INVALID_QUERY`; 404 `CUTOFF_NOT_FOUND`. All JSON `{ message, code }`.
- **Range:** default the last 14 days, max 62 days (one column per day). With a `cutoffPeriodId`, the period's dates are used.
- **Download** as a blob (the call needs the Bearer token).

**What's in the workbook**
| Sheet | Content |
|---|---|
| Summary | Billable hours, Not billable yet, patients, employees, Unassigned hours; then one line per patient (#, name, shift templates, employees, billable, not billable yet). |
| By patient | One block per patient ("1234 – Carlo C. · Shifts: …"): employees × days. **The days worked are highlighted.** Then the patient total, and a grand total at the bottom. **Every active patient is shown even with no hours**, so a new company still sees the layout. |
| Punches | One row per punch: date, employee, patient, matched shift, clock-in/out, status, billable, not billable yet. Use it to check the numbers. |

**Rules**
- **Billable = approved hours only**, the same numbers payroll uses.
- **Not billable yet** = pending in cutoff review (or not reviewed yet).
- **Excluded punches** count nowhere.
- **The patient** comes from the shift template the punch matches. No shift, or a shift without a patient, goes under **Unassigned**.
- **Demo phase:** this is worked out when the report runs, so changing a template's patient changes past reports too. Agreed for now.

**Suggested UI:** a "Patient Hours (Excel)" download in Reports (or next to the Payroll Grid), shown only when `patientBillingEnabled` is on. Filters: date range or cutoff, patient, department, employees.
