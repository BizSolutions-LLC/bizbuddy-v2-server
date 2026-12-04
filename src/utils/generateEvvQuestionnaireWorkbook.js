// src/utils/generateEvvQuestionnaireWorkbook.js
//
// BB-164: blank "Sandata EVV Integration Questionnaire" workbook that a system admin
// sends to a prospect who wants BizBuddy connected to Sandata EVV (Alternate EVV).
// Same questions as docs/BB-164-sandata-evv-questionnaire.md, same look as the
// BB-139 onboarding workbook. Collects NO patient or caregiver personal details.
// Static template: no DB reads. Served by GET /api/system-admin/evv-workbook.
const ExcelJS = require("exceljs");

const FONT = "Arial";
const C = {
  orange: "FFF68525", ink: "FF1F2328", muted: "FF6B7280", rule: "FFE5E7EB",
  red: "FFC0392B", white: "FFFFFFFF", exampleBg: "FFF3F4F6", inputBg: "FFFFFBF5",
  reqBg: "FFFDECEA", sectionBg: "FFFFF1E6",
};

const LISTS = {
  YesNo: ["Yes", "No", "Not sure"],
  State: ["California", "Arizona", "Nevada", "Oregon", "Washington", "Texas", "Other"],
  Program: [
    "Medi-Cal fee-for-service", "Medi-Cal managed care plan", "Regional Center / DDS",
    "IHSS", "Other Medicaid program", "Private pay", "Other",
  ],
  Service: ["Personal care", "Home health", "Respite", "Companion / homemaker", "Skilled nursing", "Other"],
  Unit: ["15-minute unit", "Hour", "Visit", "Day", "Other"],
  Rounding: ["Nearest unit", "Round up", "Round down", "8-minute rule", "No rounding", "Other"],
  CurrentEvv: [
    "Sandata app", "Phone call from patient's landline", "Another EVV vendor",
    "Paper timesheets", "Not recording EVV yet", "Other",
  ],
  AltEvvStage: [
    "Not started", "Asked the state / Sandata", "Registered", "Testing with Sandata",
    "Certified", "Not sure",
  ],
  Phones: ["Their own phones", "Agency phones", "Both", "Some have no smartphone"],
  Corrector: ["Office staff", "Supervisors", "Office staff and supervisors", "Other"],
  PayFrequency: ["Weekly", "Every two weeks", "Twice a month", "Monthly"],
  Scope: ["EVV only", "EVV + timekeeping", "EVV + timekeeping + payroll hours"],
  Claims: ["Directly to the payer", "Through a clearinghouse", "Through billing software", "Other"],
  BaaTemplate: ["We have our own", "Please provide yours", "Not sure"],
  DataFormat: ["Excel", "CSV", "PDF / paper only", "Other"],
  ContactRole: ["Project lead", "Billing / EVV", "IT", "HIPAA privacy / security", "Owner / executive", "Other"],
};

function font(cell, opts = {}) { cell.font = { name: FONT, size: 10, color: { argb: C.ink }, ...opts }; }
function fill(cell, argb) { cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb } }; }
function border(cell) {
  const s = { style: "thin", color: { argb: C.rule } };
  cell.border = { top: s, bottom: s, left: s, right: s };
}

function makeValidator(listRef) {
  return function applyValidation(cell, spec) {
    if (spec.list) {
      cell.dataValidation = {
        type: "list", allowBlank: true, formulae: [listRef[spec.list]],
        showErrorMessage: false, // a pick list, but free text is welcome
      };
    } else if (spec.type === "date") {
      cell.numFmt = "mm/dd/yyyy";
      cell.dataValidation = { type: "date", operator: "greaterThan", allowBlank: true, formulae: [new Date(1900, 0, 1)],
        showErrorMessage: true, errorStyle: "warning", error: "Please enter a date (MM/DD/YYYY)." };
    } else if (spec.type === "number") {
      cell.dataValidation = { type: "decimal", operator: "greaterThanOrEqual", allowBlank: true, formulae: [0],
        showErrorMessage: true, errorStyle: "warning", error: "Please enter a number." };
    } else if (spec.type === "email") {
      cell.dataValidation = { type: "custom", allowBlank: true, formulae: [`ISNUMBER(FIND("@",${cell.address}))`],
        showErrorMessage: true, errorStyle: "warning", error: "This doesn't look like an email address." };
    }
  };
}

function titleBlock(ws, title, subtitle, lastCol) {
  ws.mergeCells(1, 1, 1, lastCol);
  const t = ws.getCell(1, 1);
  t.value = title; font(t, { size: 14, bold: true });
  ws.getRow(1).height = 24;
  ws.mergeCells(2, 1, 2, lastCol);
  const s = ws.getCell(2, 1);
  s.value = subtitle; font(s, { size: 9, color: { argb: C.muted } });
  s.alignment = { wrapText: true, vertical: "top" };
  ws.getRow(2).height = 30;
  const b = ws.getCell(3, 1);
  b.value = "Please don't enter patient or caregiver personal details (names, Medicaid IDs, SSNs) in this workbook.";
  font(b, { size: 8, bold: true, color: { argb: C.red } });
  for (let i = 1; i <= lastCol; i++) ws.getCell(3, i).border = { bottom: { style: "medium", color: { argb: C.orange } } };
}

// Questions: # | Question | Your answer | Notes / details. Section rows break them up.
function questions(ws, startRow, prefix, items, applyValidation) {
  let r = startRow;
  ["#", "Question", "Your answer", "Notes / details"].forEach((t, i) => {
    const c = ws.getCell(r, i + 1); c.value = t;
    font(c, { size: 9, bold: true, color: { argb: C.white } }); fill(c, C.orange); border(c);
  });
  r += 1;
  let n = 0;
  for (const q of items) {
    if (q.section) {
      if (q.prefix) { prefix = q.prefix; n = 0; }
      ws.mergeCells(r, 1, r, 4);
      const s = ws.getCell(r, 1); s.value = q.section;
      font(s, { size: 10, bold: true, color: { argb: C.orange } }); fill(s, C.sectionBg);
      ws.getRow(r).height = 20;
      r += 1; continue;
    }
    n += 1;
    const num = ws.getCell(r, 1); num.value = `${prefix}.${n}`;
    font(num, { size: 9, color: { argb: C.muted } }); border(num);
    num.alignment = { vertical: "top" };
    const a = ws.getCell(r, 2);
    const label = q.required ? `${q.q} *` : q.q;
    const labelFont = { name: FONT, size: 10, bold: !!q.required, color: { argb: q.required ? C.red : C.ink } };
    // The hint goes under the question, smaller and grey.
    a.value = q.hint
      ? { richText: [{ text: label, font: labelFont }, { text: `\n${q.hint}`, font: { name: FONT, size: 8, italic: true, color: { argb: C.muted } } }] }
      : label;
    a.font = labelFont;
    fill(a, q.required ? C.reqBg : C.exampleBg); border(a);
    a.alignment = { vertical: "top", wrapText: true };
    const v = ws.getCell(r, 3);
    font(v, { size: 10 }); fill(v, C.inputBg); border(v);
    v.alignment = { vertical: "top", wrapText: true };
    applyValidation(v, q);
    const d = ws.getCell(r, 4);
    font(d, { size: 10 }); border(d);
    d.alignment = { vertical: "top", wrapText: true };
    const len = (q.q.length + (q.hint ? q.hint.length : 0));
    ws.getRow(r).height = Math.max(30, Math.ceil(len / 60) * 14 + 6);
    r += 1;
  }
  return r;
}

// Table: header row, hint row, example row, then `rows` blank input rows.
function table(ws, startRow, { heading, columns, example, rows }, applyValidation) {
  let r = startRow;
  if (heading) { const h = ws.getCell(r, 1); h.value = heading; font(h, { size: 11, bold: true }); r += 1; }
  const headerRow = r, hintRow = r + 1, exampleRow = r + 2, first = r + 3, last = r + 2 + rows;
  columns.forEach((col, i) => {
    const c = i + 1;
    if ((ws.getColumn(c).width || 0) < (col.width || 18)) ws.getColumn(c).width = col.width || 18;
    const hc = ws.getCell(headerRow, c);
    hc.value = col.required ? `${col.header} *` : col.header;
    font(hc, { size: 9, bold: true, color: { argb: C.white } });
    fill(hc, col.required ? C.orange : "FF9CA3AF");
    hc.alignment = { wrapText: true, vertical: "middle" };
    border(hc);
    const nc = ws.getCell(hintRow, c);
    nc.value = col.hint || (col.required ? "Required" : "Optional");
    font(nc, { size: 8, italic: true, color: { argb: col.required ? C.red : C.muted } });
    nc.alignment = { wrapText: true, vertical: "top" };
    fill(nc, col.required ? C.reqBg : C.exampleBg); border(nc);
    const ec = ws.getCell(exampleRow, c);
    ec.value = example ? example[i] : null;
    font(ec, { size: 9, italic: true, color: { argb: C.muted } });
    fill(ec, C.exampleBg); border(ec);
    for (let rr = first; rr <= last; rr++) {
      const cell = ws.getCell(rr, c);
      font(cell, { size: 10 }); border(cell);
      applyValidation(cell, col);
    }
  });
  ws.getRow(headerRow).height = 30;
  ws.getRow(hintRow).height = 34;
  const lab = ws.getCell(exampleRow, columns.length + 1);
  lab.value = "<- example row, leave or overwrite"; font(lab, { size: 8, italic: true, color: { argb: C.muted } });
  return { end: last };
}

function questionSheet(book, name, title, subtitle, prefix, items, applyValidation, tab) {
  const ws = book.addWorksheet(name, tab ? { properties: { tabColor: { argb: C.orange } } } : undefined);
  ws.getColumn(1).width = 6; ws.getColumn(2).width = 60; ws.getColumn(3).width = 34; ws.getColumn(4).width = 44;
  titleBlock(ws, title, subtitle, 4);
  const end = questions(ws, 5, prefix, items, applyValidation);
  ws.views = [{ state: "frozen", ySplit: 5 }];
  return { ws, end };
}

async function generateEvvQuestionnaireWorkbook() {
  const book = new ExcelJS.Workbook();
  book.creator = "BizBuddy";
  book.created = new Date();

  // ---------- Instructions ----------
  const ins = book.addWorksheet("Instructions", { properties: { tabColor: { argb: C.orange } } });
  ins.getColumn(1).width = 4; ins.getColumn(2).width = 110;
  ins.mergeCells("A1:B1");
  ins.getCell("A1").value = "BizBuddy x Sandata EVV - Integration Questionnaire";
  font(ins.getCell("A1"), { size: 16, bold: true });
  ins.getRow(1).height = 28;
  const lines = [
    ["h", "What this workbook is for"],
    ["p", "We'd like to connect BizBuddy to Sandata so your caregivers' visits are recorded once in BizBuddy and sent to the state Electronic Visit Verification (EVV) system automatically. Your answers help us set up your account correctly and plan the work with you and Sandata."],
    ["h", "How to fill it in"],
    ["p", "1. Go through the sheets in order. Questions marked * (red) matter most for planning; please answer those first."],
    ["p", "2. Type your answer in the 'Your answer' column. Where a cell has a dropdown, pick from the list, or type your own answer if none fits."],
    ["p", "3. Use 'Notes / details' for anything extra. If you don't know an answer, write \"Not sure\" and we'll go over it together."],
    ["p", "4. The grey row under each table header is an example. You can overwrite it or leave it; we ignore it."],
    ["h", "Please don't include personal details"],
    ["p", "Don't enter patient or caregiver names, Medicaid IDs, Social Security numbers, birth dates or addresses in this workbook. We'll collect those later through a secure channel, after we've signed a Business Associate Agreement (BAA) with you."],
    ["h", "Sheets"],
    ["p", "Organization · Programs & Services · Current EVV Setup · Patients & Caregivers · Visits & Corrections · Payroll, Billing & Privacy · Branches & Contacts"],
    ["h", "When you're done"],
    ["p", "Save the file and send it back to your BizBuddy contact. We'll schedule a call to review your answers and share a setup plan and timeline."],
  ];
  let ir = 3;
  for (const [k, t] of lines) {
    const c = ins.getCell(ir, 2); c.value = t;
    if (k === "h") { font(c, { size: 11, bold: true, color: { argb: C.orange } }); ins.getRow(ir).height = 22; }
    else { font(c, { size: 10 }); c.alignment = { wrapText: true }; ins.getRow(ir).height = t.length > 110 ? 30 : 16; }
    ir += 1;
  }

  // ---------- Hidden Lists ----------
  const listRef = {};
  const lists = book.addWorksheet("Lists", { state: "veryHidden" });
  Object.entries(LISTS).forEach(([name, vals], i) => {
    const col = i + 1;
    lists.getCell(1, col).value = name;
    vals.forEach((v, j) => { lists.getCell(j + 2, col).value = v; });
    const letter = lists.getColumn(col).letter;
    listRef[name] = `Lists!$${letter}$2:$${letter}$${vals.length + 1}`;
  });
  const v = makeValidator(listRef);

  // ---------- 1. Organization ----------
  questionSheet(book, "Organization", "1. Your organization",
    "Who you are and where you provide services.", "1", [
      { q: "Legal business name", required: true },
      { q: "\"Doing business as\" names, if any" },
      { q: "State where you provide services", required: true, list: "State", hint: "If more than one, list them in the notes and tell us which to start with." },
      { q: "National Provider Identifier (NPI)", required: true },
      { q: "Medicaid (e.g., Medi-Cal) provider number(s)", required: true },
      { q: "Do you have several locations or branches billing under different provider numbers?", list: "YesNo", hint: "If yes, list them on the Branches & Contacts sheet." },
      { q: "About how many caregivers do you have?", type: "number" },
      { q: "About how many patients (clients) do you serve?", type: "number" },
    ], v, true);

  // ---------- 2. Programs & Services ----------
  const ps = questionSheet(book, "Programs & Services", "2. Programs and services",
    "Which programs pay for the services that need EVV, and how you bill them.", "2", [
      { q: "Main program that pays for the services needing EVV", required: true, list: "Program", hint: "List every other program in the notes (for managed care, which plans)." },
      { q: "Main service you provide", required: true, list: "Service", hint: "List all services, with their codes, in the table below." },
      { q: "Are services authorized in units or hours per week/month?", list: "YesNo" },
      { q: "Should BizBuddy warn you when a visit goes beyond an authorization?", list: "YesNo" },
      { q: "How do you bill units today?", list: "Unit" },
      { q: "What rounding rule do you use?", list: "Rounding" },
    ], v, true);
  table(ps.ws, ps.end + 2, {
    heading: "Services you bill (one row per service / code)",
    columns: [
      { header: "Program / payer", required: true, list: "Program" },
      { header: "Service", required: true, list: "Service" },
      { header: "HCPCS code", required: true, hint: "Required. e.g. T1019" },
      { header: "Modifiers", hint: "e.g. U1, TT" },
      { header: "Billing unit", list: "Unit" },
      { header: "Authorization needed?", list: "YesNo" },
      { header: "Notes" },
    ],
    example: ["Medi-Cal fee-for-service", "Personal care", "T1019", "", "15-minute unit", "Yes", ""],
    rows: 25,
  }, v);

  // ---------- 3. Current EVV Setup ----------
  questionSheet(book, "Current EVV Setup", "3. Your current EVV setup",
    "How you record visits today and where you are with Sandata.", "3", [
      { q: "Do you already have a Sandata (e.g., CalEVV) account?", required: true, list: "YesNo" },
      { q: "Your Sandata Provider / Agency ID" },
      { q: "How do caregivers record visits today?", required: true, list: "CurrentEvv" },
      { q: "Where are you with registering an Alternate EVV system with the state / Sandata?", required: true, list: "AltEvvStage" },
      { q: "Do you have Sandata's Alternate EVV technical specification?", list: "YesNo" },
      { q: "Do you have Sandata test (sandbox) access?", list: "YesNo" },
      { q: "Your contact at Sandata or the state EVV program", hint: "Name and email, if you have one." },
      { q: "Any compliance deadline?", type: "date", hint: "MM/DD/YYYY" },
      { q: "Target go-live date", type: "date", hint: "MM/DD/YYYY" },
    ], v, true);

  // ---------- 4 + 5. Patients & Caregivers ----------
  questionSheet(book, "Patients & Caregivers", "4-5. Patients and caregivers",
    "How your patients receive care and how your caregivers work. Please answer in general terms only.", "4", [
      { section: "Patients (clients)", prefix: "4" },
      { q: "Do any patients receive services at more than one address (e.g., a family member's home or a day program)?", list: "YesNo" },
      { q: "Do caregivers provide services in the community (errands, appointments)?", list: "YesNo", hint: "If yes, how should those visits be recorded?" },
      { q: "Do all patients have a Medicaid ID?", list: "YesNo" },
      { q: "Do some patients receive both Medicaid and private-pay services?", list: "YesNo" },
      { q: "Do patients or their representatives need to confirm or sign for visits?", list: "YesNo" },
      { q: "Do any patients have more than one caregiver at the same time?", list: "YesNo" },
      { section: "Caregivers", prefix: "5" },
      { q: "Do caregivers use their own phones, agency phones, or both?", required: true, list: "Phones" },
      { q: "Does your state or Sandata require a specific caregiver identifier (e.g., SSN or a state-issued ID)?", list: "YesNo", hint: "Tell us which one in the notes. Don't enter anyone's number." },
      { q: "Do caregivers ever work in areas with weak or no cell service?", list: "YesNo" },
      { q: "Which languages should the app support for your caregivers?" },
      { q: "Do you have live-in caregivers or 24-hour shifts?", list: "YesNo" },
    ], v, true);

  // ---------- 6. Visits & Corrections ----------
  const vc = questionSheet(book, "Visits & Corrections", "6. How visits happen",
    "A typical caregiver day, and how visits are corrected today.", "6", [
      { q: "Describe a typical caregiver day: one patient, or several visits in a day?", required: true },
      { q: "Do caregivers travel directly between patients?", list: "YesNo" },
      { q: "Is travel time between patients paid?", list: "YesNo" },
      { q: "Do visits ever cross midnight?", list: "YesNo" },
      { q: "What happens today when a caregiver forgets to check in or out, or the location doesn't match the patient's address?" },
      { q: "Who may correct a visit?", required: true, list: "Corrector" },
      { q: "How quickly do visit exceptions need to be fixed before billing?", hint: "e.g. within 2 days, before the end of the week" },
    ], v, true);
  table(vc.ws, vc.end + 2, {
    heading: "Reasons you use today when a visit is corrected",
    columns: [
      { header: "Reason", required: true, hint: "Required. e.g. Forgot to check in" },
      { header: "Code (if any)", hint: "Your or the state's code" },
      { header: "Needs a note?", list: "YesNo" },
      { header: "Notes" },
    ],
    example: ["Phone not available", "", "Yes", ""],
    rows: 20,
  }, v);

  // ---------- 7 + 8 + 9. Payroll, Billing & Privacy ----------
  questionSheet(book, "Payroll, Billing & Privacy", "7-9. Payroll, billing, privacy and your data",
    "How you pay and bill today, your privacy contacts, and moving your data.", "7", [
      { section: "Payroll and billing", prefix: "7" },
      { q: "Which payroll system do you use today?" },
      { q: "How often do you pay caregivers?", list: "PayFrequency" },
      { q: "What should BizBuddy handle?", required: true, list: "Scope" },
      { q: "How do you submit claims today?", list: "Claims", hint: "Name the clearinghouse or billing software in the notes." },
      { q: "Should paid hours and billed visits come from the same approved record?", list: "YesNo" },
      { section: "Privacy, security and records", prefix: "8" },
      { q: "Who is your HIPAA privacy / security contact?", required: true, hint: "Also list them on the Branches & Contacts sheet." },
      { q: "Business Associate Agreement (BAA): do you have your own template?", required: true, list: "BaaTemplate" },
      { q: "How long must you keep visit records?", hint: "By your state, payer or policy, e.g. 10 years" },
      { q: "Who in your organization should see patient information in BizBuddy?", hint: "e.g. office staff, supervisors, caregivers for their own patients only" },
      { q: "Any audit or reporting requirements from your payers or the state?" },
      { section: "Moving your data", prefix: "9" },
      { q: "Can you export your current patients, caregivers and schedules?", list: "YesNo" },
      { q: "In what format?", list: "DataFormat" },
      { q: "Do you need past visit history brought into BizBuddy?", list: "YesNo" },
    ], v, true);

  // ---------- 10. Branches & Contacts ----------
  const bc = book.addWorksheet("Branches & Contacts", { properties: { tabColor: { argb: C.orange } } });
  [26, 18, 24, 18, 30, 30].forEach((w, i) => { bc.getColumn(i + 1).width = w; });
  titleBlock(bc, "10. Branches and contacts", "Your locations (if more than one) and the people we'll work with.", 6);
  const br = table(bc, 5, {
    heading: "Branches / locations (only if you bill under more than one provider number)",
    columns: [
      { header: "Branch name" },
      { header: "NPI" },
      { header: "Medicaid provider number" },
      { header: "State", list: "State" },
      { header: "City" },
      { header: "Notes" },
    ],
    example: ["San Jose office", "1234567890", "", "California", "San Jose", ""],
    rows: 10,
  }, v);
  table(bc, br.end + 3, {
    heading: "Contacts",
    columns: [
      { header: "Name", required: true },
      { header: "Role", required: true, list: "ContactRole" },
      { header: "Email", required: true, type: "email" },
      { header: "Phone" },
      { header: "Best days / times for a call" },
      { header: "Notes" },
    ],
    example: ["Jane Smith", "Project lead", "jane.smith@youragency.com", "(555) 123-4567", "Tue/Thu mornings", ""],
    rows: 8,
  }, v);

  book.worksheets.forEach((ws) => {
    if (ws.name === "Lists") return;
    ws.pageSetup = { orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0, paperSize: 1 };
  });

  return Buffer.from(await book.xlsx.writeBuffer());
}

module.exports = { generateEvvQuestionnaireWorkbook };
