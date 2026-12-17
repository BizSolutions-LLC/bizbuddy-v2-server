# Working Agreement — BizBuddy v2 Server

These are standing collaboration rules for this repo. Follow them on every task, regardless of how the request is phrased.

## Cross-repo context

This server repo has a companion client repo (separate repository, not merged) that communicates with it via a shared API/contract. Whenever a task touches something the client depends on — endpoints, payloads, event names, shared types — flag that explicitly so the user knows the client repo also needs changes.

## Ticket tracking

There is no external ticket tracker (no GitHub Issues, Linear, Jira). A "ticket number" is just a label the user attaches verbally for their own reference — do not attempt to look it up anywhere.

## The four workflow types

Classify every task into one of these before starting, and follow its steps.

### 1. Fix a ticket
0. Sync with master (below).
1. Ask for the concern and a ticket number if not already given.
2. Investigate and discuss the affected files/modules first. Do **not** edit anything yet.
3. Report what's damaged/included, a rough effort/impact estimate, and flag any client-side impact.
4. Wait for explicit go-ahead before making any changes.
5. After changes, summarize exactly what was changed and why — file by file if more than trivial.
6. Do **not** run the app, run tests, or verify the fix. The user does manual, functional, and non-functional testing themselves.
7. If the user reports something failed, return to step 2 with their findings. Only treat the ticket as complete once the user confirms.

### 2. Create or redo a module
Sync with master first (below), then the same gate as above (discuss → estimate → wait for go-ahead → change → summarize), but before estimating, explicitly consider the overall concept on **both** server and client sides — this usually has a bigger footprint than a single fix. Call out any cross-repo contract changes clearly in the estimate.

### 3. Script writing (database)
- Never run scripts against the database. Never execute migrations, seeders, or queries directly.
- Only write script files when explicitly asked for one. The user runs it themselves.
- This applies regardless of task type or mode — no exceptions.

### 4. Test script creation
- Only manual/visual testing exists today — no automated functional or non-functional testing.
- When asked for tests on a piece of code, don't assume the type — propose which kinds make sense (unit, integration, e2e, load/stress, performance) and briefly say why, then let the user choose.
- Write the test scripts/files only. Do not execute them against anything, including local runs, unless explicitly told to.
- The user runs them and brings back results for interpretation/fixes.

## General rules across everything

- Never read or display contents of `.env` files, secrets, credentials, or key files.
- Never force-push or run destructive git commands (`git reset --hard`, `git clean -f`, `rm -rf`, etc.) without explicit approval each time.
- Don't run or verify code on your own initiative — always stop after making changes and give a summary, then wait.
- When in doubt about scope or intent, ask — don't assume the safer-sounding interpretation and proceed.

## Permission enforcement (`.claude/settings.local.json`)

The rules above are backed by actual tool permissions, not just instructions:
- `defaultMode: "plan"` — nothing runs without conscious approval each time.
- Hard `deny` (zero exceptions, not even prompted): all `prisma migrate`/`db push`/`db seed`/`generate` variants, `node scripts/*`, `node src/prisma/seed.js`, `npm run seed`/`prisma:sync`/`start`, `npm start`, `psql`, `pg_dump`, `pg_restore`.
- `npm run dev` and `npm test`/`npm run test` are intentionally **not** hard-denied — only gated by `defaultMode: plan` — so the user can still explicitly ask for a test run per workflow 4. Never run these on your own initiative.

## Sync with master before starting

To avoid PR conflicts, every fix (workflow 1) and module (workflow 2) starts from the latest `master`:
- `git fetch origin`. If no uncommitted tracked work is in progress: `git switch master && git pull --ff-only origin master`.
- If uncommitted tracked work exists, or the pull isn't a fast-forward, stop and ask. Untracked files (test PDFs, screenshots, SQL) can stay.
- These are read-only/sync git commands. Never `reset --hard`, force, or discard work to make a pull succeed.

## Versioning & releases (`/push`)

**A version is a push, not a ticket.** Everything ready at push time ships as ONE version, whether that's one ticket or five. The number is chosen when the push is prepared (`/push`), never while a ticket is being built. Avoid what happened on 2026-11-16: v2.11.12, .13 and .14 in one day should have been one v2.11.12.

- **Number:** `v2.MINOR.PATCH`. Each push raises PATCH by 1 and never skips a number. MINOR goes up only when the user decides (a large batch or a new module), and then PATCH resets to 0. A second push the same day, after the first is merged, is simply the next PATCH. A fix for a pushed branch that isn't merged yet goes on that same branch and version.
- **Branch:** `release/vX.Y.Z`, created from the latest `origin/master` and merged into `master` through a PR. Never commit directly to `master`. Remote is `BizSolutions-LLC/bizbuddy-v2-server` (GitHub PR links: `https://github.com/BizSolutions-LLC/bizbuddy-v2-server/compare/master...release/vX.Y.Z?expand=1`; `gh` is not installed).
- **Commit:** `<type>: vX.Y.Z — BB-### short, BB-### short`, listing every ticket in the push.
- **Changelog:** one `docs/changelog-vX.Y.Z.md` per version.
  - **Header:** branch + push date, every ticket with its status, schema change yes/no, client and mobile impact.
  - **Body:** one section per ticket.
  - The header is final at push time, never left saying "uncommitted".
- **Version field:** `"version"` in `package.json` and `package-lock.json` = `X.Y.Z` on every push, edited by hand in the release commit. Never `npm version`. No git tags.
- **Client hand-off:** stays per ticket (`docs/client-update-BB-###.md`). The changelog links to it.
- **Never committed:** test/report PDFs and xlsx in `docs/`, `docs/Screenshots/`, schema SQL the user runs by hand (`scripts/add-*.sql`), and git-ignored backups. Add files by name, never `git add -A`.
- **DB order** when a push has a schema change: the user runs the SQL → `prisma generate` → deploy → only then data scripts (old Prisma clients break on unknown enum values).
- `/push` (`.claude/commands/push.md`) does all of this with one approval checkpoint before commit + push. It never merges the PR, deploys, or runs tests, Prisma or SQL.

## Related reference

Architecture, stack, routes, and module conventions are documented separately in `docs/CLAUDE.md`. This file is about *how we work*; that one is about *what the system is*.

## Current state (as of 2026-12-11)

Release history lives in `docs/changelog-v*.md` (per-ticket details of everything already pushed). This section holds only the next push and what is still open. Long per-ticket notes for tickets pushed up to v2.11.29: CLAUDE.md in git history (commit a630b50).

**Latest push: 2026-12-18, v2.14.2** on branch `release/v2.14.2` (from `origin/master` after PR #149), `docs/changelog-v2.14.2.md`: BB-174 (report columns + B&C extra lunch). Previous: v2.14.1 (2026-12-15, BB-121 Calendar release, PR #149). Before: v2.14.0 (2026-12-15) on branch `release/v2.14.0` (from `origin/master` after PR #147), `docs/changelog-v2.14.0.md` (v2.13 skipped on purpose, user): BB-112 feedback, BB-121 follow-ups, BB-168, BB-169, BB-170, BB-171, BB-173 (server). Before that: v2.12.1 (2026-12-11, BB-167), v2.12.0 (2026-12-04, BB-121/158–166, details below).
Hand-offs of tickets that are complete on the client were removed from `docs/` on 2026-12-15 (still in git history at v2.12.1).
LOCAL AND PRODUCTION SHARE ONE DATABASE (user, 2026-11-28): local testing writes live data; columns added by SQL must stay in `schema.prisma` on every push. Uncommitted on purpose: `scripts/add-*.sql` (deleted locally once run), `scripts/check-bizsolutions-subscription-plan.js`, `.env.example` (unchecked), `docs/BB-164-sandata-evv-*.md` (internal, local only). Remote: `master`, `fix/clock-in-out-notifs` (mobile dev, unmerged), tag `backup/master-2025-09-07` (keep).

### Pushed in v2.12.1 (2026-12-11)
- **BB-167** (Payroll Grid Excel opened empty in Microsoft Excel, fine in Numbers): COMPLETE (user tested 2026-12-11). ExcelJS 4.4 writes `<legacyDrawing>` (cell notes, BB-150 leave labels) after `<picture>` (watermark); Excel enforces the order. `fixSheetElementOrder` in `utils/xlsx/reportWorkbook.js` `finish()` moves it back; `jszip` is now a direct dependency. Any template report with cell notes must go through `XL.finish`. Google Sheets integration declined as a fix (module-sized, PHI to Google without a BAA). No schema, client or mobile change.

### Pushed in v2.12.0 (2026-12-04)
Every schema change below is ALREADY in the DB (user ran the SQL; scripts deleted 2026-12-04): BB-121 `TimeLogApproval.approvalMode` + `approvedShiftId`; BB-160 `Company.leaveNoticeEnabled` + `leaveNoticeDays`; BB-161 `Company.otPreApprovalEnabled` + `otPreApprovalLeadDays` (unused) + table `OvertimeRequest`; BB-162 `Company.driverAideEnabled`.
- **BB-121** (Cutoff page): tested. Shift-zone fix (`findShiftForPunch`, `fetchScheduleForDate`, `userShiftsForPunch`; never negative hours), approve rules (Scheduled / Raw + grace / Edit with reason 5–500; multi-shift needs `shiftId`; `approvalMode` + `approvedShiftId` stored), DayCare REGULAR lunch deduction unless paid break, `otBlocks` + `availableShifts` for every company, sync job (`cutoffSyncService`, async + 409 `SYNC_IN_PROGRESS`, department-scoped recompute), `GET /api/timelogs` shift `timeZone`/`crossesMidnight`. User 2026-12-04: **List type only** in this release: GET always returns `cutoffPageView: "list"`, PATCH "calendar" → 400 `CUTOFF_CALENDAR_NOT_AVAILABLE` (Calendar later). Not changed: B&C Scheduled pay rule, Honor Punch regular cut rule. Hand-offs `docs/client-update-BB-121.md`, `docs/client-update-BB-121-sync.md`; glossary `docs/CUTOFF_PAGE_GLOSSARY.md`.
- **BB-158** (Patient signature in questionnaires): COMPLETE. Question type `signature`, sharp-normalised PNG to S3 (`AWS_S3_SIGNATURE_BUCKET`, no auto-delete), PDF + Excel show it, 2 MB body on punch/form routes. Without the env: 503 `SIGNATURE_STORAGE_OFF`. Flag: patient name + signature = health info, BAAs open. Hand-off `mobile-update-BB-158.md`.
- **BB-159** (Roster, patient's point of view): COMPLETE. `GET /api/usershifts/patient-roster` (+ `/export`), patient billing only.
- **BB-160** (Leave notice rule): `POST /api/leaves/submit` refuses From < today (company zone) + N days, 400 `LEAVE_NOTICE_REQUIRED`. Every type, every role. Hand-off `client-update-BB-160-161.md` Part A.
- **BB-161** (OT approval mode, reworked 2026-12-04): `otPreApprovalEnabled` off = post-approval (`/overtime/submit`, unchanged), on = pre-approval: `POST /api/overtime/requests` for TODAY only with a punch today (after clock-out OK; `OT_REQUEST_TODAY_ONLY`, `OT_REQUEST_NEEDS_PUNCH`, `APPROVER_REQUIRED`), approver list/approve/reject, cancel while pending. Push + in-app: approver `OVERTIME_REQUEST_SUBMITTED`, employee `OVERTIME_REQUEST_SENT` (new), `_APPROVED/_REJECTED`, approver `OVERTIME_REQUEST_CANCELLED` (new), payload `kind: "pre"`. Cutoff: paid up to schedule + approved OT (`capToPreApproval`), pending blocks approval (409 `OT_REQUEST_PENDING`), OT blocks capped (`preApprovalCap`). Also: cutoff/pay pushes paused for all companies (`PUSH_SUSPENDED`: CUTOFF_PERIOD_LOCKED, CUTOFF_PROCESSED, PAYSLIP_GENERATED; still in-app). Gaps: no-shift days, Training, Driver/Aide, `resolveConflict`, B&C approvals not capped. Awaiting the user's test after the rework. Hand-off Part B.
- **BB-162** (Driver/Aide as a company setting): COMPLETE. `driverAideEnabled` (PadPro on); off = REGULAR only (clock-in/out + punch requests convert, admin change/CSV/backtrack refuse 400 `DRIVER_AIDE_OFF`). Helpers `utils/punchTypeUtils.js`. Hand-off `mobile-update-BB-162.md`.
- **BB-163** (Map Routes gaps + GPS every minute + mileage report): COMPLETE. Interval fixed at 1 min (`BREADCRUMB_INTERVAL_MINUTES`), gap causes incl. `stationary`, `GET /api/reports/mileage` (Excel). Hand-off `mobile-update-BB-163.md`.
- **BB-164** (Sandata EVV, questionnaire only): `GET /api/system-admin/evv-workbook` (blank .xlsx, no PHI, `utils/generateEvvQuestionnaireWorkbook.js`). Hand-off `client-update-BB-164.md`. Integration NOT built: on hold until the prospect's answers + Sandata spec (`docs/BB-164-sandata-evv-plan.md`, local only).
- **BB-165** (Patient Hours Excel shifts per patient): COMPLETE. Shifts table under each patient (duration, punches, billable, not billable yet), Punches sheet "Shift duration". Rule (also BB-159): shifts always earliest first by time of day.
- **BB-166** (Biometric Data Policy page): doc only, `client-update-BB-166.md` (CCPA wording, signatures section; for legal review).
- **Mobile:** one consolidated hand-over `docs/mobile-update-2026-12-04-handover.md` (Part 1 new: BB-163, BB-158, BB-162 regular-only when off, BB-128 Locate now, BB-124/151 checks, BB-160, BB-161; Part 2 still open from BB-143: BB-141, BB-134, BB-129, checks; questions A–H). Not sent yet.

### Still open (BB-168 to BB-173 below are pushed in v2.14.0, still to be tested)
- **BB-174** (Punch Logs report columns), pushed in v2.14.2 (2026-12-18). Part 1 COMPLETE (user, 2026-12-18): D/A AM / Regular / D/A PM follow `Company.driverAideEnabled` (was: any DA punch in the rows), PDF + Excel + Details CSV; Punch type column hidden when Driver/Aide is off unless the report has Training punches (user); no "All punch types" label then (Payroll Grid subtitle guarded). Payroll Grid layout not changed. No client / mobile change. Part 2 (choose the Punches-table columns) built 2026-12-18, awaiting client + test: `GET /api/reports/punch-logs/columns?format=xlsx|pdf|csv&scope=` + `columns=key,key` on the report (omit = every column, unchanged); catalog `services/Reports/punchLogColumns.js`; Excel Detail + PDF + Details CSV, Payroll Grid excluded; fixed order, on/off only, remembered per user in the browser (user). Hand-off `docs/client-update-BB-174.md`. Part 3 (B&C extra lunch on a short punch) COMPLETE (user tested 2026-12-18: Gemma 12-12 → 10.88h, 12-13 → 11.12h re-approved Raw, cutoff 73h): `bncStrategy.computeBnC` fallback lunch (no lunch punched/placed, shift lunch deductible) now needs the punch to last after-hours + lunch (as `autoBreakService`) and no lunch on an earlier punch that day (`hadLunchEarlierThatDay`). Scope check `scripts/check-bb174-bnc-fallback-lunch.js` (read-only, run by user 2026-12-18): all dates only 2 punches, Navarette, Gemma 12-12 6–8 PM (Raw 1.00 → 2.00) and 12-13 6–9 PM (Edit 2.00 → 3.00), open cutoff 11-30 – 12-13; Sync keeps approved hours (BB-040), so they are re-approved by hand, no data script. Not fixed (user to decide): later punches on a worked day marked late from the first shift start (47 punches since April, report-only).
- **BB-121 Calendar release (pushed in v2.14.1, 2026-12-15; awaiting deploy, the client change and the production check):** user tested it and wants it in production. Server: `companySettingsController` returns and saves each company's own `cutoffPageView` (List by default); the local `CUTOFF_CALENDAR_PREVIEW` switch and 400 `CUTOFF_CALENDAR_NOT_AVAILABLE` are removed (local testing now saves the real setting). Order: server first, then client. A company already saved as "calendar" switches when both are live. Hand-off `docs/client-update-BB-121-calendar-release.md`.
- **BB-173** (edit the Patient Roster by drag and drop, server built 2026-12-15, awaiting client + test; no SQL, no mobile): `GET /api/usershifts/patient-roster/available` (free / check / unavailable per slot + day) and `POST …/patient-roster/changes` (add / move / remove, all or nothing, one notification per employee), `services/Schedules/patientRosterEditService.js`; lock rules shared with the roster view in `rosterRules.js` (`lockedDates`, `editable`, `lockedReason`). Rules (user): everyone who can view can edit (admin, SV, superadmin, B. Buddy, whole company), past / ended / punched shifts closed, Patients view only. Person on leave stays, a replacement is added beside them; anyone with leave that day (pending too) can't be added, because calcDailyHours would count the new shift into the leave. Known: editing the recurring schedule later brings a moved / removed shift back. Hand-off `docs/client-update-BB-173.md` (also Expand + Fit zoom, client only).
- **BB-171** (PadPro Training is not OT, built 2026-12-15, awaiting test; no SQL): reverses BB-149 for PadPro only (`trainingCountsTowardOt`, `config/companyTypes.js`): Training stays out of the 80h (`cutoffOtService`, `/approvals` OT breakdown, OT-request eligibility), paid under TR with no cap; fixed-hours day-off training = TR on top, not OT (payroll export + Payroll Grid, never twice when an older OT block still holds it). All companies: locked-cutoff report rows carry `training`, so mixed days split Regular / TR and a Driver/Aide day moved to Training keeps its hours. Processed cutoffs keep their stored OT; open ones change on Sync. FLAGGED to the user: California generally counts required training as hours worked; PadPro payroll/legal to confirm. No client change needed (`docs/client-update-BB-171.md`). Already processed or locked cutoffs: `scripts/fix-padpro-bb171-training-ot.js` (check only by default; `--period S:E --apply` (`--by <admin email>` optional) reopens, corrects OT + payroll export, checks, sets the old status back in one transaction, no notifications; `--revert`). Checked 2026-12-15: Nov 25 – Dec 8 has no approved Training, nothing to fix; Nov 11–24 (processed) 21 to fix, −149.11h OT: user decided to correct it (PadPro raised it) and skip the written payroll/legal confirmation; APPLIED by the user 2026-12-15, re-check 0 to fix / 0 to review (keep the backup json for `--revert`; don't reopen + Sync that cutoff with pre-BB-171 code, it would bring the OT back). Until BB-171 is deployed, the live Payroll Grid shows 0 TR for the three fixed-hours SVs. Also open there: 5 Driver/Aides with 19.12h real OT never approved.
- **BB-170** (fixed-hours absences, built 2026-12-15, awaiting test): `fixedHoursService.computeFixedHoursAbsences`: flat hours − absent rostered days × (flat ÷ rostered days); absent = past UserShift day, no punch, no paid leave, no Identified Holiday Leave (BB-169 hook `holidayLeaveDatesFor`, empty for now); unpaid leave = absent (split day = unpaid share); no roster = flat + `noSchedule`; manual override never recalculated, `PATCH …/fixed-hours/:id { auto: true }` clears it; open cutoffs only. `/approvals` `fixedHours[].absences`. Hand-off `docs/client-update-BB-170.md`. Live effect: PadPro's open cutoff recalculates on the next review load after deploy.
- **BB-168** (Intelligent Leave Request, built 2026-12-15, SQL run, partly tested on Little Sprouts): PASSED: request form (whole / partial / clocked in / untick shift), approval hours + balance, cutoff with no conflict, Raw + Schedule pay, `SHIFT_ON_LEAVE`. NO RESULT SEEN YET: leave approved first then part of the day worked (conflict → Honor punch / auto-resolve shortens + refunds, Sync again = no second refund), worked-day refusal, Payroll Grid SL on a locked cutoff, Driver/Aide, B&C, mobile. SQL `scripts/add-leave-day-trim-bb168.sql` (LeaveDay.originalHours + trimmedAt). Shift day leave = chosen shift(s) minus counted punches (`leaveUtils` `minusPunches` option on calcDailyHours/leaveDayWindows, `leaveDayPlan` per-day status leave/partial/worked/clocked_in/default/off); no shift = default as before. Submit refuses worked / clocked-in days (409 `LEAVE_DAY_WORKED` / `LEAVE_DAY_CLOCKED_IN`, 400 `LEAVE_NO_HOURS`), notice rule exempts punched days, overlap 409 now only no-shift days. `/affected-schedules` returns `days` + `totalHours` + `refusedDays` (+ `?excludedShiftIds=`). Approval prices with punches out. Cutoff: non-overlapping leave+punch = no conflict (`leaveRecord.partOfDay`, leave row kept); overlapping follows `leaveConflictAutoRevert` / approver; honor punch on a partly worked shift day SHORTENS (`leaveConflictCredit.shrinkLeaveDay`, unpaid cut first, paid refunded), whole shift/no shift = BB-125 revert. Payroll Grid locked SL counts LeaveDay even with a punch. Pay side (user, 2026-12-15, `services/Leave/partialLeaveService.js`): on a shift partly on approved leave, Schedule pays only the worked part (409 `SHIFT_ON_LEAVE` if none), no grace, no automatic lunch (punched lunch only), DayCare + Driver/Aide + B&C; `/approvals` `availableShifts[].onLeave` + `segmentOnLeave`. Open: Edit can still be set over leave time; nearly full shift + a few minutes of leave also skips the automatic lunch. Driver/Aide needs AM/Regular/PM rostered (user). Live effect: existing whole-day leaves with a later partial punch now shorten instead of revert. Hand-offs `client-update-BB-168.md`, `mobile-update-BB-168.md`.
- **BB-169** (Identified Holiday Leave, built 2026-12-15, SQL run, awaiting test): SQL `scripts/add-holiday-leave-bb169.sql` (Holiday.isHolidayLeave/appliedAt/appliedById, tables HolidayLeaveTarget + HolidayLeaveGrant, PayrollExport.hlHours) → `prisma generate` → deploy. `/api/holidays` CRUD + `/:id/compute` (preview) + `/:id/apply` (`services/Features/holidayService.js`, `grantsFor` reader). Rules (user): recipient hours = rostered UserShift hours that day (DA = all shifts, no roster = skipped); HL paid worked or not, OT counts worked hours only; fixed-hours: HL inside the fixed rate (BB-170 doesn't deduct, reports Regular = fixed − SL − HL); leave by a recipient only flagged; type = label, no multiplier; date/switch/recipient change clears grants; processed cutoffs' payroll export not rewritten. Readers: BB-170 hook, Payroll Grid HL column + "HL" label (old "HOL" gone), payroll export `HLHours`, attendance (absence excused only for HL recipients), `/approvals` `holidayLeave`. Not changed: morning report still skips absence alerts on any company holiday; old payroll module holidayPay. Hand-off `docs/client-update-BB-169.md`. Time-sensitive: Dec 25 / Jan 1.
- **BB-121 split punches in one shift (found 2026-12-15, not built, user: settle by editing the punch for now):** DayCare Regular Scheduled pays the full shift per punch and rewrites each punch to the shift times (two punches → 16h, then identical duplicates, likely Miguel Alviar Nov 26); the 60-min minimum lunch is taken per punch. Seen: Miguel Alviar Nov 19 / 25 / 27 (BizSolutions). Proposed if it recurs: Scheduled once per shift (409 `SHIFT_ALREADY_PAID`) + lunch once per shift with the gap counted.
- **BB-121 Driver/Aide auto clock-out (fixed 2026-12-15, awaiting test):** `liveUserService.createLiveUser` used only the roster's latest shift end; PadPro rosters only Regular Shift (8:00–1:30), so DA punches closed at 1:30 and Driver PM was cut off (Robert Ramirez Nov 25 / 30). DRIVER_AIDE / DRIVER_AIDE_PM now end at the "Driver/Aide PM Shift" end (rostered, else company template, as `resolveDriverAideSegments`). New clock-ins only. Hand-off `client-update-BB-121.md` items 9–10.
- **BB-121 BizSolutions (Manila shift, LA company), found 2026-12-15, not built:** Carlo Corcuera Fri Nov 27 4 PM LA = Sat Nov 28 8 AM Manila; the roster has Development Team on Fri Nov 27 only (Nov 28 empty). Approve Schedule still found a shift (8h) through the recurring-schedule fallback, whose ±1-day "adjacent day" rule makes an off day look scheduled; the punch's stored `scheduledHours` reads 2 (source not confirmed, needs the `/approvals` row values). To decide: should a punch on a Manila day without a rostered shift be "No schedule" (Actual only)? Client preview fix = hand-off item 5.
- **Security Monitor IPs (no label):** "Request flood" warning for 172.68.175.122 (a Cloudflare address). Likely `trust proxy 1` sees Cloudflare instead of the user if the API is behind Cloudflare (affects rate limits, BB-137 login IPs, BB-134 proof). Not built; user to confirm whether the API domain goes through Cloudflare, then read `CF-Connecting-IP` from Cloudflare ranges.
- **BB-164** Sandata EVV integration: on hold (see above). Next: inquiry to Sandata/DHCS, HIPAA/BAA groundwork (Render + AWS coverage), then phase 1.
- **BB-114** (API endpoint improvement): OPEN, do not close. Plan of record `docs/BB-114-endpoint-plan.md` (read it first on resume). Phase 0 diag SQL (`scripts/diag-bb114-*.sql`) for the user to run; batch 1 planned, no code yet.
- **BB-161 follow-ups:** cap gaps listed above; mobile approver screen (question C6).
- **BB-163 follow-up:** long-term per-punch mileage summary (raw points expire after 90 days; first PadPro points Nov 30 → gone ~Feb 28 2027, build + backfill before then). Watch breadcrumb DB growth (`scripts/check-bb128-breadcrumb-db.js`). Not built: hiding points recorded after clock-out.
- **BB-154 / BB-155:** punch freeze for billing, questionnaire patient number; `buildShiftMatcher` still reads shifts by company date (switch to BB-121's shift-zone lookup).
- **BB-141:** supervisors can view face photos company-wide (user to decide team-only). Don't turn face capture on until the mobile release sends photos.
- **BB-158 / BB-166:** HIPAA BAAs (clients with patients, AWS, Render) not done.
- **BB-127** (punches without coordinates): investigated, nothing built; option A = `requireLocationOnPunch` setting.
- **BB-128 Locate now:** waits for the mobile release.
- **BB-117:** sign-out token clear waits for the mobile dev; retired companies not yet `isActive = false`.
- **BB-124 declined items:** `resolveConflict` not segment-aware for Driver/Aide; cutoff review skips the leave row on all-excluded days; conflict rows show the policy id.
- **BB-125:** multi-day leaves reverted whole under the old rule (Violeta Ardevela, Evelyn Garnace, Albert Dalere) not re-checked per day; user may decide.
- **BB-157:** demo company Little Sprouts Learning Nest isn't flagged as a test company.
- **Account deletion workflow:** approve/reject does nothing yet (separate ticket, no label).

Remove or update this section as tickets close.
