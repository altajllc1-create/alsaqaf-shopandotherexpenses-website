// Excel and PDF exports for reports, history, the import review and the tax center.
import { download, fmtShort, money } from "./lib.js";

const MONEY_FMT = '"$"#,##0.00;[Red]-"$"#,##0.00';
const safe = s => s.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "");

/** sheets: [{ name, title?, columns: [{ label, key, money?, width? }], rows: [obj], totals?: obj }] */
export async function excelTables(filename, sheets) {
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  for (const s of sheets) {
    const ws = wb.addWorksheet(s.name.replace(/[\\/*?:[\]]/g, " ").slice(0, 31));
    let start = 1;
    if (s.title) { ws.addRow([s.title]).font = { bold: true, size: 13 }; ws.addRow([]); start = 3; }
    const head = ws.addRow(s.columns.map(c => c.label));
    head.font = { bold: true };
    head.eachCell(c => { c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFD9EAD3" } }; });
    for (const r of s.rows) ws.addRow(s.columns.map(c => (c.money ? (r[c.key] === null || r[c.key] === undefined || r[c.key] === "" ? null : Number(r[c.key])) : r[c.key] ?? "")));
    if (s.totals) ws.addRow(s.columns.map(c => (c.money ? Number(s.totals[c.key] || 0) : s.totals[c.key] ?? ""))).font = { bold: true };
    s.columns.forEach((c, i) => { const col = ws.getColumn(i + 1); col.width = c.width || (c.money ? 14 : 18); if (c.money) col.numFmt = MONEY_FMT; });
    ws.views = [{ state: "frozen", ySplit: start }];
  }
  download(filename, new Blob([await wb.xlsx.writeBuffer()], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
}

export async function pdfTable(filename, { title, sub, columns, rows, totals, landscape = true }) {
  const { jsPDF } = await import("jspdf");
  const { default: autoTable } = await import("jspdf-autotable");
  const doc = new jsPDF({ unit: "pt", format: "letter", orientation: landscape ? "landscape" : "portrait" });
  doc.setFont("helvetica", "bold"); doc.setFontSize(14); doc.text(title, 36, 40);
  doc.setFont("helvetica", "normal"); doc.setFontSize(9); if (sub) doc.text(sub, 36, 56);
  const fmt = (c, v) => (c.money ? (v === null || v === undefined || v === "" ? "" : money(Number(v))) : String(v ?? ""));
  autoTable(doc, {
    startY: 66, margin: { left: 36, right: 36 }, styles: { fontSize: 7, cellPadding: 2 }, headStyles: { fillColor: [106, 168, 79] },
    head: [columns.map(c => c.label)], body: rows.map(r => columns.map(c => fmt(c, r[c.key]))),
    foot: totals ? [columns.map(c => fmt(c, totals[c.key]))] : undefined,
    columnStyles: Object.fromEntries(columns.map((c, i) => [i, c.money ? { halign: "right" } : {}]))
  });
  doc.setFontSize(7);
  doc.text(`Printed ${new Date().toLocaleString()}`, 36, doc.internal.pageSize.getHeight() - 20);
  download(filename, doc.output("blob"));
}

export const PAYMENT_COLUMNS = [
  { label: "Week", key: "week" }, { label: "Pay date", key: "pay_date" }, { label: "Company", key: "company" }, { label: "Truck#", key: "truck" },
  { label: "Driver", key: "driver" }, { label: "Blocks / Loads", key: "blocks" }, { label: "Load Pay", key: "load_pay", money: true },
  { label: "Rate", key: "pct" }, { label: "%", key: "pct_amount", money: true }, { label: "Fuel", key: "fuel", money: true },
  { label: "Deduction", key: "deduction", money: true }, { label: "Credit", key: "credit", money: true }, { label: "Tolls", key: "tolls", money: true },
  { label: "Driver Payed", key: "driver_payment", money: true }, { label: "Total", key: "total", money: true }, { label: "Net", key: "net", money: true },
  { label: "Driver Payment", key: "paid_amount", money: true }, { label: "Status", key: "status" }, { label: "Date Paid", key: "paid_date" },
  { label: "Paid by", key: "method" }, { label: "Note", key: "notes", width: 40 }, { label: "Source", key: "source" }
];

export async function exportImportReview({ batch, rows, cmap, dmap, rec, companies, drivers }) {
  const coName = id => companies.find(c => c.id === id)?.name || "";
  const lines = rows.filter(r => r.kind === "line");
  const v = (r, k) => r.v?.[k] ?? null;
  await excelTables(`import-review-${batch.created_at.slice(0, 10)}.xlsx`, [
    { name: "Reconciliation", title: `Reconciliation · ${batch.source_name}`, columns: [
      { label: "Company", key: "company" }, { label: "Year", key: "yr" }, { label: "Records in original", key: "source_rows" },
      { label: "Load Pay (original)", key: "source_load_pay", money: true }, { label: "Driver Payment (original)", key: "source_paid", money: true },
      { label: "Approved", key: "approved_rows" }, { label: "Driver Payment approved", key: "approved_paid", money: true },
      { label: "Left out", key: "excluded_rows" }, { label: "Driver Payment left out", key: "excluded_paid", money: true }, { label: "Pending", key: "pending_rows" },
      { label: "In website", key: "imported_rows" }, { label: "Driver Payment in website", key: "imported_paid", money: true }], rows: rec },
    { name: "All records", columns: [
      { label: "Section", key: "block" }, { label: "Page:row", key: "source_ref" }, { label: "Heading", key: "week_label" }, { label: "Week starts", key: "week_start" },
      { label: "Week found by", key: "week_basis" }, { label: "Company (written)", key: "source_company" }, { label: "Truck#", key: "source_truck" },
      { label: "Driver (written)", key: "source_name" }, { label: "Blocks", key: "blocks" }, { label: "Load Pay", key: "load_pay", money: true },
      { label: "%", key: "pct_amount", money: true }, { label: "Fuel", key: "fuel", money: true }, { label: "Deduction", key: "deduction", money: true },
      { label: "Credit", key: "credit", money: true }, { label: "Tolls", key: "tolls", money: true }, { label: "Driver Payed", key: "driver_payed", money: true },
      { label: "Total (sheet)", key: "total", money: true }, { label: "Net (sheet)", key: "net", money: true }, { label: "Driver Payment", key: "paid", money: true },
      { label: "Status (written)", key: "status" }, { label: "Note", key: "note", width: 40 }, { label: "Flags", key: "flags", width: 40 },
      { label: "Decision", key: "decision" }, { label: "Reason", key: "decision_note" }, { label: "In website", key: "imported" }],
      rows: lines.map(r => ({ ...r, blocks: v(r, "blocks"), load_pay: v(r, "load_pay"), pct_amount: v(r, "pct_amount"), fuel: v(r, "fuel"),
        deduction: v(r, "deduction"), credit: v(r, "credit"), tolls: v(r, "tolls"), driver_payed: v(r, "driver_payed"), total: v(r, "total"),
        net: v(r, "net"), paid: v(r, "paid"), status: v(r, "status"), note: v(r, "note"), flags: r.flags.join(", "), imported: r.line_id ? "Yes" : "" })) },
    { name: "Week totals", columns: [{ label: "Section", key: "block" }, { label: "Week starts", key: "week_start" }, { label: "Sheet Load Pay", key: "sl", money: true },
      { label: "Lines Load Pay", key: "ll", money: true }, { label: "Sheet Driver Payment", key: "sp", money: true }, { label: "Lines Driver Payment", key: "lp", money: true },
      { label: "Differences", key: "diff", width: 60 }],
      rows: rows.filter(r => r.kind === "week_total").map(r => ({ block: r.block, week_start: r.week_start, sl: r.v.sheet?.load_pay, ll: r.v.lines_sum?.load_pay,
        sp: r.v.sheet?.paid, lp: r.v.lines_sum?.paid, diff: Object.entries(r.v.differences || {}).map(([k, x]) => `${k} ${x}`).join("; ") })) },
    { name: "Companies", columns: [{ label: "Written", key: "source_company" }, { label: "Website company", key: "target" }, { label: "Confirmed", key: "confirmed" }, { label: "Why", key: "suggestion", width: 60 }],
      rows: cmap.map(m => ({ ...m, target: coName(m.company_id) || m.new_name, confirmed: m.confirmed ? "Yes" : "No" })) },
    { name: "Drivers", columns: [{ label: "Company (written)", key: "source_company" }, { label: "Name (written)", key: "source_name" }, { label: "Website driver", key: "target" },
      { label: "Truck#", key: "new_truck" }, { label: "Confirmed", key: "confirmed" }, { label: "Notes", key: "suggestion", width: 60 }],
      rows: dmap.map(m => ({ ...m, target: drivers.find(d => d.id === m.driver_id)?.name || m.new_name, confirmed: m.confirmed ? "Yes" : "No" })) },
    { name: "Findings", columns: [{ label: "Finding", key: "f", width: 120 }], rows: (batch.summary?.findings || []).map(f => ({ f })) }
  ]);
}

export const fileName = (base, ext) => `${safe(base)}.${ext}`;
export { fmtShort };
