# Changelog — v2.12.0

**Branch:** `release/v2.12.0` (pushed 2026-12-04), from `origin/master` (after PR #145). **Minor release** (user decision: large batch + new modules).

**Tickets:**
- BB-121 Cutoff page: shift-zone fix, final approve rules, lunch on approval, sync job. **Complete** (user: tested). **List type only** in this release; the Calendar type is held back.
- BB-158 Patient / representative signature in questionnaires. **Complete** (user: S3 + env done, tested).
- BB-159 Roster from the patient's point of view (JSON + Excel). **Complete** (user: "fine now").
- BB-160 Leave notice rule (earliest leave start date). **Built, awaiting the user's test.**
- BB-161 OT approval mode: pre-approval (request during today's shift, push notifications) vs post-approval; cutoff/pay pushes paused. **Built, awaiting the user's test** (reworked 2026-12-04).
- BB-162 Driver/Aide punch types as a company setting (off = Regular only). **Complete** (user: "seems fine").
- BB-163 Employee Map Routes gaps, GPS every minute, mileage report. **Complete** (user: "seems fine").
- BB-164 Sandata EVV questionnaire workbook (System Admin). **Built, awaiting the user's test.** The integration itself is NOT built (on hold; internal plan stays local).
- BB-165 Patient Hours Excel: shifts per patient. **Complete** (user: "seems right now").
- BB-166 Biometric Data Policy page text. **Doc only** (client hand-off, for legal review).

**Schema change:** YES, all already applied in the database by the user (scripts stay out of git and were deleted locally once run):
- BB-121: `TimeLogApproval.approvalMode`, `TimeLogApproval.approvedShiftId` (nullable).
- BB-160: `Company.leaveNoticeEnabled` (default false), `Company.leaveNoticeDays` (default 14).
- BB-161: `Company.otPreApprovalEnabled` (default false), `Company.otPreApprovalLeadDays` (default 1, no longer used, kept), new table `OvertimeRequest` (no relations/FKs; indexes `[companyId, date]`, `[userId, date]`, `[approverId, status]`).
- BB-162: `Company.driverAideEnabled` (default false; on for PadPro).

Additive only, names match Prisma's, so Render's pre-deploy `prisma db push` finds nothing to change. **Order:** SQL (done) → merge → deploy (runs `prisma generate`). **Env:** `AWS_S3_SIGNATURE_BUCKET` (BB-158; set locally and on Render by the user). **Data scripts:** none.

**Live impact:**
- BB-121: DayCare REGULAR approvals now deduct unpaid lunch; Edit needs a reason; multi-shift Scheduled approvals need a shift pick; cutoff page type is always List.
- BB-161: cutoff / pay notifications (cutoff locked, cutoff processed / payroll updated, payslip generated) are no longer pushed to phones for any company; they stay in the in-app list.
- BB-162: every company except PadPro saves Driver/Aide punches as Regular.
- BB-163: breadcrumbs are collected every minute where breadcrumbs are on.
- BB-160 / BB-161: nothing changes until a company turns the rule on (off everywhere).

**Client impact (web):** hand-offs
- `docs/client-update-BB-121.md` (List only for now), `docs/client-update-BB-121-sync.md`, glossary `docs/CUTOFF_PAGE_GLOSSARY.md`
- `docs/client-update-BB-158.md`
- `docs/client-update-BB-159.md`
- `docs/client-update-BB-160-161.md` (Part A leave notice, Part B OT approval mode)
- `docs/client-update-BB-162.md`
- `docs/client-update-BB-163.md`
- `docs/client-update-BB-164.md` (System Admin button)
- `docs/client-update-BB-166.md` (policy page text)

**Mobile impact:** yes. One consolidated hand-over: `docs/mobile-update-2026-12-04-handover.md` (BB-163 GPS every minute, BB-158 signature, BB-162 Regular-only when off, BB-160 leave notice, BB-161 Request OT + new push codes, plus items still open from BB-143). Per-ticket references: `docs/mobile-update-BB-158.md`, `docs/mobile-update-BB-162.md`, `docs/mobile-update-BB-163.md`.

---

# BB-121 — Cutoff page: shift time zone, approve rules, sync

**What:** Found while testing the Calendar with BizSolutions LLC (Los Angeles company, Manila shifts). Shifts were read in the company zone, so late / undertime / OT were wrong and DayCare "Approve Schedule" could store negative hours. Fixed the lookup everywhere it matters, finalised the approve rules, and made Sync a background job.

**Changes:**
- `services/Cutoff/shiftLookupUtils.js`: `findShiftForPunch` (punch date and times in `Shift.timeZone`, else company); `fetchScheduleForDate` no longer picks the next day's shift west of UTC.
- `services/Cutoff/daycareCutoffStrategy.js`: single / bulk approve + `resolveConflict` use the shift-zone lookup; `regularApprovalTimes`: Scheduled = shift start → end minus unpaid lunch (+ real time past the end with OT), Raw = real punch + grace, Edit = edited times with a reason (5–500, `EDIT_REASON_REQUIRED`); REGULAR approvals deduct `lunchDeductionFor` unless `Department.paidBreak`; multi-shift Scheduled needs `shiftId` (`SHIFT_REQUIRED` / `SHIFT_NOT_ON_DAY`, bulk returns `needsShiftPick`); no shift → 400 `NO_SHIFT_FOR_DAY` (bulk `noShift`); hours never negative.
- `services/Cutoff/bncCutoffStrategy.js`: Edit reason; B&C Scheduled pay rule unchanged.
- `services/timeLogComputeService.js`: shifts via `userShiftsForPunch` (company day ±1, shift zone).
- `services/Cutoff/cutoffSyncService.js` (new): in-memory sync job (employees / punches / recalculate), recompute scoped to the cutoff's department, Driver/Aide segments restored.
- `services/Cutoff/cutoffStatusEventService.js`: last sync stored as action "sync" (`lastSync`), hidden from `statusHistory`.
- `controllers/Features/cutoffPeriodController.js` + `routes/Features/cutoffPeriodRoutes.js`: `POST /:id/sync?async=1` → 202, `GET /:id/sync/:syncId|current`, `blockWhileSyncing` on cutoff writes (409 `SYNC_IN_PROGRESS`); `/approvals` sends `otBlocks` and `availableShifts` for every company and `approvedShift`; Daily breakdown dates read as UTC.
- `controllers/Features/timeLogController.js`: `GET /api/timelogs` shift objects add `timeZone`, `crossesMidnight`, matched in each shift's zone.
- `controllers/Account/companySettingsController.js`: **List type only**: GET always returns `cutoffPageView: "list"`, PATCH `"calendar"` → 400 `CUTOFF_CALENDAR_NOT_AVAILABLE`.
- `prisma/schema.prisma`: `TimeLogApproval.approvalMode`, `approvedShiftId`.
- Docs: `docs/TIMEKEEPING_GLOSSARY.md`, `docs/CUTOFF_PAGE_GLOSSARY.md`, `docs/client-update-BB-121.md`, `docs/client-update-BB-121-sync.md`.

**Data repair:** Reset Nov 1 + Sync from the UI (no script).
**Open:** Calendar type (later release); B&C Scheduled pay rule (confirm with B&C); Honor Punch regular still uses the old cut rule.

---

# BB-158 — Patient signature in questionnaires

**What:** New question type `signature`: the patient or their representative signs on screen at clock-out.

**Changes:**
- `services/Features/taskReportSignatureService.js` (new): checks the answer `{ signerType: patient|representative, name, relationship, image, signedAt? }` (blank refused, ≤ 200 KB), normalises with sharp (black on white PNG ≤ 800×400), uploads to S3 `signatures/<companyId>/<yyyy-mm>/<id>.png` (`AWS_S3_SIGNATURE_BUCKET`, no auto-delete); stores server `signedAt`, `clientSignedAt`, `signatureId`, `sha256`, size, internal key.
- `services/Features/taskReportFormService.js`, `taskReportFormResponseService.js`, `taskReportFormAssignmentService.js`, `taskReportFormExportService.js`: new type, draft re-save keeps `{ signatureId }`, replaced/cleared images deleted, failed clock-out discards uploads; views add `signatures { qid: { url, expiresAt } }` (5-minute links); open-form endpoints add a `patient` hint.
- `utils/generateTaskReportFormPDF.js`: image + "Signed by … · time". `utils/generateTaskReportResponsesXlsx.js`: "Signature included: name (patient), signed …".
- `utils/s3.js`: signature bucket helpers. `app.js`: 2 MB JSON limit on `/api/task-report-forms/me/punch/` and `/api/timelogs/time-out`. `controllers/Features/timeLogController.js`: signatures at clock-out.

**Errors:** 503 `SIGNATURE_STORAGE_OFF` when the bucket env is missing.
**Open:** patient name + signature = health information; BAAs (clients with patients, AWS, Render) not done.

---

# BB-159 — Roster from the patient's point of view

**What:** Patient billing companies can see the roster per patient: patient → slot (shift times) → day → scheduled employees, with approved and pending leave, hours and an Excel export.

**Changes:**
- `services/Schedules/patientRosterService.js` (new), `utils/generatePatientRosterXlsx.js` (new: Summary, Patient roster grid, Assignments), `controllers/Features/patientRosterController.js` (new).
- `routes/Features/userShiftRoutes.js`: `GET /api/usershifts/patient-roster?from&to[&departmentId][&patientIds]` and `/patient-roster/export` (admin, supervisor, superadmin; ≤ 62 days; 403 `PATIENT_BILLING_OFF`).
- `services/Reports/punchLogPayrollGrid.js`: exports `leaveCode`.
- Slots are always earliest first by time of day (then end time, then name).

---

# BB-160 — Leave notice rule

**What:** A company can require leave to be filed at least N calendar days ahead.

**Changes:**
- `prisma/schema.prisma`: `Company.leaveNoticeEnabled`, `leaveNoticeDays`.
- `controllers/Account/companySettingsController.js`: both fields on GET / PATCH (1–365); history labels "Leave notice rule", "Leave notice (days)" (`services/Company/companySettingsEventService.js`).
- `controllers/Features/leaveController.js` (`submitLeaveRequest`): From < today (company zone) + N days → 400 `LEAVE_NOTICE_REQUIRED` `{ message, earliestDate, noticeDays }`. Every leave type and role; filed leaves untouched.

---

# BB-161 — OT approval mode (pre-approval vs post-approval)

**What:** `otPreApprovalEnabled` is the company's OT approval mode. Off = post-approval (the existing `/overtime/submit` flow, unchanged). On = pre-approval: the employee requests OT during today's shift (or later the same day after clock-out), the approver decides, and only approved OT is paid past the schedule. First company: Little Sprouts Learning Nest.

**Changes:**
- `prisma/schema.prisma`: Company fields + table `OvertimeRequest`.
- `services/Features/overtimeRequestService.js` (new): requests for today only with a punch today (`OT_REQUEST_TODAY_ONLY`, `OT_REQUEST_NEEDS_PUNCH`), approver required (`APPROVER_REQUIRED`), one open per day (409 `OT_REQUEST_EXISTS`), 0.25–16 h in quarter hours, cancel while pending; approver list (admins company, supervisors team), approve (may lower hours) / reject; each decision recomputes the day's OT blocks; `capToPreApproval` (paid window = shift start → shift end + approved hours; pending → 409 `OT_REQUEST_PENDING`); `requestsForPeriod`.
- Notifications (push + in-app): approver `OVERTIME_REQUEST_SUBMITTED`, employee `OVERTIME_REQUEST_SENT` (new, confirmation with the same details), employee `OVERTIME_REQUEST_APPROVED` / `_REJECTED`, approver `OVERTIME_REQUEST_CANCELLED` (new); payload `{ kind: "pre", overtimeRequestId, requesterId, date, hours, status }`. `services/notificationTargets.js`: routes for the new codes.
- `services/notificationService.js`: `PUSH_SUSPENDED` (user decision): `CUTOFF_PERIOD_LOCKED`, `CUTOFF_PROCESSED`, `PAYSLIP_GENERATED` are no longer pushed; still in-app.
- `controllers/Features/overtimeRequestController.js` (new), `routes/Features/overtimeRoutes.js`: `POST /api/overtime/requests`, `GET /requests/my`, `PUT /requests/:id/cancel`, `GET /requests`, `PUT /requests/:id/approve|reject`.
- `controllers/Features/overtimeController.js`: `/overtime/submit` → 403 `OT_PREAPPROVAL_REQUIRED` in pre-approval mode.
- `services/Cutoff/cutoffOtService.js`: `preApprovalCap` (daily: that day; cutoff basis: the cutoff's days).
- `services/Cutoff/daycareCutoffStrategy.js`: single + bulk REGULAR approve apply the cap (bulk `otRequestPending`).
- `controllers/Features/cutoffPeriodController.js`: `/approvals` adds `otPreApproval { enabled, mode }` + `otRequests`.
- `controllers/Account/companySettingsController.js` + events service: setting + history label "OT approval: pre-approval". `otPreApprovalLeadDays` is no longer used.

**Not capped:** days with no shift, Training, Driver/Aide segments, `resolveConflict`, B&C approvals (B&C OT blocks are capped). A punch approved before its request was approved stays capped: Reset and approve again.
**Open:** mobile approver screen (hand-over question C6).

---

# BB-162 — Driver/Aide punch types as a company setting

**What:** Driver/Aide AM / PM / full-day punch types only for companies that turn them on (PadPro). Off = every punch is Regular. Training is always allowed; past punches keep their type.

**Changes:**
- `prisma/schema.prisma`: `Company.driverAideEnabled`. `utils/punchTypeUtils.js`: `allowedPunchType`, `companyDriverAideEnabled`.
- `controllers/Features/timeLogController.js`, `requestPunchLogController.js`: Driver/Aide saved as REGULAR when off (never fails); admin punch-type change → 400 `DRIVER_AIDE_OFF`.
- `services/Features/punchLogImportService.js`, `backtrackImportService.js`, `utils/csvPunchLogParser.js`, `controllers/Features/punchLogImportController.js`: imports refuse Driver/Aide when off; the CSV template follows the setting (replaces the `BNC_COMPANY_IDS` punch-type checks).
- Company settings GET / PATCH + history label "Driver/Aide punch types".

---

# BB-163 — Employee Map Routes, GPS every minute, mileage report

**What:** Routes showed "No location" because the app stopped sending in the background. Breadcrumbs are now collected every minute (team decision), Routes explains gaps, and a mileage report reads the same points.

**Changes:**
- `services/Locations/breadcrumbService.js`: `BREADCRUMB_INTERVAL_MINUTES = 1`; `services/Locations/employeeMapService.js`, `liveMapService.js`: `expectedPoints`, `coverage`, `gapMinutes`, `stationaryMinutes`, gap `cause` (stationary | app_closed | background_paused | low_battery | unknown), `movedMeters`, edge gaps, `points[].source`; Live stale after 3 minutes.
- `controllers/Account/companySettingsController.js`: GET always returns `breadcrumbIntervalMinutes: 1`; PATCH ignores it.
- `services/Reports/mileageReportService.js`, `utils/generateMileageReportXlsx.js`, `controllers/Reports/mileageReportController.js`, `routes/Reports/mileageReportRoutes.js` (all new), `routes/index.js`: `GET /api/reports/mileage?from&to&departmentId&employeeIds` (≤ 31 days; Summary + Daily sheets).
- `scripts/check-bb128-breadcrumb-intervals.js`: assumes 1 minute.

**Open:** long-term per-punch mileage summary before raw points expire (90 days; first PadPro points gone ~Feb 28 2027); DB growth check after a week.

---

# BB-164 — Sandata EVV questionnaire workbook

**What:** A prospect wants BizBuddy connected to Sandata EVV. This release only adds the questionnaire download; the integration is on hold until their answers and Sandata's specification arrive.

**Changes:** `utils/generateEvvQuestionnaireWorkbook.js` (new: Instructions, Organization, Programs & Services with a service code table, Current EVV Setup, Patients & Caregivers, Visits & Corrections with a reasons table, Payroll / Billing / Privacy, Branches & Contacts; no patient or caregiver personal data), `controllers/Analytics/evvWorkbookController.js` (new), `routes/Analytics/systemAdminRoutes.js`: `GET /api/system-admin/evv-workbook` (any system admin, no DB).

---

# BB-165 — Patient Hours Excel: shifts per patient

**What:** The "By patient" sheet lists each patient's shift templates with their time, duration and hours.

**Changes:**
- `services/Reports/patientHoursReportService.js`: `blocks[].shiftRows` (every template, even with no hours: time, duration = end − start with overnight +24 h and no lunch, punches, billable, not billable yet), `detail[].shiftDuration`; shifts earliest first by time of day.
- `utils/generatePatientHoursXlsx.js`: Shifts table under each patient band (shifts total = patient total), note line, "Shift duration" on the Punches sheet.

---

# BB-166 — Biometric Data Policy page

**What:** Revised text for the web Legal → Biometric Data Policy page: California (CCPA) wording (face photos may count as biometric information), phone unlock never reaches the server, a new section for patient signatures (image only, no signature dynamics), narrow sharing (Labor Code §1051), employer as the CCPA business. No server change. `docs/client-update-BB-166.md`, for legal review before it goes live.

---

# Other changes in this push
- `docs/BB-114-endpoint-plan.md`: Period 1 result and Phase 0 (diag SQL stays out of git).
- `scripts/check-bnc-punch-detail.js` (new, read-only): one B&C employee's punch on one day, traced end to end.
- `docs/CLAUDE.md`: routes for BB-159, BB-161, BB-163, BB-164. `CLAUDE.md`: "Current state" trimmed to the next push and open items.
