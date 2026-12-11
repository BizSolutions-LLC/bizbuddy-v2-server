# Changelog — v2.12.1

**Branch:** `release/v2.12.1` (pushed 2026-12-11), from `origin/master` (after PR #146).

**Tickets:**
- BB-167 Payroll Grid Excel opens empty in Microsoft Excel (fine in Numbers). **Complete** (user: tested locally 2026-12-11, opens in Excel with no error box).

**Not in this version:** the Security Monitor "Request flood from one network" warning for 172.68.175.122 (a Cloudflare address). Discussed only, nothing built.

**Schema change:** NO. **Env:** none. **Data scripts:** none. **Order:** merge → deploy.

**Dependency:** `jszip` (`^3.10.2`) is now a direct dependency. It was already installed and locked at 3.10.2 because ExcelJS uses it, so the deploy installs nothing new.

**Live impact:** Excel reports built on the shared template are now valid in Microsoft Excel when a sheet has both cell notes and the watermark. Today that's only the Payroll Grid with leave labels. Other files are unchanged.

**Client impact:** none (same endpoints, same downloads). No hand-off.

**Mobile impact:** none.

---

# BB-167 — Payroll Grid Excel opens empty in Microsoft Excel

## What
On Windows, Excel showed "We found a problem with some content in 'BizBuddy_PunchLogs_PayrollGrid_….xlsx'". After recovery, the sheet was empty. Apple Numbers opened the same file fine.

**Cause:** since v2.11.24 (BB-150), the Payroll Grid puts a hover note on leave labels. Every report sheet also has the "CONFIDENTIAL" watermark as a sheet background. ExcelJS 4.4.0 writes the notes element `<legacyDrawing>` at the end of the sheet XML, after the background `<picture>`. The file format requires `legacyDrawing` before `picture`. Excel enforces that order and drops the sheet; Numbers doesn't check it. Only grids with at least one leave label broke, which is why it looked random.

The user first suggested Google Sheets integration. That wasn't used as the fix: it's module-sized (Google Cloud project, OAuth with Drive access and Google's review of it, file ownership and sharing, a client button). It would also send payroll and patient data to Google with no BAA, and it would still leave the Excel download broken.

## Changes
- `src/utils/xlsx/reportWorkbook.js`: `finish()` now runs a new step, `fixSheetElementOrder`, on the written file. It opens the zip and, in each `xl/worksheets/sheetN.xml` that has both `<picture>` and a misplaced `<legacyDrawing/>`, moves the `legacyDrawing` tag to just before `<picture>`. Files with no such sheet are returned as written. Every Excel report built on the template goes through `finish()`.
- `src/utils/generatePayrollGridXlsx.js`: comment only, at the leave-label note, pointing to the fix.
- `package.json`, `package-lock.json`: `jszip` `^3.10.2` added as a direct dependency; version 2.12.1.

## Endpoints
No change. The fix shows up in the Punch Logs Payroll Grid Excel download.

## Order of steps
Merge → deploy. Nothing else.

## Open questions
None.
