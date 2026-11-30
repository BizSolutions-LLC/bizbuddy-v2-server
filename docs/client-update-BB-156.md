# Client update — BB-156: Questionnaire answers in one spreadsheet

**Server:** built 2026-11-30, uncommitted, for local testing. **Web only:** no mobile change. **Schema:** none.

## What it is
Like the **Responses** tab in Google Forms: every clock-out questionnaire answer in one Excel file.
- **Google Sheets:** the file opens as-is (upload it to Drive, or **File → Import** in Sheets). No Google account link is needed.
- **Built on the server**, like the other reports. The web only adds a button.

## Endpoint
```http
GET /api/task-report-forms/responses/export?from=2026-11-01&to=2026-11-30&formId=&departmentId=&userId=&status=all
→ 200  .xlsx  (Content-Disposition: attachment; filename="BizBuddy_Questionnaire_Responses_<Company>_<from>_to_<to>.xlsx")
```
| Param | Meaning |
|---|---|
| `from`, `to` | Punch dates (YYYY-MM-DD, company zone). Default: the last 30 days. Max 366 days. |
| `formId` | One questionnaire only. Leave it empty for all of them. |
| `departmentId`, `userId` | Same filters as the Employee Report list. |
| `status` | `all` (default) = submitted + incomplete; `submitted`; `incomplete`. Open drafts are never included. |

- **Who:** admins and superadmins (B. Buddy included) get the whole company. Supervisors get their department plus their direct reports, the same people as the Employee Report list.
- **Employees:** get 403.
- **Errors:** JSON `{ message, code }`. A 400 has code `INVALID_QUERY`.
- **Download:** fetch it as a blob, because the request needs the Bearer token. Use the file name from `Content-Disposition`.

## What's in the file
**Summary** (first sheet, like the Summary tab of Google Forms):
- Totals: responses, submitted, incomplete, employees and questionnaires.
- Per questionnaire:
  - choice, dropdown, checkbox and yes/no questions show the count and % for each option;
  - number questions show the average, lowest and highest answer.

**One sheet per questionnaire**, with one row per answered punch:
- **Fixed columns:** Punch date, Employee, Employee ID, Department, Shift, Clock-in, Clock-out, Status, Submitted at, Answered (e.g. "4 of 5").
- **Then one column per question:**
  - checkboxes are joined with commas;
  - yes/no shows as Yes / No;
  - numbers are real numbers, so they can be summed;
  - dates are real dates;
  - times show as 12-hour.
- **An edited questionnaire:** every question that was ever answered keeps its own column, so old answers are never lost. An empty cell means that version didn't ask the question, or it wasn't answered.
- **Times:** all in the company zone.

## Suggested UI
Add a **"Download responses (Excel)"** button on the Employee Report page, next to the questionnaire rows. It uses the page's current filters (date range, department, employee), plus an optional questionnaire picker and status picker.
