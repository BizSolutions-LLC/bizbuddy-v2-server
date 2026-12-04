# Mobile update — BB-158: "Signature" field in questionnaires

**Server:** built 2026-12-04, uncommitted, awaiting Carlo's test. No new endpoint.

## What's new
Questionnaires (answered before clock-out, BB-129) can now have a **`signature`** question: the **patient or their representative** signs on the employee's phone at the end of the visit.

## Showing the field
For a question with `type: "signature"`, show:
1. **Who is signing:** Patient | Representative (default Patient).
2. **Printed name:** required. If the response has `patient: { patientNumber, label }` (from `GET /api/task-report-forms/me/open`), prefill it with `label` as a suggestion that the signer can change.
3. **Relationship:** shown and required only for Representative (e.g. "Daughter", "Guardian").
4. **Signature pad,** with a Clear button. Landscape or a wide box works best.

## Sending it
The answer goes in `answers` like the others: in the `POST /api/timelogs/time-out` body (JSON or multipart `answers` string) or in `PUT /api/task-report-forms/me/punch/:timeLogId`.
```json
"q_ab12": {
  "signerType": "patient",
  "name": "Mike Anderson",
  "relationship": null,
  "image": "data:image/png;base64,iVBORw0…",
  "signedAt": "2026-12-04T22:41:07.000Z"
}
```
- **Image:** PNG or JPEG data URL, at most **200 KB**. About 600×200 px is plenty; a transparent background is fine.
- **`signedAt`:** the phone's time, optional. The server stamps its own time as the official one.
- **A blank pad** is refused (400 `INVALID_ANSWER`, "Please sign in the box"). Check it on the phone first.
- **If the server can't store the image** (503 `SIGNATURE_STORAGE_OFF` / `SIGNATURE_STORAGE_FAILED`), the clock-out isn't saved. Show "Please try again" and keep the pad content.

## Offline
The signature is part of the clock-out. If the app queues clock-outs while offline, keep the image with the queued answers.

## Questions for the mobile dev
1. Which signature pad library will you use, and can it export a PNG data URL?
2. Is the questionnaire screen usable in landscape for signing?
