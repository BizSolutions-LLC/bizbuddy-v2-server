# Client update — BB-174 Punch Logs report columns

Server changes in the next push. Order: **server first, then client.** Until the client ships, nothing changes for users: with no `columns` parameter the server builds every column, as it does today.

## Part 1: no client change

- The D/A AM / Regular / D/A PM columns appear only when the company's Driver/Aide setting is on. Before, they appeared whenever any Driver/Aide punch was in the rows.
- With Driver/Aide off, the Punch type column appears only when the report has Training punches.
- This applies to the PDF, Excel Detail and Details CSV, and is decided on the server.

**Optional:** on the company Punch Logs page, you could hide the "Punch type" filter when `driverAideEnabled` is off (company settings). Every punch is Regular then, apart from Training.

## Part 2: choose the columns (Generate Report dialog)

File: `components/Dashboard/DashboardContent/CompanyPanel/Punchlogs&Overtimes&Leaves/EmployeesPunchLogs.jsx`. That's the Generate Report modal (`reportType` state at ~line 1153) and `handleGenerateReport` (~line 1815).

### Which report types

| Report type | Picker | `format` |
|---|---|---|
| Excel — Detail (`xlsx-detail`) | yes | `xlsx` |
| PDF (`pdf`) | yes | `pdf` |
| Excel — Payroll Grid (`xlsx-payroll`) | **no**, fixed payroll layout | `payroll` |
| Patient Hours (`xlsx-patient`) | no | own endpoint |

The picker changes only the **Punches** table: the Excel "Punches" sheet and the PDF "Punches" section. Summary, By employee and the cutoff tables stay as they are.

### 1. Load the columns

```
GET /api/reports/punch-logs/columns?format=xlsx|pdf&scope=team
```

```json
{
  "format": "xlsx",
  "scope": "team",
  "columns": [
    { "key": "lastName", "label": "Last name", "group": "employee", "groupLabel": "Employee", "locked": true, "default": true },
    { "key": "employeeId", "label": "Employee ID", "group": "employee", "groupLabel": "Employee", "locked": false, "default": true },
    { "key": "punchType", "label": "Punch type", "group": "time", "groupLabel": "Time", "locked": false, "default": true, "auto": true }
  ]
}
```

- **Order:** the array is in file order. Show it grouped by `groupLabel`, in the order the groups first appear.
- **`locked: true`:** show it ticked and disabled. The server always includes it: names + Date on Excel, Employee + Date on PDF.
- **`auto: true`** (Punch type): ticking it allows the column, but the server still shows it only when it applies (Driver/Aide on, or Training punches in the report). Suggested hint: "Shown when the report has Training or Driver/Aide punches".
- **What the list already leaves out:**
  - The D/A columns when Driver/Aide is off.
  - Per-row OT columns when overtime is counted per cutoff.
- **Refresh:** the list depends on the company and the format. Load it when the dialog opens or the report type changes between Excel Detail and PDF.
- **Errors:** 400 bad format, 403 `scope=team` for an employee.

### 2. UI

- Add a "Columns" section, shown only for Excel — Detail and PDF. It can be collapsible ("Columns · 28 of 30").
- Grouped checkboxes, plus **Select all** and **Reset to default** (default = everything ticked).
- No reordering: columns always come out in the standard order (user decision).
- Keep at least one unlocked column ticked? Not required. The locked ones are always there.

### 3. Remember the choice (per user, in the browser)

- **Key:** `localStorage` key per format and company, e.g. `bb.punchLogReport.columns.<companyId>.<format>`, holding an array of the **unticked** keys.
- **Why unticked:** columns added later then show up ticked by default.
- **Clean up:** drop keys the server no longer lists.

### 4. Send it

In `handleGenerateReport`, for `xlsx` and `pdf` only:

```js
if (format === "xlsx" || format === "pdf") {
  const chosen = columns.filter((c) => c.locked || !unticked.has(c.key)).map((c) => c.key);
  if (chosen.length < columns.length) p.set("columns", chosen.join(",")); // all ticked → omit (same file)
}
```

- **Unknown key:** the server answers 400 `{ message: "Unknown column for xlsx: …" }`. Show the message.
- **Don't send `columns` to the Payroll Grid.** It's ignored there anyway.

### Keys

**Excel — Detail (`xlsx`, scope team):**
- `lastName`*, `firstName`*, `employeeId`, `department`, `date`*, `timeIn`, `timeOut`, `adjusted`, `status`, `punchType`
- `scheduledFlag`, `worked`, `gross`, `am`, `regular`, `pm`, `scheduledHours`, `otHours`, `otStatus`, `late`, `undertime`
- `coffee`, `lunch`, `lunchStart`, `lunchEnd`, `cutoffStatus`, `basis`, `locationRequired`, `locationIn`, `locationOut`, `deviceIn`, `deviceOut`

**PDF (`pdf`, scope team):**
- `employee`*, `date`*, `timeIn`, `timeOut`, `punchType`, `worked`, `am`, `regular`, `pm`, `scheduledHours`
- `otHours`, `otStatus`, `late`, `undertime`, `cutoffStatus`

\* locked. Always build the list from the endpoint, not from this table.

**Employee page** (`EmployeePanel/TimeKeeping/PunchLogs.jsx`, PDF `scope=mine`): the same endpoint works with `scope=mine`, but no picker is asked for there.
