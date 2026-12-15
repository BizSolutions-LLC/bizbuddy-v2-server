# Mobile hand-over: everything the app still needs (2026-12-04)

**From:** bizbuddy-v2-server
**For:** the BizBuddy mobile app (iOS + Android)
**Written:** 2026-12-04
**Covers:**
- everything for the app since the last hand-over (`docs/mobile-update-BB-143-handover.md`, server v2.11.7 → v2.11.17);
- server v2.11.18 → v2.11.29;
- what ships in the **next server release** (BB-158, BB-160, BB-161, BB-162, BB-163).

**Web side:** every ticket below is **done and complete on the web**. The web works as described here, so the app only needs to match it.

This file is the one list to work from. It replaces sending the per-ticket mobile hand-offs one by one. Those stay in `docs/` as reference and are linked from each section.

| Label | Meaning |
|---|---|
| **MUST CHANGE** | The app needs work for the feature to work |
| **SHOULD CHECK** | Already live. It may look wrong or show an error if the app doesn't handle it |
| **NO CHANGE** | For your information only |

> **Don't change the session, token or biometric handling** as part of any of this. That area is still under investigation. Leave it exactly as it is.

---

## Summary

### Part 1: new since the last hand-over
| # | Ticket | What | Label | Server |
|---|---|---|---|---|
| 1 | BB-163 | GPS every minute, keep sending in the background, stop at clock-out | **MUST CHANGE** | next release |
| 2 | BB-158 | New questionnaire field: patient / representative **signature** | **MUST CHANGE** | next release |
| 3 | BB-162 | Driver/Aide punch types only when the company has them on | **MUST CHANGE** (small) | next release |
| 4 | BB-128 | "Locate now": silent push → one fresh location | **MUST CHANGE** | v2.11.26 |
| 5 | BB-124 | Leave request refused when it overlaps a punch (409) | **SHOULD CHECK** | v2.11.19 |
| 6 | BB-151 | Company settings writers are admin-only | **SHOULD CHECK** | v2.11.26 |
| 6b | BB-160 | Leave notice rule: earliest leave start date | **MUST CHANGE** (small) | next release |
| 6c | BB-161 | OT approval mode: pre-approval = "Request OT" during today's shift + push notifications | **MUST CHANGE** | next release |
| 6d | BB-168 | Intelligent leave request: the server works out the leave hours. Added 2026-12-15, full hand-over in `docs/mobile-update-BB-168.md` | **MUST CHANGE** | v2.14.0 |
| 7 | others | BB-121, BB-124 leave times, BB-144, BB-148, BB-149, BB-154/155, BB-156 | **NO CHANGE** | various |

### Part 2: still open from the last hand-over (BB-143)
If you already shipped any of these, just tick it off (question H1).

| # | Ticket | What | Label |
|---|---|---|---|
| 8 | BB-141 | Face photo on clock-out / clock-in (multipart) | **MUST CHANGE** |
| 9 | BB-134 | Send `deviceId` on time-in / time-out | **MUST CHANGE** (small) |
| 10 | BB-129 | Questionnaire answered **before** clock-out | **MUST CHANGE** |
| 11 | BB-125, BB-123, BB-117, BB-133, BB-119 | Leave `reverted`, contest guards, push format, analytics, company zone | **SHOULD CHECK** |

**Suggested order:**
1. **Everything that touches clock-out:** BB-129 + BB-158 + BB-141 + BB-134 + BB-162 (one screen, one request).
2. **GPS:** BB-163 + BB-128 Locate now.
3. The checks.

---

# Part 1: new since the last hand-over

## 1. BB-163 GPS every minute — MUST CHANGE
Reference: `docs/mobile-update-BB-163.md`.

**What changed**
- When the company has GPS breadcrumbs on (`breadcrumbsEnabled`), the app collects the location **every minute** while the employee is clocked in. There is **no interval setting** any more.
  - This replaces the last hand-over's "at `breadcrumbIntervalMinutes`, 1–60".
  - `GET /api/company-settings` now always returns `breadcrumbIntervalMinutes: 1`. If the app already reads it, it switches to every minute with no change. **Please confirm** (question F1).
- Upload is unchanged: `POST /api/timelogs/location-breadcrumbs`, `{ samples }` with 1–50 samples, until `collectUntil`. At 1 per minute, a batch every 5–10 minutes is fine.

**What the data shows** (PadPro, Dec 1–3, 113 punches)
- When the app sends, it sends every minute (median gap 1.1 min), and 98.7% of points are `background`. Background sending works.
- It then often goes silent for 40–300 minutes and resumes on its own. This happens most for staff who stay at the center (2–7% coverage) and least for drivers (60–90%).
  - The server now treats a silent stretch whose two ends are **under 150 m apart** as "stayed in one place", so pausing while still is fine **if it's intended** (question F2).
- A real drive on Dec 3 (BizSolutions LLC, about 87 min) saved only 7 points, with gaps of 35, 17 and 27 min while moving. Sending had stopped.

**Please do**
1. **Keep collecting in the background** and while the phone is locked, from time-in until `collectUntil`.
   - Android: foreground service with the location type, plus the battery-optimisation exemption prompt.
   - iOS: "Always" permission plus `allowsBackgroundLocationUpdates`.
2. **Pausing while still** is fine (a distance filter of about 50 m, or iOS auto-pause), as long as it **resumes as soon as the phone moves**.
3. **Stop at clock-out**, including a clock-out the app didn't make itself:
   - **Auto clock-out:** the server already emits the socket event `timeLogUpdated` with `type: "autoClockOut"` to the employee.
   - **Admin edit:** re-check the punch with `GET /api/timelogs/user`.
   - Stop on whichever comes first: that event, the punch showing as closed, or `collectUntil` passing.
   - Points up to about 5 h after an auto clock-out were seen (PadPro, Dec 1–2). That's off-the-clock location we must not collect.
4. **Send `source`** (`foreground` | `background` | `locate`) **and `batteryLevel`** on every sample.
   - `batteryLevel` has never been sent so far (0% of points). Either 0–1 or 0–100 works; the server reads a value above 1 as a percentage.
   - The admin uses both to see why a gap happened (app closed, background paused, low battery).
5. **Queue offline:** keep points taken with no signal and upload them later with their real `recordedAt`. This already works: points up to 94 min late were saved.
6. **Permission prompt at clock-in:** if location is missing or set to "While using" only, show a one-time prompt to set "Always" (iOS) / "Allow all the time" (Android).

**Phones to look at** (for your follow-up only)
- **App punches with zero points:**
  - PadPro: Eduardo Aviso (Dec 1–3), Ma. Cristina Dino (Dec 2–3), Violeta Ardevela (Dec 1–3).
  - BizSolutions LLC: Junalyn Labarejos (Dec 1–3), Salome Canonigo (Dec 2–3).
  - Likely cause: permission denied, "While using" only, or an old app version.
- **Two points all day:** Gerard Joseph Backeng (Dec 2–3), Arnold Capati (Dec 3). Likely battery saver or "While using".
- **Points after clock-out:** Jonel Olleres (Dec 1), Mario Amgao (Dec 1), Lennie Capulong (Dec 1–2). See point 3.

## 2. BB-158 Signature field in questionnaires — MUST CHANGE
Reference: `docs/mobile-update-BB-158.md`.

A questionnaire can now have a `type: "signature"` question. The **patient or their representative** signs on the employee's phone at the end of the visit, as part of the form answered before clock-out (see 10).

**Show**
1. **Who is signing:** Patient | Representative (default Patient).
2. **Printed name:** required. When `GET /api/task-report-forms/me/open` returns `patient: { patientNumber, label }`, prefill it with `label` as a suggestion the signer can change.
3. **Relationship to the patient:** shown and required only for Representative (e.g. "Daughter", "Guardian").
4. **Signature pad,** with a Clear button. A wide box or landscape works best.

**Send** (in `answers`, like every other question: `POST /api/timelogs/time-out` JSON or multipart `answers` string, or `PUT /api/task-report-forms/me/punch/:timeLogId`)
```json
"q_ab12": {
  "signerType": "patient",
  "name": "Mike Anderson",
  "relationship": null,
  "image": "data:image/png;base64,iVBORw0…",
  "signedAt": "2026-12-04T22:41:07.000Z"
}
```
- `image`: PNG or JPEG data URL, at most **200 KB**. About 600×200 px is plenty, and a transparent background is fine.
- `signedAt`: the phone's time, optional. The server stamps its own time as the official one.
- **Errors:**
  - A blank pad → 400 `INVALID_ANSWER` "Please sign in the box". Check this on the phone first.
  - 503 `SIGNATURE_STORAGE_OFF` / `SIGNATURE_STORAGE_FAILED` → the clock-out was **not** saved. Show "Please try again" and keep what's on the pad.
- **Draft re-save** (`PUT /me/punch/:timeLogId`): to keep a stored signature, send back `{ "signatureId": "<id from the response>" }` instead of the image.
- **Viewing:** responses add `signatures: { questionId: { url, expiresAt } }`, 5-minute links. Don't cache them.
- **Offline:** if clock-outs are queued, keep the image with the queued answers.

## 3. BB-162 Driver/Aide punch types — MUST CHANGE (small)
Reference: `docs/mobile-update-BB-162.md`.

Driver/Aide types (`DRIVER_AIDE_AM`, `DRIVER_AIDE_PM`, `DRIVER_AIDE`) are now a company switch, **off by default**. Only PadPro has it on.
- Read `driverAideEnabled` from `GET /api/company-settings` when the clock-in screen opens (or at sign-in and on app resume).
- **Off (every company except PadPro): the app assumes REGULAR punches only.** Hide the Driver/Aide AM / PM / full-day choices everywhere a punch type can be picked (clock-in, clock-out, punch requests / contests) and send `punchType: "REGULAR"` (or leave it out). Training stays available.
- Past punches keep their type: an old Driver/Aide punch still shows as Driver/Aide in history. Only new punches are affected.
- **On (PadPro):** no change.
- **Safety net:** if an older build sends a Driver/Aide type while the switch is off, time-in, time-out and punch requests save it as REGULAR. The punch never fails.

## 4. BB-128 "Locate now" — MUST CHANGE
Reference (full payloads): `docs/mobile-update-BB-128-locate-now.md`.

On the web Live map, an admin can ask a clocked-in employee's phone for a fresh location.
1. The app receives a **silent, data-only** FCM push: `data { type: "LOCATE_REQUEST", requestId, timeLogId, companyId, expiresAt }`. On Android it's high priority; on iOS it's `content-available`, background, priority 5.
2. Ignore it when:
   - `timeLogId` isn't the punch currently open on this phone;
   - the employee is clocked out;
   - the punch is past `collectUntil`;
   - `expiresAt` has passed.
3. Get **one** fix: high accuracy, about 20 s timeout. A cached fix is OK only if it's under 30 s old.
4. Upload it right away with the existing `POST /api/timelogs/location-breadcrumbs`: one sample with `source: "locate"` and the `requestId`.
5. **Silent:** the employee sees nothing. If there's no fix in time, send nothing; the web falls back to the last known pin.

iOS background pushes are best effort; that's accepted for now. An older app ignores the push (nothing is shown).

## 5. BB-124 Leave request vs. an existing punch — SHOULD CHECK
Reference: `docs/mobile-update-BB-124.md`.

`POST /api/leaves/submit` now returns **409 `LEAVE_OVERLAPS_PUNCH`** when the leave covers time the employee already punched, including while still clocked in.
- The body includes `message` and `conflicts[]` (`date`, `stillClockedIn`, `punchInLocal`, `punchOutLocal`, `leaveFromLocal`, `leaveToLocal`, `timeZone`, `zoneLabel`).
- Show `message`, and keep the form open with the employee's entries.
- Optional: `GET /api/leaves/affected-schedules` adds `punchOverlaps`, so the form can warn before submitting.
- Additive and optional (v2.11.24): `GET /api/leaves/:id/days` and `/preview` add `windows[]` per day (the charged times: shift name and times, or the whole day), if the app shows leave details.

## 6. BB-151 Settings writers are admin-only — SHOULD CHECK
These now return **403** for anyone who isn't an admin:
- notification settings;
- check settings;
- payroll config and company info;
- earning / deduction / tax-rate create, update and delete.

Reading (GET) is unchanged.

**Check:** the app never calls these as an employee or supervisor. If it does, show the server's message.

## 6b. BB-160 Leave notice rule — MUST CHANGE (small)
Reference: `docs/client-update-BB-160-161.md`, Part A (same rule for web and app).

A company can require leave to be filed a number of **calendar days** ahead.
- Read `leaveNoticeEnabled` and `leaveNoticeDays` from `GET /api/company-settings`.
- When on: earliest From date = **today in the company zone + `leaveNoticeDays`** (e.g. today Dec 14, 14 days → Dec 28). Set that as the minimum in the leave form's From date picker and show a hint.
- It applies to every leave type and everyone who files.
- `POST /api/leaves/submit` refuses an earlier From date: **400 `LEAVE_NOTICE_REQUIRED`** with `message`, `earliestDate` (`YYYY-MM-DD`) and `noticeDays`. Show `message` and keep the form filled in.
- Leaves already filed aren't affected.
- **Changed 2026-12-15 (BB-168):** days the employee already punched are exempt, so **don't block today in the date picker**. See `docs/mobile-update-BB-168.md`, section 2.

## 6c. BB-161 OT approval mode (pre / post) — MUST CHANGE
Reference (full payloads): `docs/client-update-BB-160-161.md`, Part B sections 2, 3 and 6.

A company chooses how OT is approved. First pre-approval company: Little Sprouts Learning Nest. Everyone else stays on post-approval (today's flow).
- Read `otPreApprovalEnabled` from `GET /api/company-settings`: `false` = **post-approval** (no change), `true` = **pre-approval**. Ignore `otPreApprovalLeadDays` (no longer used).
- **Pre-approval:**
  - Hide the current after-the-fact OT request: `POST /api/overtime/submit` returns **403 `OT_PREAPPROVAL_REQUIRED`**.
  - Add a **"Request OT"** button on the punch screen once the employee has punched in **today** (also allowed after clock-out the same day): `POST /api/overtime/requests` `{ hours, reason?, approverId }` (approver required; list from `GET /api/leaves/approvers`). The request is always for today.
  - Errors: 400 `OT_REQUEST_NEEDS_PUNCH`, `OT_REQUEST_TODAY_ONLY`, `APPROVER_REQUIRED`; 409 `OT_REQUEST_EXISTS`. Show `message`.
  - "My OT requests" list: `GET /api/overtime/requests/my`; cancel a **pending** one with `PUT /api/overtime/requests/:id/cancel`.
- **Push notifications** (pre-approval; same payload shape on every one: `{ kind: "pre", overtimeRequestId, requesterId, date, hours, status }`):
  - Approver: `OVERTIME_REQUEST_SUBMITTED` (route = approve OT), `OVERTIME_REQUEST_CANCELLED` (**new code**, route = approve OT).
  - Employee: `OVERTIME_REQUEST_SENT` (**new code**, confirmation, route = my overtime), `OVERTIME_REQUEST_APPROVED` / `_REJECTED` (route = my overtime).
  - `targetRoute` is sent as before. When `payload.kind === "pre"`, the screen should show the pre-approval requests (`/overtime/requests`), not the old `Overtime` list. Post-approval pushes are unchanged (`overtimeId`, no `kind`).
- **Cutoff / pay pushes paused (all companies, user 2026-12-04):** `CUTOFF_PERIOD_LOCKED`, `CUTOFF_PROCESSED` and `PAYSLIP_GENERATED` are no longer pushed; they still show in the notifications list.
- Approving requests: question C6 (does the app have an approver screen?). If yes, add the pre-approval list: `GET /api/overtime/requests?status=pending`, `PUT /api/overtime/requests/:id/approve|reject`.

## 7. No app change (for your information)
- **BB-121:** `GET /api/timelogs` shift objects add `timeZone` and `crossesMidnight`, and attach the shift by the punch's date in the shift's own zone. Additive only.
- **BB-144:** the 12 emails have a new design; app download QR codes are in `docs/app-qr/`.
- **BB-148:** missed clock-in / clock-out alerts now use the shift's time zone (no more false alerts the next morning).
- **BB-149:** Training punches are no longer capped at 8 h.
- **BB-154 / BB-155:** Patient billing (web). `GET /api/shifts` adds `patient`. A questionnaire's `assignedVia` can now be `"patient"`; the form is still chosen by the server, so no change is needed.
- **BB-156:** Excel export of questionnaire answers (web).
- **Web or System Admin only:** BB-145 (website contact form), BB-150 (Payroll Grid labels), BB-157 (demo company).

---

# Part 2: still open from the last hand-over (BB-143)
Full details for each item are in `docs/mobile-update-BB-143-handover.md`; section numbers refer to that file. Skip anything already shipped.

## 8. BB-141 Face photo on punches — MUST CHANGE (BB-143 §1, `docs/mobile-update-BB-141.md`)
- **When it's required:** `taskReportEnabled && taskReportMode === "forms" && taskReportFaceCapture`. For clock-in, also `taskReportFaceCaptureClockIn`.
- **How to send it:** as `multipart/form-data` on `POST /api/timelogs/time-in` / `time-out`, field `facePhoto` (JPEG/PNG, ≤ 5 MB, camera only). The other fields go as strings; `answers` goes as a JSON string.
- **Errors:**
  - `FACE_PHOTO_REQUIRED` → retake the photo.
  - `FACE_PHOTO_UPLOAD_FAILED` / `FACE_PHOTO_UNAVAILABLE` → the punch was **not** saved; let the user retry.
- Companies won't turn this on until your release sends photos.

## 9. BB-134 `deviceId` on punches — MUST CHANGE (small) (BB-143 §2, `docs/mobile-update-BB-134.md`)
- Send `deviceId` at the top level of time-in / time-out (or as a multipart field). It must be the same value as at sign-in, and should be sent always, including on offline punches sent later.
- A punch is never refused because of it.

## 10. BB-129 Questionnaire before clock-out — MUST CHANGE (BB-143 §3)
1. Before clock-out: `GET /api/task-report-forms/me/open`.
   - `required: false` → clock out as today.
   - `required: true` → show the form first. It may include **signature** questions (2) and a `patient` hint.
2. **"Submit and time out"** sends `POST /api/timelogs/time-out` with `answers`. With face capture, it's the same multipart request.
3. Without answers when a form exists → 400 `TASK_REPORT_FORMS_REQUIRED`. Invalid answers → 400 `INVALID_ANSWER` / `REQUIRED_ANSWER`. The punch stays open.
4. Pending list for auto clock-outs: `GET /api/task-report-forms/me/pending`; answer with `GET/PUT /me/punch/:timeLogId`.

## 11. Checks — SHOULD CHECK (BB-143 §5–9)
- **BB-125:** leave status `"reverted"`, and "Partly reverted" (`status === "approved"` with `reversion` set). The app must not crash on an unknown status.
- **BB-123:** contest submit / approve can return 400 (bad date, clock-out not after clock-in, 24 h or longer, `CUTOFF_LOCKED`, `CONTEST_PENDING`). An overnight clock-out goes on the **next day**; build times in the **company** zone; show the server's `message`.
- **BB-117:**
  - One push format: `data { notificationId, type, companyId, targetRoute, payload }`, Android channel `default`. Route on `targetRoute`.
  - **Note:** `LOCATE_REQUEST` (4) is the one data-only push without `targetRoute`. Handle it before the normal routing and never show it.
- **BB-133:** `/api/analytics/employee` numbers are corrected (only if the app shows them).
- **BB-119:** show every time in the **company** zone (use `timeZone` from responses), not the phone's.

---

# Open questions (one list)
Short answers or "don't know" are fine. Letters A–G are carried over from the last hand-over.

**A. BB-114 endpoint usage** (`docs/BB-114-mobile-questionnaire.md`)
1. When and how often does the app call `GET /api/account/profile`, and which fields does it read?
2. What is the polling interval for `/notifications` and `/unread-count`? Does it poll in the background?
3. How often is `PUT /api/presence` sent, and is it sent in the background?
4. Does the app use `/company-setup/checklist`?
5. Does the app load `/leaves`, `/timelogs` or `/cutoff-periods/:id/approvals`? With what page size, and on a timer?

**B. Contests (BB-123)**
1. Are requested times built in the device's zone or the company's?
2. Does a clock-out after midnight move to the next day?
3. Does the app show the server's 400 `message`? Does it retry a failed submit?
4. Is there an approver screen? If so, are its times in the company zone?
5. Does the app ever file a contest for **someone else's** punch? This decides an ownership check we're holding.
6. Does it show contest status per punch, and block a second contest while one is pending?

**C. Leave (BB-125, BB-124, BB-160)**
1. How does the app show a status it doesn't know?
2. Does it compute Paid/Unpaid from `isPaid` or from `actualPaidHours`?
3. Does it show the day-by-day outcome (`/api/leaves/:id/days`)?
4. Does the leave form call `affected-schedules`, and does it let the employee untick a shift (`excludedShiftIds`)?
5. Does it show the server's `message` for a 409?
6. Does the app have an approver screen for OT requests? (BB-161: approvers get a push for each pre-approval request; if the app has an approver screen, it should list `GET /api/overtime/requests?status=pending` too, otherwise approvers decide on the web.)

**D. Notifications (BB-117, BB-128)**
1. Does the app register the FCM token again after a biometric sign-in or on app start? This decides clearing the token on sign-out.
2. Do older app versions send the login header on `device-token`?
3. Does iOS register for remote notifications with the background mode on (needed for Locate now)?
4. Which app version will include Locate now? Any objection to the 20 s fix timeout and 30 s cached-fix rule?
5. Unknown notification codes (BB-161 adds `OVERTIME_REQUEST_SENT` and `OVERTIME_REQUEST_CANCELLED`): does the app still show them and open `targetRoute`?

**E. Fake GPS (BB-128)**
1. Does the app read Android `Location.isMock()` / iOS `sourceInformation.isSimulatedBySoftware` for `isMocked`?

**F. GPS every minute (BB-163)**
1. Does the app read `breadcrumbIntervalMinutes` from company settings? If so, will it now collect every minute with no app change?
2. Does it pause when the phone is still (distance filter, iOS `pausesLocationUpdatesAutomatically`, Android stationary mode)? With what value?
3. Rough battery use for an 8-hour shift at one point per minute?
4. Does it stop at an auto clock-out today, or only at its own clock-out?

**G. Devices, offline and releases (BB-134, BB-141, BB-158)**
1. What is the `deviceId` source on iOS and Android? Does it survive a reinstall or update?
2. Are offline punches sent later? If so, can they carry the same `deviceId`, the photo and a signature?
3. Which signature pad library will you use, and can it export a PNG data URL?

**H. What's already shipped**
1. Which of items 8–11 are already in a released build? Which app version is live on each store now?
