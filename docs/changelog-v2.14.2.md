# Changelog — v2.14.2

**Branch:** `release/v2.14.2` (pushed 2026-12-18), from `origin/master` (after PR #149).

**Tickets:**
- BB-174 Punch Logs report columns + B&C extra lunch:
  - Part 1, Driver/Aide and Punch type columns: **complete** (user, 2026-12-18).
  - Part 2, choosing the report columns: **server built, awaiting the client change and test**.
  - Part 3, B&C extra lunch on a short punch: **complete** (user tested 2026-12-18).

**Schema change:** NO. **SQL:** none. **Data scripts:** none to run. The check `scripts/check-bb174-bnc-fallback-lunch.js` (read-only) was already run by the user. It found only 2 punches, which were re-approved by hand in the open cutoff. **Env:** none.

**Order:** merge → deploy the server → the client release (part 2 only).

**Live impact:**
- **Reports:** for companies with Driver/Aide off, the Punch Logs PDF / Excel / Details CSV no longer show the D/A columns. Punch type shows only when the report has Training punches. Without `columns=`, every report is otherwise unchanged.
- **B&C:** a short punch, or a second punch the same day, no longer loses a lunch hour on a shift with a deductible lunch. This applies to new clock-outs, approvals and Sync. Hours already approved are kept (Sync puts them back).

**Client impact:** `docs/client-update-BB-174.md` (part 2: column picker in the Generate Report dialog, Excel Detail + PDF). Parts 1 and 3 need no client change. **Mobile impact:** none.

---

# BB-174 — Punch Logs report columns, B&C extra lunch on a short punch

## What
1. **Driver/Aide columns:** the B&C Punch Logs PDF showed D/A AM / Regular / D/A PM columns. The report added them whenever any Driver/Aide punch was in the rows (old test punches on 12-01), whatever the company setting.
2. **Choosing columns:** the Excel Detail and PDF can now be built with only the columns the user picks.
3. **B&C extra lunch:** Navarette, Gemma's 6–8 PM punch on 12-12 (2h) was paid 1h.
   - The automatic lunch was correctly skipped, because the punch is too short. Her morning punch had already had its lunch.
   - B&C's backup lunch rule took off the shift's 60 minutes anyway.
   - The same happened on 12-13 (6–9 PM).

## Changes
- `services/Reports/punchLogReportService.js`:
  - D/A columns follow `Company.driverAideEnabled`.
  - Punch type shows only when Driver/Aide is on or the report has Training punches; without it, no "All punch types" label.
  - `columns=` is read and checked (400 on an unknown key).
  - The Details CSV is rebuilt as keyed columns.
  - Hours and totals are not changed.
- `services/Reports/punchLogColumns.js` (new): the column list per format (xlsx / pdf / csv), locked columns (name, Date), company-dependent columns, `availableColumns`, `parseColumns`.
- `utils/generatePunchLogsReportPDF.js`: Punches table built from the chosen columns. Date takes the spare width when no flexible column is left. The Driver/Aide note appears only with a D/A column.
- `utils/generatePunchLogsReportXlsx.js`: Punches sheet built from the chosen columns. The lunch/location note appears only when those columns are in.
- `utils/generatePayrollGridXlsx.js`: subtitle skips the empty punch-type label. The grid itself is unchanged.
- `controllers/Reports/punchLogReportController.js`, `routes/Reports/punchLogReportRoutes.js`: the columns endpoint.
- `services/strategies/bncStrategy.js`: the backup lunch now takes lunch off only when both are true:
  - the punch lasts "lunch after X hours" + the lunch (as `autoBreakService`);
  - no lunch was taken on an earlier punch that day (`hadLunchEarlierThatDay`, read-only).
- `scripts/check-bb174-bnc-fallback-lunch.js` (new, read-only): scope check. All dates: 2 punches, both Gemma's, open cutoff 11-30 – 12-13.
- Docs: `docs/client-update-BB-174.md`, `docs/CLAUDE.md` (punch-logs route).

## Endpoints
- `GET /api/reports/punch-logs/columns?format=xlsx|pdf|csv&scope=mine|team` (new): `{ format, scope, columns: [{ key, label, group, groupLabel, locked, default, auto? }] }`. Same access as the report; 403 `scope=team` for employees.
- `GET /api/reports/punch-logs?…&columns=key,key` (new, optional): pdf / xlsx / csv Punches table only. Omitted = every column. The Payroll Grid ignores it.

## Order of steps
Deploy the server, then the client (part 2). Nothing to run on the database.

## Open questions
- **Late hours on a second punch:** later punches on a day that already had one are marked late from the first shift's start (47 B&C punches since April, e.g. 11.00h). This affects reports only. User to decide.
- **DayCare:** `lunchDeductionFor` takes the company's minimum lunch off any punch without a lunch, however short (already noted under BB-121 split punches).
- **Payroll Grid:** still always uses the AM / Regular / PM layout.
- **Client display:** the cutoff day header says "2 shifts" when one shift and two punches exist.
