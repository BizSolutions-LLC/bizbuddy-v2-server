# Changelog — v2.11.28

**Branch:** `release/v2.11.28` (pushed 2026-11-30), from `origin/master` (after PR #143).

**Tickets:**
- BB-156 Questionnaire answers in one spreadsheet ("like Google Forms"). **Complete** (user: "done and complete").

**Not in this version:**
- BB-121 (cutoff page work) stays uncommitted while the user tests it.
- BB-154 (patient billing) is design only, recorded in `CLAUDE.md`. It will be built on top of BB-121.

**Schema change:** NO. **Env:** none. **Data scripts:** none.

**Client impact:** new download endpoint plus a "Download responses (Excel)" button on the Employee Report page. Hand-off `docs/client-update-BB-156.md` (not sent).

**Mobile impact:** none.

---

# BB-156 — Questionnaire answers in one spreadsheet

- **What:** every clock-out questionnaire answer in one Excel file, laid out like Google Forms' Responses and Summary tabs. It opens as-is in Google Sheets (upload, or File → Import).
  - The client asked about Google Docs/Sheets. The user chose Excel over a direct Google link, which would need a Google sign-in, Google app verification, and employee answers leaving BizBuddy.
- **Changes:**
  - `src/services/Features/taskReportFormExportService.js` (new): `buildResponsesExport`.
    - Same rows and scope as the Employee Report list: submitted + incomplete, never open drafts; admins see the company, supervisors their team.
    - One group per form. The question columns merge every edited version by question id, labelled from the newest version. Each answer is read with the response's own snapshot.
    - Summary: option counts and % for choice / dropdown / checkbox / yes-no; average, lowest and highest for number questions.
  - `src/utils/generateTaskReportResponsesXlsx.js` (new): Summary sheet + one sheet per form on the shared report template.
    - Fixed columns: date, employee, employee ID, department, shift, clock-in/out, status, submitted at, answered.
    - Then one column per question. Checkboxes are joined, yes/no reads Yes/No, numbers and dates are real values, times are 12-hour.
  - `src/controllers/Features/taskReportFormController.js`: `exportResponses`.
  - `src/routes/Features/taskReportFormRoutes.js`: `GET /responses/export` (above `/responses/:id`).
  - `src/services/Features/dailyTaskReportService.js`: exports `teamUserWhere` (shared scope).
  - `docs/client-update-BB-156.md` (new).
- **Endpoint:** `GET /api/task-report-forms/responses/export?from&to&formId&departmentId&userId&status=all|submitted|incomplete`
  - **Who:** admins and superadmins (B. Buddy included) get the company; supervisors get their team; employees get 403.
  - **Range:** at most 366 days; the default is the last 30. Errors are `{ message, code }`.
- **Order:** deploy, then the client adds the button.
- **Open questions:** none.
