// Excel (.xlsx) and PDF exports. Loaded only when someone exports, so the site stays fast.
// Exports are always written in English (PDF fonts have no Arabic glyphs; spreadsheets get shared with accountants).
import { centsToNumber, download, fmtDate, money, today } from "./lib.js";
import { makeT } from "./i18n.js";
import { catText } from "./ExpenseDetail.jsx";

const BRAND = "ALSAQQAF LOGISTICS LLC";
const MONEY_FMT = '"$"#,##0.00;[Red]-"$"#,##0.00';
const NAVY = [77, 107, 82]; // the site green
const NAVY_ARGB = "FF4D6B52";
const LIGHT_ARGB = "FFE8EFE7";
const en = makeT("en");

const fileName = (title, ext) => `${title.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "").toLowerCase()}-${today()}.${ext}`;

const detailColumns = [
  { head: "Date", width: 13, get: x => fmtDate(x.expense_date, "en", { month: "2-digit", day: "2-digit", year: "numeric" }) },
  { head: "Expense #", width: 13, get: x => x.number },
  { head: "Truck", width: 9, get: x => x.unit_number || "—" },
  { head: "Shop / vendor", width: 24, get: x => x.vendor_name || "" },
  { head: "Category", width: 16, get: x => catText(x.category_names) },
  { head: "Description", width: 40, get: x => x.description },
  { head: "Notes", width: 30, get: x => x.notes || "" },
  { head: "Receipts", width: 9, get: x => Number(x.attachment_count) || 0 },
  { head: "Status", width: 14, get: x => PAY_TEXT[x.pay_status] || "" },
  { head: "Due date", width: 13, get: x => (x.due_date ? fmtDate(x.due_date, "en", { month: "2-digit", day: "2-digit", year: "numeric" }) : "") },
  { head: "Amount", width: 14, money: x => x.total_minor },
  { head: "Paid", width: 14, money: x => x.paid_minor },
  { head: "Remaining", width: 14, money: x => x.open_minor }
].map(c => (c.money ? { ...c, get: x => centsToNumber(c.money(x) || 0) } : c));
const PAY_TEXT = { paid: "Paid", partial: "Partially paid", unpaid: "Unpaid" };
const colTotal = (rows, c) => rows.reduce((s, x) => s + BigInt(c.money(x) || 0), 0n).toString();

// ------------------------------------------------------------- Excel

async function workbook() {
  const { default: ExcelJS } = await import("exceljs");
  const wb = new ExcelJS.Workbook();
  wb.creator = BRAND;
  wb.created = new Date();
  return wb;
}

const thin = { style: "thin", color: { argb: "FFC9D1DC" } };
const box = { top: thin, left: thin, bottom: thin, right: thin };

function titleRows(ws, n, title, scope) {
  const a = ws.addRow([BRAND]);
  ws.mergeCells(a.number, 1, a.number, n);
  a.font = { bold: true, size: 14, color: { argb: NAVY_ARGB } };
  const b = ws.addRow([title]);
  ws.mergeCells(b.number, 1, b.number, n);
  b.font = { bold: true, size: 12 };
  const c = ws.addRow([`${scope}  ·  Exported ${fmtDate(today(), "en")}`]);
  ws.mergeCells(c.number, 1, c.number, n);
  c.font = { size: 10, color: { argb: "FF5B6576" } };
  ws.addRow([]);
}

function headRow(ws, labels) {
  const r = ws.addRow(labels);
  r.eachCell(cell => {
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: NAVY_ARGB } };
    cell.font = { bold: true, color: { argb: "FFFFFFFF" } };
    cell.border = box;
    cell.alignment = { vertical: "middle", wrapText: true };
  });
  r.height = 20;
  return r;
}

function addDetailSheet(wb, name, rows, title, scope) {
  const ws = wb.addWorksheet(name);
  ws.columns = detailColumns.map(c => ({ width: c.width }));
  titleRows(ws, detailColumns.length, title, scope);
  const head = headRow(ws, detailColumns.map(c => c.head));
  ws.views = [{ state: "frozen", ySplit: head.number }];
  for (const x of rows) {
    const r = ws.addRow(detailColumns.map(c => c.get(x)));
    detailColumns.forEach((c, i) => {
      const cell = r.getCell(i + 1);
      cell.border = box;
      cell.alignment = { vertical: "top", wrapText: c.width >= 24 };
      if (c.money) cell.numFmt = MONEY_FMT;
    });
  }
  const tr = ws.addRow(detailColumns.map((c, i) => (i === 0 ? `Total · ${rows.length} expense${rows.length === 1 ? "" : "s"}` : c.money ? centsToNumber(colTotal(rows, c)) : "")));
  tr.font = { bold: true };
  tr.eachCell({ includeEmpty: true }, (cell, i) => {
    if (i > detailColumns.length) return;
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: LIGHT_ARGB } };
    cell.border = box;
    if (detailColumns[i - 1]?.money) cell.numFmt = MONEY_FMT;
  });
  ws.mergeCells(tr.number, 1, tr.number, 3);
  ws.autoFilter = { from: { row: head.number, column: 1 }, to: { row: head.number, column: detailColumns.length } };
  ws.pageSetup = { orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0, paperSize: 1 };
  return ws;
}

async function saveWorkbook(wb, name) {
  const buf = await wb.xlsx.writeBuffer();
  download(name, new Blob([buf], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
}

// ------------------------------------------------------------- PDF

async function pdfDoc() {
  const [{ jsPDF }, { default: autoTable }] = await Promise.all([import("jspdf"), import("jspdf-autotable")]);
  const doc = new jsPDF({ orientation: "landscape", unit: "pt", format: "letter" });
  return { doc, autoTable };
}

async function logoData() {
  try {
    const res = await fetch("/logo.jpg");
    if (!res.ok) return null;
    const blob = await res.blob();
    return await new Promise(resolve => {
      const r = new FileReader();
      r.onload = () => resolve(r.result);
      r.onerror = () => resolve(null);
      r.readAsDataURL(blob);
    });
  } catch {
    return null;
  }
}

async function pdfHeader(doc, title, scope) {
  const logo = await logoData();
  let x = 40;
  if (logo) {
    try {
      doc.addImage(logo, "JPEG", 40, 28, 40, 40);
      x = 90;
    } catch { /* keep going without the logo */ }
  }
  doc.setTextColor(...NAVY);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(15);
  doc.text(BRAND, x, 44);
  doc.setFontSize(12);
  doc.setTextColor(30, 30, 30);
  doc.text(title, x, 61);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(9);
  doc.setTextColor(90, 101, 118);
  doc.text(`${scope}  ·  Exported ${fmtDate(today(), "en")}`, x, 75);
  return 92;
}

function pdfFooters(doc) {
  const n = doc.getNumberOfPages();
  for (let i = 1; i <= n; i++) {
    doc.setPage(i);
    doc.setFontSize(8);
    doc.setTextColor(120);
    const w = doc.internal.pageSize.getWidth();
    const h = doc.internal.pageSize.getHeight();
    doc.text(`${BRAND} · Truck expenses`, 40, h - 20);
    doc.text(`Page ${i} of ${n}`, w - 40, h - 20, { align: "right" });
  }
}

const tableStyle = {
  styles: { fontSize: 8.5, cellPadding: 4, lineColor: [215, 221, 230], lineWidth: 0.5, overflow: "linebreak" },
  headStyles: { fillColor: NAVY, textColor: 255, fontStyle: "bold" },
  footStyles: { fillColor: [232, 239, 231], textColor: 20, fontStyle: "bold" },
  alternateRowStyles: { fillColor: [250, 250, 246] },
  margin: { left: 40, right: 40, bottom: 40 }
};

function pdfDetail(doc, autoTable, rows, startY) {
  const cols = detailColumns.filter(c => !["Expense #", "Notes"].includes(c.head));
  const widths = { Date: 54, Truck: 38, "Shop / vendor": 88, Category: 66, Receipts: 40, Status: 62, "Due date": 54, Amount: 62, Paid: 62, Remaining: 62 };
  autoTable(doc, {
    ...tableStyle,
    startY,
    head: [cols.map(c => c.head)],
    body: rows.map(x => cols.map(c => (c.money ? money(c.money(x) || 0, "en") : c.head === "Receipts" ? (Number(x.attachment_count) ? String(x.attachment_count) : "—") : String(c.get(x) ?? "")))),
    showFoot: "lastPage",
    foot: [cols.map((c, i) => (i === 0 ? `Total · ${rows.length}` : c.money ? money(colTotal(rows, c), "en") : ""))],
    columnStyles: Object.fromEntries(cols.map((c, i) => [i, { ...(widths[c.head] ? { cellWidth: widths[c.head] } : {}), ...(c.money ? { halign: "right" } : c.head === "Receipts" ? { halign: "center" } : {}) }])),
    didParseCell: d => { if (cols[d.column.index]?.money) d.cell.styles.halign = "right"; }
  });
}

// ------------------------------------------------------------- public

/** The expense list as shown (current filters). */
export async function exportExpenseList(kind, { rows, filters, title }) {
  const name = `${BRAND} ${title}`;
  if (kind === "xlsx") {
    const wb = await workbook();
    addDetailSheet(wb, "Expenses", rows, title, filters);
    return saveWorkbook(wb, fileName(`truck-expenses ${title === en("expenses") ? "" : title}`, "xlsx"));
  }
  const { doc, autoTable } = await pdfDoc();
  const y = await pdfHeader(doc, title, filters);
  pdfDetail(doc, autoTable, rows, y);
  pdfFooters(doc);
  doc.setProperties({ title: name });
  doc.save(fileName(`truck-expenses ${title === en("expenses") ? "" : title}`, "pdf"));
}

/** A grouped report (by week / month / year / truck / shop / category) plus the expenses behind it. */
export async function exportReport(kind, { title, scope, groupName, groups, total_minor, detail }) {
  const count = groups.reduce((s, g) => s + g.count, 0);
  if (kind === "xlsx") {
    const wb = await workbook();
    const ws = wb.addWorksheet("Summary");
    ws.columns = [{ width: 34 }, { width: 12 }, { width: 16 }, { width: 10 }];
    titleRows(ws, 4, title, scope);
    headRow(ws, [groupName, "Expenses", "Total", "Share"]);
    for (const g of groups) {
      const r = ws.addRow([g.label, g.count, centsToNumber(g.total_minor), g.share / 100]);
      r.eachCell(c => (c.border = box));
      r.getCell(3).numFmt = MONEY_FMT;
      r.getCell(4).numFmt = "0.0%";
    }
    const tr = ws.addRow(["Total", groupName === "Category" ? "" : count, centsToNumber(total_minor), 1]);
    tr.font = { bold: true };
    tr.eachCell(c => { c.border = box; c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: LIGHT_ARGB } }; });
    tr.getCell(3).numFmt = MONEY_FMT;
    tr.getCell(4).numFmt = "0%";
    ws.pageSetup = { orientation: "portrait", fitToPage: true, fitToWidth: 1, fitToHeight: 0, paperSize: 1 };
    addDetailSheet(wb, "Expenses", detail, "Expenses in this report", scope);
    return saveWorkbook(wb, fileName(title, "xlsx"));
  }
  const { doc, autoTable } = await pdfDoc();
  const y = await pdfHeader(doc, title, scope);
  autoTable(doc, {
    ...tableStyle,
    startY: y,
    tableWidth: 460,
    head: [[groupName, "Expenses", "Total", "Share"]],
    body: groups.map(g => [g.label, String(g.count), money(g.total_minor, "en"), `${g.share}%`]),
    foot: [["Total", groupName === "Category" ? "" : String(count), money(total_minor, "en"), "100%"]],
    columnStyles: { 1: { halign: "right", cellWidth: 60 }, 2: { halign: "right", cellWidth: 90 }, 3: { halign: "right", cellWidth: 50 } },
    didParseCell: d => { if (d.column.index > 0) d.cell.styles.halign = "right"; }
  });
  if (detail.length) {
    doc.addPage();
    doc.setFont("helvetica", "bold");
    doc.setFontSize(12);
    doc.setTextColor(30, 30, 30);
    doc.text(`Expenses in this report (${detail.length})`, 40, 44);
    pdfDetail(doc, autoTable, detail, 56);
  }
  pdfFooters(doc);
  doc.setProperties({ title: `${BRAND} ${title}` });
  doc.save(fileName(title, "pdf"));
}
