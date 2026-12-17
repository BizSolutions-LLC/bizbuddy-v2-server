# BizBuddy v2 Server — Project Reference

## Overview

Node.js/Express REST API serving both the **BizBuddy web app** and **mobile apps (iOS & Android)**. Multi-tenant HR/payroll SaaS platform primarily targeting Philippine businesses with full PH statutory compliance (SSS, PhilHealth, Pag-IBIG, withholding tax).

**Current version:** v2.4.0
**Runtime:** Node.js (CommonJS)
**Database:** PostgreSQL via Prisma v6
**Default port:** `5000` (dev: `5001`)

---

## Stack

| Layer | Technology |
|---|---|
| Framework | Express 4 |
| ORM | Prisma v6 + `pg` driver |
| Auth | JWT Bearer + `bcryptjs`; separate system-admin cookie JWT |
| Real-time | Socket.io 4 |
| Push notifications | Firebase Admin SDK (FCM) |
| Email | Nodemailer + Handlebars templates |
| Billing | Stripe |
| PDF generation | PDFKit (payslips, checks) |
| Scheduler | `node-cron` + custom workers |
| Logging | Winston + Morgan → `RequestLog` DB table |
| Path aliases | `module-alias` |
| Date/time | `moment-timezone`, `dayjs`, `date-fns` |

---

## Entry Points

### `app.js`
Configures Express: CORS origins, `cookie-parser`, Morgan, request logger middleware, and a raw-body bypass for the Stripe webhook route (`/api/payments/stripe-webhook`).

### `server.js`
The real boot sequence:
1. Register `module-alias`
2. Load `.env`
3. Mount `/api` router + error middlewares
4. Create HTTP server
5. Init Socket.io → Firebase → Workers/Cron jobs
6. Connect to DB → `server.listen(PORT)`

---

## Module Aliases (`package.json → _moduleAliases`)

| Alias | Path |
|---|---|
| `@root` | `.` |
| `@config` | `./src/config` |
| `@controllers` | `./src/controllers` |
| `@middlewares` | `./src/middlewares` |
| `@routes` | `./src/routes` |
| `@utils` | `./src/utils` |
| `@constants` | `./src/constants` |
| `@services` | `./src/services` |
| `@workers` | `./src/workers` |
| `@jobs` | `./src/jobs` |
| `@emails` | `./src/emails` |

---

## Folder Structure

```
bizbuddy-v2-server/
├── app.js                          # Express app setup
├── server.js                       # Entry point & boot sequence
├── package.json
├── baseline_migration.sql          # Raw SQL baseline snapshot
├── prisma/
│   └── migrations/000_init/        # Single baseline migration
├── docs/
├── logs/
└── src/
    ├── config/
    │   ├── connection.js           # Singleton PrismaClient + connect()
    │   ├── env.js                  # Centralized env var exports
    │   ├── socket.js               # Socket.io init + JWT auth + room management
    │   ├── firebase.js             # Firebase Admin SDK init
    │   └── logger.js               # Winston logger instance
    ├── controllers/
    │   ├── Account/                # Signup, signin, logout, company, payments, subscriptions
    │   ├── Analytics/              # Analytics + system-admin auth
    │   ├── Company/                # Notification settings
    │   ├── Features/               # Core HR features (see Routes section)
    │   ├── PayrollSystem/          # Payroll runs, employee payroll details, company info
    │   └── notificationController.js
    ├── routes/
    │   ├── index.js                # Central router — mounts all route groups under /api
    │   ├── Account/
    │   ├── Analytics/
    │   ├── Cutoff/
    │   ├── Features/
    │   ├── PayrollSystem/
    │   ├── Superadmin/
    │   ├── notificationRoutes.js
    │   └── testRoutes.js
    ├── middlewares/
    │   ├── authMiddleware.js       # JWT Bearer validation + tokenVersion check
    │   ├── roleMiddleware.js       # authorizeRoles(...roles) factory
    │   ├── systemAdminAuth.js      # Separate cookie-based JWT for system-admin tier
    │   ├── requestLogger.js        # Async HTTP audit log to DB + errorLogger
    │   ├── morganMiddleware.js     # Morgan → Winston transport
    │   └── errorHandler.js        # Global error handler
    ├── services/
    │   ├── notificationService.js  # Persist NotificationLog + emit via Socket.io
    │   ├── emailService.js         # Nodemailer email sending
    │   ├── socketService.js        # Socket.io helper wrappers
    │   ├── shiftNotificationService.js
    │   └── Analytics/
    │       └── analyticsService.js
    ├── workers/
    │   ├── leaveCreditWorker.js    # Hourly leave credit grants/expiration/reminders (BB-098)
    │   ├── clockInReminderWorker.js  # Proactive reminder 30 min before shift
    │   ├── clockOutReminderWorker.js # Proactive reminder 30 min before shift end
    │   └── breakHelpers.js
    ├── jobs/
    │   ├── checkMissedClockIns.js    # Every 5 min: alert on missed clock-in
    │   ├── checkMissedClockOuts.js   # Every 5 min: alert on missed clock-out
    │   ├── autoClockOutSafeguard.js  # Every 10 min: force clock-out after 20h
    │   ├── sendMorningReport.js      # Daily 10:00 AM attendance digest
    │   ├── sendEveningReport.js      # Daily 6:00 PM attendance digest
    │   ├── generateUpcomingUserShifts.js
    │   └── cleanupExpiredOtps.js
    ├── utils/
    │   ├── cronScheduler.js        # Registers all node-cron jobs
    │   ├── generatePayslipPDF.js   # PDFKit payslip generation
    │   ├── generateCheckPDF.js     # PDFKit check generation
    │   ├── leaveUtils.js           # Leave business logic helpers
    │   ├── calculateYTD.js         # Year-to-date calculation
    │   ├── notificationFunction.js # Firebase FCM push dispatch
    │   └── mailer.js               # Nodemailer transport config
    ├── prisma/
    │   ├── schema.prisma           # Prisma schema (source of truth)
    │   └── seed.js                 # DB seed script
    ├── emails/
    │   ├── renderEmail.js          # BB-144: renderEmail(key, data) → subject/html/text, links, logo URL
    │   ├── emailFormat.js          # BB-144: company-zone times, hours, correction deadline
    │   ├── welcomeEmail.js         # BB-144: welcome email for all four senders
    │   └── templates/              # BB-144: 12 email-safe HTML templates + templates.json (subject, preview)
```

---

## API Routes (all under `/api`)

| Prefix | Route File | Domain |
|---|---|---|
| `/account` | `Account/accountRoutes.js` | Signup, signin, logout, OTP, password reset |
| `/company` | `Superadmin/companyRoutes.js` | Company CRUD (system-admin) |
| `/departments` | `Account/departmentRoutes.js` | Department management |
| `/payments` | `Account/paymentRoutes.js` | Stripe billing + webhook |
| `/subscription-plans` | `Superadmin/subscriptionPlanRoutes.js` | Plan management |
| `/subscriptions` | `Superadmin/subscriptionRoutes.js` | Subscription management |
| `/employee` | `Features/employeeRoutes.js` | Employee CRUD |
| `/timelogs` | `Features/timeLogRoutes.js` | Clock-in/out, time log approvals |
| `/presence` | `Features/userPresenceRoutes.js` | Real-time user presence |
| `/leaves` | `Features/leaveRoutes.js` | Leave requests and approvals |
| `/location` | `Features/locationRoutes.js` | Work location management |
| `/payroll` | `Features/payrollRoutes.js` | Payroll runs and entries |
| `/shifts` | `Features/shiftRoutes.js` | Shift management |
| `/shift-assignments` | `Features/shiftAssignmentRoutes.js` | Shift assignment |
| `/shiftschedules` | `Features/shiftScheduleRoutes.js` | Recurring shift schedules (rrule) |
| `/usershifts` | `Features/userShiftRoutes.js` | User shift records |
| `/employee-location-restriction` | `Features/employeeLocationRestrictionRoutes.js` | Geo-fencing per employee |
| `/analytics` | `Features/analyticsRoutes.js` | Attendance/payroll dashboards |
| `/leave-policies` | `Features/leavePolicyRoutes.js` | Leave policy configuration |
| `/leave-balances` | `Features/leaveBalanceRoutes.js` | Leave balance tracking |
| `/overtime` | `Features/overtimeRoutes.js` | OT requests and approvals |
| `/company-settings` | `Account/companySettingsRoutes.js` | Company config (grace periods, OT threshold). BB-151: `GET /history` (admin/superadmin): every settings save that changed something is logged in `CompanySettingsEvent` (area, field old → new, actor, B. Buddy agentId) by `services/Company/companySettingsEventService.recordDiff` from each settings writer; settings writers here and in `/company-information` are admin/superadmin only |
| `/employment-details` | `Features/employmentDetailRoutes.js` | Job title, type, supervisor |
| `/account-deletion` | `Features/accountDeletionRoutes.js` | Account deletion requests |
| `/conflicts` | `Features/conflictRoutes.js` | Attendance conflict resolution |
| `/contest-policy` | `Features/contestPolicyRoutes.js` | Policy dispute flows |
| `/request-punch-log` | `Features/requestPunchLogRoutes.js` | Manual punch log requests |
| `/payroll-system` | `PayrollSystem/payrollSystemRoutes.js` | Full payroll system |
| `/company-information` | `PayrollSystem/companyInformationRoutes.js` | Payroll company info |
| `/employee-payroll-details` | `PayrollSystem/employeePayrollDetailsRoutes.js` | Per-employee payroll config |
| `/cutoff-periods` | `Features/cutoffPeriodRoutes.js` | Pay period cutoff records |
| `/notifications` | `notificationRoutes.js` | In-app notification inbox |
| `/cutoff` | `Cutoff/cutoffRoutes.js` | Consolidated cutoff management |
| `/system-admin` | `Analytics/systemAdminRoutes.js` | System-admin dashboard |
| `/system-admin/bbuddy` | `Analytics/bbuddyMonitorRoutes.js` | B. Buddy activity monitor + support staff (BB-110) |
| `/system-admin/database` | `Analytics/databaseOverviewRoutes.js` | Read-only DB overview: storage, business numbers, growth, cleanup candidates (BB-110) |
| `/system-admin/activity/*`, `/system-admin/security/signals` | `Analytics/systemAdminRoutes.js` → `insightsController` | User Activity Analytics + Security Monitor, read-only (BB-112) |
| `/system-admin/server/logs`, `/system-admin/server/health` | `Analytics/systemAdminRoutes.js` → `insightsController` | Live Server: in-memory redacted log tail + health snapshot, watch-only (BB-112, `utils/serverMonitor.js`) |
| `/system-admin/capacity`, `/system-admin/capacity/history`, `/system-admin/performance` | `Analytics/systemAdminRoutes.js` → `insightsController` / `analyticsController` | Capacity gauges (server / database / API hotspots, verdicts ok/watch/upgrade) from `ServerMetricSample` (5-min samples, kept 35 days; page window max 30) + RequestLog; read-only. Per-metric bands (`THRESHOLDS`), Upgrade names the next Render plan from `config/renderPlans.js` (`RENDER_WEB_PLAN` / `RENDER_DB_PLAN`), provisional until 14 days of samples (BB-112, `services/Analytics/capacityService.js`) |
| `/system-admin/capacity/reports` (+ `/baseline`, `/current`, `/periods/:number`, `/:number/pdf`) | `Analytics/systemAdminRoutes.js` → `insightsController` | Performance reports: a Baseline (30 days before the Internal-URL switch) then consecutive 30-day periods, each frozen in `CapacityReport` (job saves finished periods + manual), PDF via `utils/generateCapacityReportPDF.js` on the shared report layout `utils/pdf/reportLayout.js` (BB-119: US Letter, Client/Internal tag, logo `src/assets/bizbuddy-logo-report.png`; this is the only Internal report) (BB-113, `services/Analytics/capacityReportService.js`) |
| `/system-admin/subscription-plans/overview`, `/system-admin/subscription-plans/:id[?includeRetired=true]` | `Analytics/systemAdminRoutes.js` → `subscriptionPlanOverviewController` | BB-132 Subscription Plans showcase, read-only: every plan (price as number, raw `features`, `featureKeys` union) with active/retired company counts and active human employees; totals incl. companies without a plan + estimated monthly. One active subscription per company (latest `startDate`). `/subscription-plans` (Add-company dropdown) unchanged (`services/Analytics/subscriptionPlanOverviewService.js`) |
| `/face-photos/cutoff/:cutoffPeriodId[?employeeId=]`, `/face-photos/:id/url` | `Features/punchFacePhotoRoutes.js` → `punchFacePhotoController` | BB-141 face capture (proof of the punch): admins/supervisors/superadmin of the company, for cutoff approvals only. Photos are taken by the mobile app on `POST /api/timelogs/time-in` / `time-out` (multipart `facePhoto`) when `Company.taskReportEnabled` + `taskReportMode = "forms"` + `taskReportFaceCapture` (clock-in also needs `taskReportFaceCaptureClockIn`); while that applies, browser punches are refused (`WEB_PUNCH_DISABLED`, user-agent check from `utils/punchDeviceProof.punchSource`). Resized with `sharp` (≤ 480 px JPEG), stored privately in S3 (`utils/s3.js`, env `AWS_REGION` / `AWS_S3_BUCKET` / keys; key `face-photos/<companyId>/<yyyy-mm>/<id>-<in|out>.jpg`), one `PunchFacePhoto` row per photo written with the punch (nested create). Hidden once every `TimeLogApproval` of the punch is approved (computed live, so a reset shows it again); 5-minute signed links; S3 lifecycle deletes files after 90 days (`services/Features/punchFacePhotoService.js`) |
| `/system-admin/emails[?from&to&companyId&type&status&isTest&q&page&pageSize]`, `/system-admin/emails/:id`, `/system-admin/emails/templates`, `POST /system-admin/emails/test` | `Analytics/systemAdminRoutes.js` → `emailLogController` | BB-140 every outgoing email, any system admin. All mail goes through `utils/mailer.sendMail` (password reset + deletion code moved onto it), which logs each send via `services/Analytics/emailLogService.recordEmail` (never blocks the email): one `EmailNotificationLog` row (type, test flag, company/recipient, from, redacted subject, SMTP message id / accepted / rejected / reply, triggeredBy, size, redactedCount; kept 1 year by `jobs/emailLogRetentionJob.js` 03:55) + a redacted JSON copy (subject/html/text) in S3 `AWS_S3_EMAIL_BUCKET` key `yyyy/mm/<id>.json` (bucket lifecycle 90 days). Senders pass `log: { type, companyId, userId, triggeredBy, redact: [password/code/token] }`; `utils/emailRedact` also masks secret-looking URL params. Detail loads the copy and checks each image URL (public http(s) only). Test sends: `services/Analytics/emailTemplateCatalog.js` (12 templates, sample data, real senders) run inside `utils/emailContext.withEmailContext({ isTest })` → "[TEST]" subject + `isTest` row; 30 per admin per hour |
| `/employee-logins[?from&to&userId&departmentId&platform&event&outcome&flag&q&page&pageSize]`, `/employee-logins/shared-devices`, `/employee-logins/employees/:userId` | `Security/employeeLoginRoutes.js` → `Security/employeeLoginController` | BB-137 Employee Logins, **confidential**: admins/superadmin only (B. Buddy included); everyone else gets a plain 404 so employees can't tell it exists. `LoginEvent` rows are written by `services/Security/loginEventService` from `res.on("finish")` in sign-in / sign-out (never changes or delays a sign-in): outcome, platform (deviceId = mobile, web `browserId` from the client, else user agent), IP, UA, and flags from prior history (platformSwitch, newDevice, sharedDevice + sharedWith, failedBurst ≥3 failures / 15 min). Views in `services/Security/employeeLoginService.js`: list + summary, per-employee devices/timeline + punches from another device (BB-134 proof), shared devices; other companies' people are only counted, never named; B. Buddy sign-ins not listed. Kept 1 year (`jobs/loginEventRetentionJob.js` 04:05). Past history: `scripts/backfill-bb137-login-events.js` (from RequestLog, before the first live row, dry run by default) |
| `/timelogs` (company list) `[&cutoffPeriodIds&employeeIds&q]` → `row.display` + `meta` | `Features/timeLogRoutes.js` → `timeLogController.getCompanyTimeLogs` | BB-126: every value the Employees Punch Logs table shows is computed on the server by `services/TimeLogs/punchDisplay.js`, the SAME module the punch-log report's live rows use (`punchLogReportService.loadLive`). Basis per punch: `live`, `decided` (no approval pending any more, cutoff open: approved/resolved payable hours, excluded/rejected 0; a reset goes back to live), `reviewed` (its selected cutoff is locked/processed; per period, like the report). `meta.summary` totals the whole filtered set (≤ 10,000 punches). DayCare shifts are now loaded by the punch's date (was today's). Raw fields and the legacy `summary` unchanged |
| `/system-admin/feedback[?from&to&companyId&category&status&q&page&pageSize]`, `/system-admin/feedback/:id` (GET, PATCH `{ status }`) | `Analytics/systemAdminRoutes.js` → `feedbackAdminController` | BB-112 in-app Send Feedback reports (`Feedback` table): list + summary, complete detail (submitter read from the DB, never the body's `submittedBy`; B. Buddy staff member + IP from the matching `POST /api/feedback` RequestLog row; received vs device time; email status), status open/in_progress/resolved. Optional opt-in screenshot (`screenshot` data URL ≤ 3 MB, body limit 5 MB): sharp → JPEG ≤ 1600 px, no metadata, S3 email-archive bucket `feedback-screenshots/<companyId>/<yyyy-mm>/<id>.jpg` (90-day bucket lifecycle), `Feedback.screenshotKey` + `screenshotMeta`, 5-minute signed link in the detail; a failed upload never loses the report (`services/Features/feedbackScreenshotService.js`). `POST /api/feedback` also emails the team, one email per address (recipients: the Feedback page's email field, `GET`/`PUT /system-admin/feedback/recipients` `{ emails: [] }` (replaces the list), any system admin; table `SystemNotificationRecipient`, `services/Analytics/notificationRecipientService.recipientsFor(event)`; empty list → `FEEDBACK_EMAIL_TO`, else `CONTACT_FORM_TO`; template `feedback-received`, type `FEEDBACK_RECEIVED`, no description, 10/user/hour, never blocks) (`services/Analytics/feedbackAdminService.js`). Client: `docs/client-update-BB-112-feedback.md` |
| `/system-admin/onboarding-workbook` | `Analytics/systemAdminRoutes.js` → `onboardingWorkbookController` | BB-139 blank "New Business Requirement Details" workbook (.xlsx) sent to a new business before provisioning: required Company / Admin Account / Supervisors / Employees sheets, optional Departments / Shifts / Payroll & Cutoff / Leave-Holidays-Locations (B. Buddy can do these later). Static template, no DB reads, dropdowns from a hidden Lists sheet (`utils/generateNewBusinessWorkbook.js`) |
| `/system-admin/evv-workbook` | `Analytics/systemAdminRoutes.js` → `evvWorkbookController` | BB-164 blank "Sandata EVV Integration Questionnaire" workbook (.xlsx) for EVV prospects: Organization, Programs & Services (service code table), Current EVV Setup, Patients & Caregivers, Visits & Corrections (reasons table), Payroll/Billing/Privacy, Branches & Contacts. No PHI collected. Static, no DB reads (`utils/generateEvvQuestionnaireWorkbook.js`) |
| `/reports/employees?format=pdf\|xlsx\|csv` | `Reports/employeeReportRoutes.js` → `employeeReportController` | BB-119 Employees report built on the server: PDF (Letter landscape, shared layout, Client report), Excel (`utils/generateEmployeesReportXlsx.js` on the shared Excel template `utils/xlsx/reportWorkbook.js`: title block, watermark `src/assets/report-watermark.png`, real dates, print header/footer) or clean CSV (`utils/csv.js`, formula-injection guarded). Admin/superadmin whole company, supervisor own department + direct reports. Company time zone for timestamps; hire/probation dates read as calendar dates (`services/Reports/employeeReportService.js`, `utils/generateEmployeesReportPDF.js`) |
| `/reports/departments?format=pdf\|xlsx\|csv` | `Reports/departmentReportRoutes.js` → `departmentReportController` | BB-119 Departments report (Excel: `utils/generateDepartmentsReportXlsx.js` on the shared Excel template): headcounts (real people only) plus each department's time & pay settings (lunch paid, coffee breaks, auto lunch/coffee — marked "not used" unless the company's autoBreakBasis is `department` and its switch is on — fixed hours, own cutoff schedule). Admin/superadmin every department, supervisor own department (`services/Reports/departmentReportService.js`, `utils/generateDepartmentsReportPDF.js`) |
| `/reports/leave/requests?format=pdf\|xlsx\|csv&from=&to=&status=` | `Reports/leaveReportRoutes.js` → `leaveRequestsReportController` | BB-119 Leave Requests report (Excel: `utils/generateLeaveRequestsReportXlsx.js` on the shared Excel template), reusing the BB-098 `requestsReport` query (real days/hours, paid/unpaid, approvers, decided date, credits by FY) plus "Balance now". from/to optional (all dates), status default all, inactive employees included. Supervisor = department + direct reports via `resolveScope(..., { team: true })` (BB-098/BB-106 reports keep department-only) (`services/Reports/leaveRequestsReportService.js`, `utils/generateLeaveRequestsReportPDF.js`) |
| `/reports/leave/calendar?month=YYYY-MM&status=` | `Reports/leaveReportRoutes.js` → `leaveCalendarReportController` | BB-119 Leave Calendar PDF: month grid + "Leave in {Month}" list. Decided leaves mark only their LeaveDay dates; others mark the requested span, skipping Sat/Sun when `includeWeekends` is false. "pending" includes pending_secondary. Same scope as Leave Requests (`services/Reports/leaveCalendarReportService.js`, `utils/generateLeaveCalendarReportPDF.js`) |
| `/reports/contests?format=pdf\|xlsx\|csv&scope=mine\|team&from=&to=&status=` | `Reports/contestReportRoutes.js` → `contestReportController` | BB-119 Contest Time Logs (punch corrections; Excel: `utils/generateContestReportXlsx.js` on the shared Excel template). scope=mine (default) own contests for any role; scope=team admin/superadmin whole company, supervisor department + direct reports. from/to filter the PUNCH date (company tz); 12-hour times in company tz; no 50-row cap (`services/Reports/contestReportService.js`, `utils/generateContestReportPDF.js`) |
| `/reports/punch-logs?format=pdf\|xlsx\|csv\|payroll\|payroll-csv&scope=mine\|team&from=&to=\|cutoffPeriodIds=&departmentId=&employeeIds=&punchType=&status=` | `Reports/punchLogReportRoutes.js` → `punchLogReportController` | BB-119 Punch Logs report, one READ-ONLY builder for the employee and company pages (`services/Reports/punchLogReportService.js`; never calls `getCutoffApprovals`, which writes). Locked/processed cutoffs use reviewed payable hours (one row per employee per day), open cutoffs and date ranges use live punches; badge Final / Preliminary / Partly final. PDF Letter landscape Client report (`utils/generatePunchLogsReportPDF.js`); Excel (`utils/generatePunchLogsReportXlsx.js`, replaces the company page's browser CSV Detail: Punches + Summary sheets); Details CSV. `format=payroll` = the Payroll Grid as Excel (`services/Reports/punchLogPayrollGrid.js` + `utils/generatePayrollGridXlsx.js`: date groups of AM / Regular / PM, then totals; port of the client's `exportEmployeePunchLogsCSV_v2`; team scope only); `format=payroll-csv` = the same grid in the original CSV layout. BB-174: `columns=key,key` picks the Punches-table columns of pdf / xlsx / csv (omit = all; locked name + Date always), catalog at `GET /reports/punch-logs/columns?format&scope` (`services/Reports/punchLogColumns.js`); D/A columns follow `Company.driverAideEnabled`, Punch type only when Driver/Aide is on or the report has Training. BB-150: the Excel grid labels an employee's days without hours (same punched-date columns) (leave code e.g. SL/VL, grey = unpaid; HOL; Absent; OFF), `buildDayLabels`; the CSV is unchanged. Both pages' PDF use it (hand-off items 7–8) |
| `/reports/mileage?from&to&departmentId&employeeIds` | `Reports/mileageReportRoutes.js` → `mileageReportController` | BB-163 Mileage / Movement Excel from GPS breadcrumbs: Summary (per employee) + Daily (per employee per day: miles, km, points, coverage, hours without updates, longest gap, hours in one place, flags; "No GPS data" when punched without points). Same maths as the Routes map (`buildBreadcrumbLayer`, one day at a time). ≤ 31 days, default last 7; raw points kept 90 days. Admin/superadmin company, supervisor team (`teamUserWhere`). Miles only, no rate (`services/Reports/mileageReportService.js`, `utils/generateMileageReportXlsx.js`) |
| `/overtime/requests` (POST, `/my`, `/:id/cancel`, approver list, `/:id/approve`, `/:id/reject`) | `Features/overtimeRoutes.js` → `overtimeRequestController` | BB-161 OT pre-approval rule (`Company.otPreApprovalEnabled` + `otPreApprovalLeadDays`): OT requested ahead of the day (`OvertimeRequest`, raw-SQL table, no FKs). While on: `/overtime/submit` refused, DayCare REGULAR approvals capped to shift start → end + the day's APPROVED OT (`capToPreApproval`; pending request → 409 `OT_REQUEST_PENDING`), OT blocks capped at approved hours (`cutoffOtService.preApprovalCap`), `/approvals` adds `otPreApproval` + `otRequests` (`services/Features/overtimeRequestService.js`) |
| `/usershifts/patient-roster?from&to&departmentId&patientIds` (+ `/export` .xlsx) | `Features/userShiftRoutes.js` → `patientRosterController` | BB-159 Roster seen from the patient (Patient billing on only, 403 `PATIENT_BILLING_OFF`): patient → slot (shift template times, or custom times) → day → scheduled employees (UserShift, not cancelled) with approved + pending leave (code SL/VL… as the Payroll Grid, respects `excludedShiftIds`, BB-125 reverted days skipped), scheduled / covered / on-leave hours from shift times (no lunch), "needs cover" when everyone on a slot is on leave. ≤ 62 days; admin/supervisor/superadmin whole company like `/range`. Excel: Summary + grid + Assignments (`services/Schedules/patientRosterService.js`, `utils/generatePatientRosterXlsx.js`) |
| `/usershifts/patient-roster/available?shiftId&date[&startTime&endTime]`, `/usershifts/patient-roster/changes` (POST) | `Features/userShiftRoutes.js` → `patientRosterController` | BB-173 edit the Patient Roster: who can take a slot (free / check over 40h / unavailable: leave, overlap), and add / move / remove in one transaction (409 `ROSTER_CHANGES_REFUSED` + `errors[]`). Past, ended, punched and on-leave assignments are locked (`services/Schedules/patientRosterEditService.js`, `rosterRules.js`) |
| `/reports/yearly-total-hours/:companyId?year=&groupBy=&periods=&columns=` | `Reports/yearlyTotalHoursReportRoutes.js` → `yearlyTotalHoursReportController` | BB-087 yearly hours from `PayrollExport` (cutoff bucketed by periodEnd month); Excel on the shared template since BB-119 (`utils/generateYearlyTotalHoursReportXlsx.js`) |
| `/reports/leave/template?year=&quarters=\|months=&policyIds=&departmentId=&userIds=&includeInactive=` | `Reports/leaveReportRoutes.js` → `leaveReportController` | BB-106 Leave Report, one sheet per leave type, columns = cutoff pay dates; Excel on the shared template since BB-119 (`services/Reports/leaveTemplateReportService.js`, `utils/generateLeaveReportXlsx.js`) |
| `/cutoff-periods/:id/reopen` (POST) | `Features/cutoffPeriodRoutes.js` → `cutoffPeriodController.reopenCutoffPeriod` | BB-149 follow-up: reopen a processed cutoff (processed → open), admin/superadmin incl. B. Buddy, reason required, 409 `REOPEN_CONFIRM_PAID` once the payment date is reached until `confirmPaid`. Every status change is logged in `CutoffStatusEvent` (raw SQL, `services/Cutoff/cutoffStatusEventService.js`); list/detail return `reopenCount`/`lastReopen`/`statusHistory`; payroll export `outdated` while a reopened department isn't processed again; re-processing notifies "Payroll Updated" |
| `/employee-map/punches`, `/employee-map/routes`, `/employee-map/live` (+ legacy combined `/employee-map`) | `Features/employeeMapRoutes.js` → `employeeMapController` | BB-128 Employee Map, one endpoint per tab (loaded separately). Punches = clock-in/out pins from `TimeLog.location` + work sites + heat; Routes = GPS breadcrumb tracks (`LocationBreadcrumb`, uploaded by the app to `POST /api/timelogs/location-breadcrumbs`; one day or one employee; low-accuracy > 100 m points not counted in distance; impossible-travel flags). Scope: admin company, supervisor department + direct reports, employee self. Live = admins/superadmin only (B. Buddy included, 404 otherwise): employees with an open punch (≤ 24h) and their latest breadcrumb or clock-in pin, stale after 3× the interval, poll 60 s (`services/Locations/liveMapService.js`). Every person/pin has `initials` + `color` (`services/Locations/mapPeople.js`). Breadcrumbs deleted after 90 days (`jobs/breadcrumbRetentionJob.js`). Live adds `position.hereSince` (arrived at this spot, 100 m) and `position.site` (inside site / nearest edge + since; same `siteState` rule as `/punches`). Locate now (phase 3b): `POST /employee-map/live/:employeeId/locate` and `/live/locate` (Refresh, cap 50) send a silent `LOCATE_REQUEST` push; the app answers with a `source: "locate"` breadcrumb; `employees[].locate` status, requests in memory 10 min (`services/Locations/locateRequestService.js`) |
| `/holidays` (GET list `?year`/`?from&to`, GET/POST/PATCH/DELETE, POST `/:id/compute`, `/:id/apply`) | `Features/holidayRoutes.js` → `holidayController` | BB-169 company holidays + Identified Holiday Leave: a holiday is an ordinary day unless `isHolidayLeave` with targets (`HolidayLeaveTarget`, department or employee). Compute previews recipients (rostered UserShift hours that day, worked, leave flagged, processed cutoffs); Apply saves `HolidayLeaveGrant` rows (replaces). Changing date/switch/recipients clears grants. Read by `grantsFor`: BB-170 absences, Payroll Grid HL column/label, payroll export `HLHours`, attendance absence, `/approvals` `holidayLeave` (`services/Features/holidayService.js`) |
| `/test` | `testRoutes.js` | Dev/test endpoints |

**System-admin caching (BB-114):** the heavy read-only system-admin aggregates (`activity/*` 15 min, `security/signals` 2 min, `overview` / `performance` / `errors` / `users` / `companies` / `trends` / `security` / `capacity` / `capacity/history` 1 min) are served through `utils/ttlCache.js` — in-memory, shared by all system admins, concurrent identical requests share one query, errors never cached. Responses add `cache: { hit, cachedAt, expiresAt }` + `X-Cache`; `?refresh=1` reloads (ignored if the copy is < 30 s old). Live views (`server/*`, `requests`, `logger-health`, `capacity/reports`, B. Buddy) are not cached. Client contract: `docs/client-update-BB-114.md`.

---

## Authentication

Three-tier auth system:

1. **Regular users** (`authMiddleware.js`) — JWT Bearer in `Authorization` header. Validates `tokenVersion` on `User` model against DB on every request (enables "logout all devices" by incrementing the field). Attaches `{ id, email, role, companyId }` to `req.user`.

2. **Role-based access** (`roleMiddleware.js`) — `authorizeRoles('admin', 'supervisor', ...)` middleware factory. Re-fetches user from DB to confirm current role.

3. **System admin** (`systemAdminAuth.js`) — Individual accounts in the `SystemAdmin` table (BB-110), each with mandatory authenticator-app 2FA (TOTP, `src/utils/totp.js`). Two-step sign-in: `POST /api/system-admin/auth/login` (password) → `/auth/2fa/setup` (first time) or `/auth/2fa/verify`. Separate JWT (`SYSTEM_ADMIN_JWT_SECRET`, no fallback) in a `system-admin-token` cookie; `tokenVersion` revokes sessions. Owners manage admins at `/api/system-admin/admins`. Every system-admin request is logged with `RequestLog.systemAdminId`. First owner: `scripts/bb110-create-system-admin.js --owner`.

---

## B. Buddy system agent (BB-110)

Every company has one hidden admin, **B. Buddy** (`User.isSystemAgent = true`, `role = admin`), used by BizBuddy support staff. All companies share one email (`BBUDDY_EMAIL` / `BBUDDY_PASSWORD_HASH`); each staff member also signs in with their own `SupportAgent` code + PIN, which goes into the JWT as `agentId`.

- **Hidden:** any `prisma.user` query that lists, counts or iterates people (employee lists, headcounts, reports, payroll, cutoffs, shift generation, leave grants, notification recipients) must spread `HUMAN_ONLY` from `@utils/systemAgent`.
- **Company panel only:** self-service routes use `blockSystemAgent`. Admin writes that target another user use `protectSystemAgentTarget()`.
- **Audited:** `requestLogger` tags every B. Buddy request with `RequestLog.isSystemAgent` + `agentId`. View it at `/api/system-admin/bbuddy/*`.
- **Created** automatically on self-signup (`services/systemAgentService.js`; skipped with a `[BB-110]` warning if `BBUDDY_EMAIL` / `BBUDDY_PASSWORD_HASH` are missing). From the system-admin dashboard it's a deliberate choice: "Add company" (`setupBBuddy`, default on; refuses if the env is missing) or "Set up B. Buddy" on an existing company (`POST /api/system-admin/bbuddy/accounts/:companyId`). `scripts/bb110-create-bbuddy-accounts.js` still works for bulk runs. Never delete a B. Buddy — records it approved point to it; deactivate instead.
- **Company setup split (BB-107):** the dashboard creates only the shell (company + owner, optional B. Buddy and staff assignment — `services/Analytics/companyProvisionService.js`). Everything inside the company is done through B. Buddy in the Company panel, so it's audited.
- **Access model — companies don't trigger it.** B. Buddy always exists but sits idle; there is no company-side switch, request or consent. A staff member can sign in to a company only if a system admin has assigned them to it (`SupportAgent.companyId`, one company per staff). `checkAgentAccess` enforces this at sign-in and on every request, so un-assigning or archiving takes effect immediately. Companies ask for help through normal support channels; their only visible trace is "by B. Buddy" on records. Covered by the terms of service (support may access accounts to help).
- **Possible follow-ups (not built):** a company setting "Allow BizBuddy Support access" (column + check in `checkAgentAccess`), or time-limited access grants issued by the company admin. Add only if customers ask for control.

---

## Database

- **ORM:** Prisma v6
- **Schema:** `src/prisma/schema.prisma`
- **Deployment:** `prisma db push` (schema-push model, not migration-based)
- **Sync script:** `npm run prisma:sync` → `prisma db push --accept-data-loss && prisma generate`
- **Seed:** `node src/prisma/seed.js`

### Key Prisma Models

| Model | Purpose |
|---|---|
| `User` | Core user entity with `tokenVersion` for session invalidation |
| `UserProfile` | Extended personal info |
| `Company` | Multi-tenant root — all data is scoped by `companyId` |
| `Department` | Org units with break configuration |
| `EmploymentDetail` | Job title, type, supervisor, work location |
| `TimeLog` | Clock-in/clock-out records |
| `Shift` / `ShiftSchedule` / `UserShift` | Shift scheduling (rrule for recurrence) |
| `Leave` / `LeavePolicy` / `LeaveBalance` | Leave management and accrual |
| `Overtime` | OT requests and approvals |
| `PaySchedule` / `PayrollRun` / `PayrollEntry` / `PayrollLine` | Full payroll run system |
| `EmployeePayrollDetails` / `EarningType` / `DeductionType` | Per-employee payroll config |
| `AttendanceSummary` | Legacy — no code reads or writes it (see BB-110 database overview) |
| `CutoffPeriod` | Pay period cutoff management |
| `WithholdingTaxBracket` / `ContributionBracket` | PH statutory tables (multi-country enum) |
| `NotificationLog` | In-app notification inbox |
| `RequestLog` | HTTP request audit log (every request) |
| `Otp` / `PasswordResetToken` | OTP and password reset flows |
| `Subscription` | Stripe subscription tracking |

---

## Notification System

Three delivery channels, all triggered through `notificationService.js`:

1. **In-app** — Socket.io emit to `user:{id}` room, persisted to `NotificationLog`
2. **Email** — Nodemailer via SMTP. BB-144: every email uses one design, `src/emails/templates/*.html` (from the BizBuddy-email-templates ZIP, adapted) rendered by `@emails/renderEmail` (Handlebars, escaped; plain-text copy generated). `emailService.sendEmail({ templateKey, data })`; variables are snake_case as in `templates.json`. The logo is the web app's `https://mybizbuddy.co/logo.png` (client `public/logo.png`); optional env `EMAIL_LOGO_URL` overrides it. Button links: `renderEmail.links` (client routes listed in `docs/client-update-BB-144.md`)
3. **Mobile push** — Firebase FCM via `src/utils/notificationFunction.js`

Socket.io rooms: `user:{id}`, `company:{id}`, `company:{id}:management`

**BB-117 rules:** every notification goes through `notificationService.createNotification` (shift notifications and the clock-in reminder included). Pass a `dedupeKey` for anything a job may re-send (the database rejects a second copy, also after the user deleted the first, since deleting only sets `deletedAt`). Each row and push carries `targetRoute` from `services/notificationTargets.js` (the mobile app routes only on it). Push `data`: `notificationId, type, companyId, targetRoute, payload`; Android channel `default`. Nothing is sent to inactive accounts or companies (`Company.isActive`). "[Company]" prefix only for people with accounts in more than one company. Device tokens: one per account (mobile sign-in is single-device); a re-registered token is removed from other accounts; dead tokens are removed on FCM errors.

---

## Background Jobs & Workers

All initialized in `server.js` before `listen()`.

| Type | File | Schedule |
|---|---|---|
| Worker | `leaveCreditWorker.js` | Hourly: leave credit expiration, reminders, grants (BB-098) |
| Worker | `clockInReminderWorker.js` | 30 min before shift starts |
| Cron job | `checkMissedClockIns.js` | Every 5 min |
| Cron job | `checkMissedClockOuts.js` | Every 5 min |
| Cron job | `autoClockOutSafeguard.js` | Every 10 min (force clock-out after 20h) |
| Cron job | `sendMorningReport.js` | Every 5 min: each company at its own `morningReportTime`, company zone, once per day (BB-117) |
| Cron job | `sendEveningReport.js` | Every 5 min: each company at its own `eveningReportTime`, company zone, once per day (BB-117) |
| Cron job | `notificationRetentionJob.js` | Nightly 03:30: notification retention, report-only until `NOTIFICATION_RETENTION=on` (BB-117) |
| Cron job | `generateUpcomingUserShifts.js` | Scheduled |
| Cron job | `cleanupExpiredOtps.js` | Scheduled |

Cron jobs are pure functions registered via `src/utils/cronScheduler.js` using `node-cron`.

---

## NPM Scripts

| Script | Command |
|---|---|
| `npm run dev` | `PORT=5001 nodemon server.js` |
| `npm start` | `node server.js` (Render: schema sync moved to the Pre-Deploy Command `npx prisma db push`; `NODE_OPTIONS=--max-old-space-size=384`, 2026-11-16) |
| `npm run seed` | `node src/prisma/seed.js` |
| `npm run prisma:sync` | `prisma db push --accept-data-loss && prisma generate` |

---

## Multi-Tenancy

Every major model is scoped to `companyId`. Cascade deletes ensure tenant data isolation. When writing queries, always filter by `companyId` from `req.user.companyId`.

---

## Key Conventions

- Controllers handle request/response; business logic should live in services.
- Always use module aliases (`@controllers`, `@services`, etc.) — no relative path climbing.
- Notifications go through `notificationService.js` — do not call Socket.io or FCM directly from controllers.
- Cron job functions in `/src/jobs/` are pure functions; registration is in `cronScheduler.js`.
- The Stripe webhook route requires a raw body — the bypass in `app.js` must remain.
- `req.user` is populated by `authMiddleware.js` with `{ id, email, role, companyId }`.
- **Async route handlers don't need manual try/catch for unexpected errors** — `express-async-errors` (required at the top of `server.js`, before `app.js`/routes are loaded) auto-forwards any rejected promise from a route handler to `errorHandler.js`. Still use try/catch when you want a *specific* error (e.g. a Prisma error code like `P2003`) to produce a friendlier message/status than the generic 500 — see `deletePolicy` in `leavePolicyController.js` for the pattern. What you must never do is assume an unguarded async route is "probably fine" — before this was added, an unguarded route (`deletePolicy` hitting a foreign-key violation) crashed the entire process, not just that request, because Node terminates on unhandled promise rejections by default. `server.js` also registers `process.on('unhandledRejection'/'uncaughtException')` as a second layer for async code outside the request cycle (cron jobs, workers) — errors there get logged to `logs/error.log` instead of crashing the server.
