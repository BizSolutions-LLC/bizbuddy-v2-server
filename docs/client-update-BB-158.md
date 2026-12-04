# Client update — BB-158: "Signature" field in questionnaires (patient or representative)

**Server:** built 2026-12-04, uncommitted, awaiting Carlo's test. **No schema change.**
**Needs before it works:** the signature S3 bucket + env `AWS_S3_SIGNATURE_BUCKET` (Carlo). Without it, saving a signature returns 503 `SIGNATURE_STORAGE_OFF`.
**Mobile:** yes, see `docs/mobile-update-BB-158.md`. Questionnaires are answered on the phone before clock-out, so that's where it's used most.

## 1. Form builder: new question type `signature`
`POST/PUT /api/task-report-forms` question `{ "type": "signature", "label": "Patient signature", "required": true }`. No options.
- Suggested builder label: "Signature (patient or representative)".
- Suggested help text default: "Ask the patient (or their representative) to sign."

## 2. Answering (web, where web answering is allowed)
Render the field as:
1. **Who is signing:** Patient | Representative (default Patient).
2. **Printed name:** required.
3. **Relationship to the patient:** required only for Representative (e.g. "Daughter", "Guardian").
4. **Signature pad** (canvas), with a Clear button.

Send the answer inside `answers` like any other question:
```json
"q_ab12": {
  "signerType": "patient",
  "name": "Mike Anderson",
  "relationship": null,
  "image": "data:image/png;base64,iVBORw0…",
  "signedAt": "2026-12-04T22:41:07.000Z"
}
```
- **`image`:** PNG (transparent is fine) or JPEG, at most **200 KB** decoded. Export the canvas at about 600×200 px.
- **`signedAt`:** optional; the device time. The **official** time is the server's (see below).
- **Errors** (400 `INVALID_ANSWER`, message names the question):
  - missing name;
  - missing relationship for a representative;
  - not an image, or too large;
  - **blank** signature ("Please sign in the box").
- **Required** fields are checked on submit, as for other types.

**Prefill:** `GET /api/task-report-forms/me/open` and `GET /me/punch/:timeLogId` add `patient: { id, patientNumber, label } | null` when the form has a signature field and the punch's shift has a patient (Patient billing on). Prefill **Printed name** with `patient.label` only as a suggestion; the signer confirms or types their own name.

## 3. What comes back (stored answer)
```json
"q_ab12": {
  "signerType": "patient",
  "name": "Mike Anderson",
  "relationship": null,
  "signedAt": "2026-12-04T22:41:09.312Z",
  "clientSignedAt": "2026-12-04T22:41:07.000Z",
  "signatureId": "5f1c…",
  "sha256": "9a0b…",
  "width": 600,
  "height": 200
}
```
- **`signedAt`:** server time, the official time stamp. Show it in the company time zone.
- **Draft re-save:** to keep a stored signature unchanged, send back `{ "signatureId": "<same id>" }` (or the whole object above, without `image`). Sending a new `image` replaces it, and the old image is deleted.
- **Once submitted,** it's locked like every other answer.

**Viewing the image:** `GET /api/task-report-forms/responses/:id` and `GET /me/punch/:timeLogId` add:
```json
"signatures": { "q_ab12": { "url": "https://…signed…", "expiresAt": "…" } }
```
- These are **5-minute** private links. Fetch the response again for a fresh one; don't store them.
- Same access as the answers: the employee themself, their supervisor and admins.
- Show the image with the line: "Signed by Mike Anderson (patient) · Dec 4, 2026, 2:41 PM PST". For a representative: "Signed by Jane Anderson (representative, Daughter) · …".

## 4. PDF and Excel
- **Questionnaire PDF:** prints the signature image and the "Signed by … · time" line under the question. No client change needed.
- **Excel export (BB-156):** the cell reads "Signature included: Mike Anderson (patient), signed 12-04-2026 2:41 PM PST". The image isn't in the file. No client change needed.

## 5. Privacy note
A patient's name and signature are sensitive (health information). Show them only where answers are already shown, and never cache the image links.
