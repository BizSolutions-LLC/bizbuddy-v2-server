# Client update: BB-164 Sandata EVV questionnaire workbook (System Admin Dashboard)

**Server:** built 2026-12-04, uncommitted, awaiting Carlo's test. **System Admin Dashboard only.** The company web app and the mobile app are not affected. No schema change.

This is only the questionnaire download for EVV prospects. The Sandata EVV integration itself is not built yet; it waits for the prospect's answers and Sandata's specification.

## What changed on the server
One new **read-only** endpoint under `/api/system-admin`, same auth as the other System Admin pages (any signed-in system admin). It returns a blank Excel workbook that a system admin sends to a prospect who wants BizBuddy connected to Sandata Electronic Visit Verification (EVV).

```http
GET /api/system-admin/evv-workbook
```

**Success: 200**, the file itself:
- `Content-Type: application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`
- `Content-Disposition: attachment; filename="BizBuddy_Sandata_EVV_Questionnaire_YYYY-MM-DD.xlsx"`

**Errors** (JSON):
- `401` / `403`: not signed in as a system admin.
- `500`: `{ "message": "Failed to build the EVV questionnaire workbook." }`

No query parameters, no body.

## What the workbook contains (for the button's tooltip / help text)
- **Instructions**, then: Organization · Programs & Services (with a service code table) · Current EVV Setup · Patients & Caregivers · Visits & Corrections (with a correction reasons table) · Payroll, Billing & Privacy · Branches & Contacts.
- Questions marked * matter most; most answers have dropdowns.
- **Not collected:** patient or caregiver personal details (names, Medicaid IDs, SSNs). Those come later through a secure channel after a BAA.

## What the client should do
1. Add a **"Download Sandata EVV questionnaire"** button next to the existing **"Download onboarding workbook"** button (BB-139), e.g. a small "Workbooks" menu with both.
2. Same download code as BB-139, with the new URL and fallback name `BizBuddy_Sandata_EVV_Questionnaire.xlsx`:

```js
const res = await fetch(`${API}/api/system-admin/evv-workbook`, { credentials: "include" /* or Bearer */ });
if (!res.ok) throw new Error((await res.json()).message);
const blob = await res.blob();
const name = /filename="([^"]+)"/.exec(res.headers.get("Content-Disposition") || "")?.[1]
  || "BizBuddy_Sandata_EVV_Questionnaire.xlsx";
const url = URL.createObjectURL(blob);
Object.assign(document.createElement("a"), { href: url, download: name }).click();
URL.revokeObjectURL(url);
```

Same cross-origin note as BB-139: if `Content-Disposition` isn't exposed by CORS, the fallback name is used.
