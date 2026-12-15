# Client update: BB-112 Feedback in System Admin

**What's new:** in-app **Send Feedback** reports were saved on the server, but nobody could see them. Now:
- system admins see every report in **System Admin → Feedback**;
- the team gets an **email** for each new report;
- the sender can **attach a screenshot**;
- system admins choose **who receives the emails** with an email field on the **Feedback page**.

**Available:** from the next server release. Web only. No mobile change.

---

## What to build (checklist)

| # | Where | What | Section |
|---|---|---|---|
| 1 | Send Feedback panel | Stop sending `submittedBy` (optional, it's ignored now) | 1 |
| 2 | Send Feedback panel | "Attach a screenshot" button with preview, Remove, upload / paste, and the privacy note | 2 |
| 3 | Cutoff page day panel | "Report a problem" link that opens Send Feedback pre-filled | 3 |
| 4 | System Admin → Feedback list | Screenshot icon (`hasScreenshot`) | 4 |
| 5 | System Admin → Feedback detail | Screenshot section | 4 |
| 6 | System Admin → Feedback list page | "Email new reports to" field + Save. **Remove the separate Email Notifications page and its nav item** | 6 |

If the Feedback pages are already built from an earlier version of this doc, items 4–6 are the changes there.

---

## 1. Send Feedback: `POST /api/feedback`

The existing fields (`category`, `title`, `description`, `page`, `submittedAt`, `userAgent`, `screenResolution`) are **unchanged**.

- `submittedBy` is **no longer used**. The server always takes the sender from the signed-in account. Sending it is harmless, but you can remove it.
- The auto-captured line in the panel shows `👤 —` when the user's role isn't loaded. The server records the sender correctly either way, but the panel could show the user's name there instead.

## 2. Optional screenshot

Only BizBuddy system admins can see it. It's **opt-in**: never attach one without the sender seeing it.

**In the panel:**
- An **"Attach a screenshot of this page"** button.
  - Hide the panel while capturing, e.g. `html2canvas(document.body, { scale: 1, ignoreElements: el => el.closest("[data-feedback-panel]") })`.
  - `components/system-admin/ScreenshotButton.jsx` already uses html2canvas.
- A **thumbnail** with **Remove**. Also allow **uploading** or **pasting** an image instead.
- This note under it: *"The screenshot may show names. Only BizBuddy support can see it."*
- Before sending, scale it down to about **1600 px wide** and export JPEG: `canvas.toDataURL("image/jpeg", 0.8)`. The server cleans it again anyway.

**Request:** same `POST /api/feedback`, JSON. The body limit for this route is now 5 MB.
```json
{
  "category": "bug",
  "title": "…",
  "description": "…",
  "page": "/dashboard/company/cutoff",
  "screenshot": "data:image/jpeg;base64,…",
  "screenshotCapturedAt": "2026-12-14T18:01:55.000Z",
  "screenshotSource": "capture"
}
```
- `screenshot`: a PNG, JPEG or WebP **data URL**, at most **3 MB** decoded. Leave it out when there's none.
- `screenshotCapturedAt`: optional, ISO time.
- `screenshotSource`: optional, `capture | upload | paste`.

**Response (201):**
```json
{ "message": "Feedback submitted successfully.",
  "data": { "id": "…", "logNumber": 123, "screenshot": { "stored": true } } }
```
- `data.screenshot` is `null` when no screenshot was sent.
- `{ "stored": false, "reason": "…" }`: the **report was saved**, only the screenshot wasn't.
  - Toast: *"Feedback sent. The screenshot couldn't be saved."*
  - Reasons: `storage_off`, `unreadable`, `upload_failed`, `not_linked`.

**Error:** `400 { "error": "…", "code": "FEEDBACK_SCREENSHOT_INVALID" }`. The image isn't a data URL, is empty, or is over 3 MB. **Nothing was saved.** Show the message and let the sender remove or replace the image.

## 3. Cutoff page: "Report a problem" link

A small link at the bottom of the cutoff page's day panel (List and Calendar). It opens the Send Feedback panel **pre-filled**:
- **Category:** Bug.
- **Title:** `Cutoff · {employee name} · {date}`.
- **Description** starts with the ids and what the page showed, then an empty line for the sender's words:
  ```
  cutoffPeriodId: …
  timeLogId: … (approvalId: …)
  Shown: 9.14h, Pending
  ```
- **Page:** the current page, as usual.

No new fields on the server. This is for **page problems**. Wrong punch times are still fixed on the panel itself, with Edit (with a reason), Pick shift or Exclude.

## 4. System Admin → Feedback

Routes: **`/system-admin/feedback`** (list) and **`/system-admin/feedback/:id`** (detail). The team email links to the detail route, so please keep that path.

### List: `GET /api/system-admin/feedback`
**Query** (all optional):
- `from`, `to`: YYYY-MM-DD, Los Angeles time, on the received time.
- `companyId`.
- `category`: `bug | suggestion | question | other`.
- `status`: `open | in_progress | resolved`.
- `q`: searches title, description and page. `#123` or `123` finds report 123.
- `page`, `pageSize`: at most 100, default 50.

```json
{ "data": {
  "items": [{
    "id": "…", "logNumber": 123, "category": "bug", "categoryLabel": "Bug Report",
    "title": "…", "descriptionPreview": "first 160 characters…",
    "status": "open", "statusLabel": "Open",
    "page": "/dashboard/company/cutoff", "hasScreenshot": true,
    "company": { "id": "…", "name": "…" },
    "submitter": { "userId": "…", "name": "…", "email": "…", "role": "admin", "isBBuddy": false, "accountRemoved": false },
    "receivedAt": "2026-12-14T18:02:11.000Z"
  }],
  "total": 1, "page": 1, "pageSize": 50,
  "summary": {
    "byStatus":   { "open": 1, "in_progress": 0, "resolved": 0 },
    "byCategory": { "bug": 1, "suggestion": 0, "question": 0, "other": 0 }
  }
} }
```
- Newest first.
- Each row: `#logNumber`, category, title, company, sender, received time and a status badge.
- **New:** a small image icon when `hasScreenshot` is true.

### Detail: `GET /api/system-admin/feedback/:id`
Show **everything**. Nothing here is optional on the page.

| Section | Fields | How to show it |
|---|---|---|
| Header | `logNumber`, `categoryLabel`, `statusLabel`, `title` | `#123 · Bug Report · Open` |
| Description | `description` | Full text. **Keep line breaks** (`white-space: pre-wrap`). Render as text, never as HTML. |
| Page | `page.path`, `page.url` | Link to `url` in a new tab. |
| Company | `company.name`, `isActive`, `timeZone` | `isActive: false` → "Retired" tag. |
| Sent by | `submitter.name`, `email`, `role`, `department.name`, `accountStatus` | Role, department and status are **as they are now**, not at sending: label them "now". `accountRemoved: true` → "Account removed". |
| B. Buddy | `submitter.isBBuddy`, `submitter.supportAgent { code, name }` | Sent by BizBuddy support through B. Buddy. `supportAgent` is null if the request log no longer has it. |
| Times | `times.receivedAtCompany`, `times.receivedAtTeam`, `times.receivedAt` | **Received** is the server clock, the reliable one. Show the company zone and LA. |
| | `times.submittedAtBrowser`, `times.browserClockOffBySeconds` | The sender's device clock. If it's off by more than 120 s: "device clock off by N min". |
| | `times.lastChangedAt` | Last status change. |
| **Screenshot (new)** | `screenshot { attached, status, url, urlExpiresAt, width, height, bytes, capturedAt, source, deletesAt }` | See the screenshot list below the table. |
| Device | `device.browser`, `os`, `device`, `screenResolution`, `userAgent` | `userAgent` in a small mono line. |
| Request | `request.matched`, `at`, `statusCode`, `ipAddress`, `viaBBuddy`, `ambiguous` | From the request log. `matched: false` means it's older than the log keeps. `ambiguous`: two reports by the same person within 2 minutes, so the IP may belong to the other one. |
| Notifications | `notifications.emails[] { sentAt, status, to }`, `webhookConfigured` | One row per address the team email went to. `failed` in red. |

**Screenshot section:**
- `attached: false` → "No screenshot".
- `status: "available"` → show the image; a click opens it full size in a new tab.
- `status: "expired"` → "Deleted after 90 days".
- `status: "storage_off"` or `"unavailable"` → "Can't be shown right now".
- `url` works for **5 minutes only**. Don't cache it; reload the detail to get a fresh one.
- Show `deletesAt` as "Kept until {date}".

**Error:** `404 { "message": "Feedback not found." }`.

### Status: `PATCH /api/system-admin/feedback/:id`
Body `{ "status": "in_progress" }`. Allowed: `open | in_progress | resolved`.
- Returns `{ message, data }`, where `data` is the same detail object.
- Any other value → 400.

## 5. Team email (server only, nothing to build)
- **When:** every new report.
- **To:** every address in the Feedback page's email field (section 6), one email each. If the field is empty, it goes to the server's default address.
- **What's in it:** number, category, title, company, sender, page, "Screenshot: Attached / None", received time, and an **Open in System Admin** button linking to `/system-admin/feedback/:id`.
- **What's left out:** the description and the image, because they may name employees or patients.
- **Limit:** at most 10 emails per sender per hour. Reports beyond that are still saved and listed.
- **Where it shows:** System Admin → Emails, as `FEEDBACK_RECEIVED`.

## 6. Feedback page: who gets the email

**No separate page.** If the Email Notifications page and its nav item were built from an earlier version of this doc, remove them.

On the **Feedback list page** (`/system-admin/feedback`), add a small card above or beside the filters:

- **Label:** "Email new reports to".
- **Field:** a multi-email input. Chips or comma-separated both work. Up to 20 addresses.
- **Save** button. Every system admin can save.
- **Under the field:**
  - `usingDefault: true` and the field is empty → *"Nobody added yet: going to the server's default address."*
  - `warning` not null → a red *"Nobody receives the feedback email."*
- **Optional:** "added by {addedBy}" as a tooltip on each chip.

### Load: `GET /api/system-admin/feedback/recipients`
```json
{ "data": {
  "emails": [
    { "email": "jane@example.com", "addedBy": "Carlo", "addedAt": "2026-12-14T19:10:00.000Z" }
  ],
  "usingDefault": false,
  "warning": null
} }
```

### Save: `PUT /api/system-admin/feedback/recipients`
```json
{ "emails": ["jane@example.com", "support@example.com"] }
```
- **Replaces** the whole list with what's in the field. Send `[]` to clear it.
- Returns `{ "message": "Saved.", "data": { …same shape as GET… } }`. Toast the message and refill the field from `data`.
- Addresses are saved lower-case, and duplicates are removed.

**Errors** (`400 { message, code }`, show the message under the field):
- `INVALID_EMAILS`: the message lists the bad addresses.
- `TOO_MANY_EMAILS`: more than 20.
