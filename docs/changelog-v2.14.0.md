# Changelog — v2.14.0

**Branch:** `release/v2.14.0` (pushed 2026-12-15), from `origin/master` (after PR #147). **Minor release** (user decision: large batch + cutoff page). v2.13 was skipped on purpose.

**Tickets:**
- BB-112 In-app feedback in System Admin: reports page, team email, optional screenshot. **Built, awaiting test.**
- BB-121 Cutoff follow-ups: grace settings, Reset OT, suggested shift, Driver/Aide auto clock-out, faster requests. **Built; Driver/Aide auto clock-out awaiting test.** The Calendar page stays off: List only.
- BB-168 Intelligent Leave Request. **Built, partly tested** (request form, approval hours, balance and cutoff pay passed on Little Sprouts).
- BB-169 Holidays + Identified Holiday Leave. **Built, awaiting test.**
- BB-170 Fixed-hours employees: absences deducted. **Built, awaiting test.**
- BB-171 PadPro: Training is not overtime. **Built.** Nov 11–24 corrected by script (checked: 0 left to fix); reports awaiting test.
- BB-173 Edit the Patient Roster (server part). **Built, awaiting the client and test.**

**Schema change:** YES, additive only.
- BB-168: `LeaveDay.originalHours`, `trimmedAt`. SQL run.
- BB-169: `Holiday.isHolidayLeave`, `appliedAt`, `appliedById`, tables `HolidayLeaveTarget` + `HolidayLeaveGrant`, `PayrollExport.hlHours`. SQL run.
- BB-112: `Feedback.screenshotKey`, `screenshotMeta` (SQL run); table `SystemNotificationRecipient` (SQL run, confirmed by the user 2026-12-15).

**Order:** SQL → merge → deploy (runs `prisma generate`). **Env:** none required. `FEEDBACK_EMAIL_TO` is optional. Never set `CUTOFF_CALENDAR_PREVIEW` on Render. **Data scripts:** none left to run.

**Live impact:**
- BB-170: open cutoffs of fixed-hours employees recalculate when the cutoff page is next opened: absent days come off the flat hours.
- BB-171: PadPro's open cutoffs drop Training from overtime on the next Sync.
- BB-169: an ordinary company holiday no longer excuses an absence. Only an applied Holiday Leave does, for its recipients.
- BB-168: an approved whole-day leave with a later partial punch is shortened instead of fully returned. Scheduled approval on a shift partly on leave pays only the time worked.
- BB-121: a grace setting of 0 now means off. B&C Raw approvals also get the early clock-out grace.

**Client impact:** `docs/client-update-BB-112-feedback.md`, `client-update-BB-121.md`, `client-update-BB-168.md`, `client-update-BB-169.md`, `client-update-BB-170.md`, `client-update-BB-173.md`. BB-171 needs none.

**Mobile impact:** BB-168 (`docs/mobile-update-BB-168.md`), also listed in `docs/mobile-update-2026-12-04-handover.md`.

**Docs removed:** 19 hand-offs of tickets that are complete on the client (BB-106, 115, 119, 128 ×2, 129 ×2, 132, 133, 135, 139, 154 ×2, 155, 156, 158, 159, 162, 163). They stay in git history (v2.12.1).

---

# BB-112 — In-app feedback in System Admin

**What:** Send Feedback reports were saved but nobody could see them.

**Changes**
- `feedbackAdminController.js`, `feedbackAdminService.js` (new): list, summary, full detail, status.
- `notificationRecipientService.js` (new): who gets the team email, edited on the Feedback page.
- `feedbackScreenshotService.js` (new): optional screenshot, resized, kept 90 days in private storage. A failed upload never loses the report.
- `feedbackController.js`: screenshot + team email. `app.js`: 5 MB body limit on `/api/feedback` only.
- `feedback-received.html`, `templates.json`, `emailTemplateCatalog.js`: the email.

**Endpoints:** `GET /api/system-admin/feedback`, `GET` / `PATCH …/feedback/:id`, `GET` / `PUT …/feedback/recipients`.

# BB-121 — Cutoff follow-ups

- `graceRules.js` (new), `bncCutoffStrategy.js`, `daycareCutoffStrategy.js`, `cutoffApprovalsController.js`: one grace rule from company settings, measured against the punch's own shift; 0 = off.
- `cutoffPeriodController.js`, `cutoffPeriodRoutes.js`: OT block `action: "reset"`; `suggestedShift` and `graceRules` on `/approvals`.
- `liveUserService.js`: Driver/Aide punches close at the Driver PM end instead of the Regular end. New clock-ins only.
- `companySettingsController.js`: grace 0 is saved; local-only Calendar preview switch (off unless set).
- `app.js`: browsers may reuse the CORS pre-check for 2 hours. Allowed origins are unchanged.

# BB-168 — Intelligent Leave Request

**What:** on a scheduled day, leave = the shift minus the time punched.

**Changes**
- `leaveUtils.js`, `leaveController.js`, `leaveApprovalService.js`: per-day plan, new refusals, approval priced on what's left, notice rule exempts punched days.
- `leaveConflictCredit.js`: honoring a punch shortens the leave day and returns only the worked hours.
- `partialLeaveService.js` (new), both cutoff strategies, `timeLogComputeService.js`, `bncStrategy.js`: no double pay on a shift partly on leave; no automatic lunch there.
- `cutoffPeriodController.js`, `timeLogController.js`, `punchLogPayrollGrid.js`: conflicts only when times overlap; the matching shift first; SL counted on a punched day.

**Endpoints:** `GET /api/leaves/affected-schedules` adds `days`, `totalHours`, `refusedDays`, accepts `excludedShiftIds`. Submit adds `LEAVE_DAY_WORKED`, `LEAVE_DAY_CLOCKED_IN`, `LEAVE_NO_HOURS`. Cutoff approve adds 409 `SHIFT_ON_LEAVE`.

**Open:** Edit can still be set over leave time; a nearly full shift with a few minutes of leave skips the automatic lunch.

# BB-169 — Holidays + Identified Holiday Leave

**What:** a holiday is an ordinary day unless marked as Holiday Leave with recipients, who get their rostered hours that day. Only worked hours count toward OT.

**Changes:** `holidayService.js`, `holidayController.js`, `holidayRoutes.js` (new); HL in the Payroll Grid, payroll export, cutoff review and attendance.

**Endpoints:** `/api/holidays` (list, create, edit, delete), `POST /:id/compute`, `POST /:id/apply`.

**Time-sensitive:** Dec 25 and Jan 1 must be set up and applied before those cutoffs are processed.

# BB-170 — Fixed-hours absences

**What:** fixed hours − absent rostered days. Paid leave and Holiday Leave aren't deducted. A manual override is never recalculated.

**Changes:** `fixedHoursService.js`, `cutoffPeriodController.js`.

**Endpoints:** `/approvals` → `fixedHours[].absences`; `PATCH …/fixed-hours/:id { auto: true }` returns to the calculated hours.

# BB-171 — PadPro: Training is not overtime

**What:** Training is paid at its real hours under TR and never counts toward the 80h. A fixed-hours employee's day-off training is TR, on top. Other companies keep BB-149.

**Changes:** `companyTypes.js` (the switch), `cutoffOtService.js`, `cutoffPeriodController.js`, `overtimeController.js`, `payrollExportService.js`, `punchLogPayrollGrid.js`. `punchLogReportService.js`, all companies: a day with regular and training punches now splits correctly.

**Data:** `scripts/fix-padpro-bb171-training-ot.js`, applied by the user to Nov 11–24 on 2026-12-15. Undo with `--revert` (needs the local backup file).

# BB-173 — Edit the Patient Roster (server)

**What:** see who can cover a shift, then add, move or remove people and save all at once.

**Changes:** `patientRosterEditService.js`, `rosterRules.js` (new), `patientRosterService.js` (`lockedDates`, `editable`, `lockedReason`), `patientRosterController.js`, `userShiftRoutes.js`.

**Endpoints:** `GET /api/usershifts/patient-roster/available`, `POST /api/usershifts/patient-roster/changes` (all or nothing, 409 `ROSTER_CHANGES_REFUSED`).

**Known:** editing a recurring schedule later brings a moved or removed shift back on its old day.
