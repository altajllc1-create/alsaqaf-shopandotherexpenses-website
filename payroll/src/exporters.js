// Excel and PDF reports for a weekly sheet. The libraries load only when someone exports.
import { computeLine, download, fmtShort, fmtWeek, money, pctLabel, statusInfo, sumRows } from "./lib.js";

const BRAND = "ALSAQQAF LOGISTICS LLC";
const GREEN = "FF6AA84F";
const GREEN_LIGHT = "FFD9EAD3";
const YELLOW = "FFFFF2CC";

/**
 * groups: [{ company, lines }] (already filtered and sorted)
 * columns: the visible sheet columns
 */
function cellValue(col, line, c) {
  switch (col.kind) {
    case "text": case "notes": return line[col.key] || "";
    case "date": return line[col.key] ? fmtShort(line[col.key]) : "";
    case "status": return statusInfo(line.status)[1];
    case "pct": return `${+Number(line.pct).toFixed(3)}%`;
    case "count": return c.blocks || "";
    default: return c[col.key] || null; // leave empty amounts blank
  }
}
const headerLabel = (col, lines, defaultPct) => (col.key === "pct_amount" ? pctLabel(lines, defaultPct) : col.label);
const isMoney = col => ["money", "calc"].includes(col.kind);

function totalsFor(lines, formulas) {
  return sumRows(lines.map(l => computeLine(l, formulas)));
}

function fileBase(week, company) {
  const part = company ? `-${company.name.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "")}` : "";
  return `driver-payments-${week.week_start}${part}`;
}

// ------------------------------------------------------------- Excel

function addWeekSheet(wb, { week, groups, columns, defaultPct, title }) {
  const ws = wb.addWorksheet(fmtWeek(week.week_start).replace(/[–,]/g, " ").replace(/\s+/g, " ").slice(0, 31));
  const n = columns.length;
  ws.columns = columns.map(c => ({ width: c.kind === "notes" ? 32 : c.key === "driver_name" ? 24 : c.kind === "text" ? 11 : c.kind === "status" ? 15 : 14 }));
  ws.views = [{ state: "frozen", ySplit: 3, xSplit: 2 }];

  const t = ws.addRow([title || BRAND]);
  ws.mergeCells(t.number, 1, t.number, n);
  t.font = { bold: true, size: 15 };
  const w = ws.addRow([`Weekly Driver Payments · ${fmtWeek(week.week_start)}`]);
  ws.mergeCells(w.number, 1, w.number, n);
  w.font = { size: 11, color: { argb: "FF555555" } };
  ws.addRow([]);

  const border = { style: "thin", color: { argb: "FFB7B7B7" } };
  const box = { top: border, left: border, bottom: border, right: border };
  const all = [];

  for (const { company, lines } of groups) {
    const h = ws.addRow([company.name]);
    ws.mergeCells(h.number, 1, h.number, n);
    h.height = 20;
    h.getCell(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: GREEN } };
    h.getCell(1).font = { bold: true, color: { argb: "FFFFFFFF" }, size: 12 };

    const head = ws.addRow(columns.map(c => headerLabel(c, lines, defaultPct)));
    head.eachCell(cell => {
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: GREEN_LIGHT } };
      cell.font = { bold: true, size: 10 };
      cell.border = box;
      cell.alignment = { vertical: "middle", horizontal: "center", wrapText: true };
    });

    for (const line of lines) {
      const c = computeLine(line, week.formulas);
      all.push(c);
      const r = ws.addRow(columns.map(col => cellValue(col, line, c)));
      columns.forEach((col, i) => {
        const cell = r.getCell(i + 1);
        cell.border = box;
        if (isMoney(col)) cell.numFmt = '"$"#,##0.00;[Red]-"$"#,##0.00';
        if (col.kind === "text") cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: YELLOW } };
        if (col.kind === "status") {
          const tone = statusInfo(line.status)[2];
          cell.font = { bold: true, color: { argb: tone === "green" ? "FF2E7D32" : tone === "red" ? "FFC62828" : "FF9A6700" } };
        }
        if (col.key === "owed" && c.owed > 0) cell.font = { color: { argb: "FFC62828" } };
      });
    }

    const tot = totalsFor(lines, week.formulas);
    const tr = ws.addRow(columns.map((col, i) => (i === 0 ? `${company.name} total` : isMoney(col) ? tot[col.key] : col.kind === "count" ? tot.blocks || "" : "")));
    tr.font = { bold: true };
    tr.eachCell({ includeEmpty: true }, (cell, i) => {
      cell.border = box;
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF3F3F3" } };
      if (isMoney(columns[i - 1] || {})) cell.numFmt = '"$"#,##0.00;[Red]-"$"#,##0.00';
    });
    ws.mergeCells(tr.number, 1, tr.number, 2);
    ws.addRow([]);
  }

  if (groups.length > 1) {
    const g = sumRows(all);
    const gr = ws.addRow(columns.map((col, i) => (i === 0 ? "GRAND TOTAL" : isMoney(col) || col.kind === "count" ? g[col.key] : "")));
    gr.font = { bold: true, color: { argb: "FFFFFFFF" } };
    gr.eachCell({ includeEmpty: true }, (cell, i) => {
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF38761D" } };
      cell.border = box;
      if (isMoney(columns[i - 1] || {})) cell.numFmt = '"$"#,##0.00;-"$"#,##0.00';
    });
    ws.mergeCells(gr.number, 1, gr.number, 2);
  }
  ws.pageSetup = { orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0, paperSize: 1 };
  return ws;
}

export async function exportExcel(args) {
  const { default: ExcelJS } = await import("exceljs");
  const wb = new ExcelJS.Workbook();
  wb.creator = BRAND;
  addWeekSheet(wb, args);
  const buf = await wb.xlsx.writeBuffer();
  download(`${fileBase(args.week, args.company)}.xlsx`,
    new Blob([buf], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
}

/** Full backup: one sheet per week, plus companies and drivers. */
export async function exportBackup({ weeks, linesByWeek, companies, drivers, columns, defaultPct }) {
  const { default: ExcelJS } = await import("exceljs");
  const wb = new ExcelJS.Workbook();
  wb.creator = BRAND;
  const byId = Object.fromEntries(companies.map(c => [c.id, c]));

  const cs = wb.addWorksheet("Companies");
  cs.columns = [{ header: "Company", width: 34 }, { header: "Default %", width: 12 }, { header: "Active", width: 10 }];
  companies.forEach(c => cs.addRow([c.name, c.default_pct ?? "", c.active ? "Yes" : "No"]));
  const ds = wb.addWorksheet("Drivers");
  ds.columns = [{ header: "Company", width: 34 }, { header: "Truck #", width: 12 }, { header: "Driver", width: 28 }, { header: "Active", width: 10 }];
  drivers.forEach(d => ds.addRow([byId[d.company_id]?.name || "", d.truck_number || "", d.name, d.active ? "Yes" : "No"]));
  [cs, ds].forEach(s => { s.getRow(1).font = { bold: true }; });

  for (const week of [...weeks].sort((a, b) => b.week_start.localeCompare(a.week_start))) {
    const lines = linesByWeek[week.id] || [];
    const groups = [...new Set(lines.map(l => l.company_id))]
      .map(id => byId[id] || { id, name: "Company", sort: 0 })
      .sort((a, b) => (a.sort - b.sort) || a.name.localeCompare(b.name))
      .map(company => ({ company, lines: lines.filter(l => l.company_id === company.id) }));
    addWeekSheet(wb, { week, groups, columns, defaultPct });
  }
  const buf = await wb.xlsx.writeBuffer();
  download(`driver-payments-backup-${new Date().toISOString().slice(0, 10)}.xlsx`,
    new Blob([buf], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
}

// ------------------------------------------------------------- PDF

export async function exportPdf({ week, groups, columns, defaultPct, title, summary, company }) {
  const [{ jsPDF }, { default: autoTable }] = await Promise.all([import("jspdf"), import("jspdf-autotable")]);
  const doc = new jsPDF({ orientation: "landscape", unit: "pt", format: "letter" });
  const W = doc.internal.pageSize.getWidth();
  const M = 28;

  doc.setFont("helvetica", "bold");
  doc.setFontSize(15);
  doc.text(title || BRAND, M, 38);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(10);
  doc.setTextColor(90);
  doc.text(`Weekly Driver Payments · ${fmtWeek(week.week_start)}`, M, 54);
  doc.text(`Printed ${new Date().toLocaleDateString("en-US")}`, W - M, 38, { align: "right" });
  doc.setTextColor(0);

  let y = 66;
  if (summary) {
    const cards = summary.filter(Boolean);
    const cw = (W - 2 * M - (cards.length - 1) * 6) / cards.length;
    cards.forEach(([label, value], i) => {
      const x = M + i * (cw + 6);
      doc.setDrawColor(210);
      doc.roundedRect(x, y, cw, 34, 3, 3);
      doc.setFontSize(7);
      doc.setTextColor(110);
      doc.text(label.toUpperCase(), x + 6, y + 12);
      doc.setFontSize(10.5);
      doc.setTextColor(0);
      doc.setFont("helvetica", "bold");
      doc.text(value, x + 6, y + 27);
      doc.setFont("helvetica", "normal");
    });
    y += 46;
  }

  const all = [];
  const align = col => (isMoney(col) || col.kind === "count" || col.kind === "pct" ? "right" : "left");
  const fmt = (col, v, keepZero = false) => (isMoney(col) ? (v || (keepZero && v === 0) ? money(v) : "") : v === 0 ? "" : String(v ?? ""));

  for (const { company, lines } of groups) {
    const comp = lines.map(l => computeLine(l, week.formulas));
    all.push(...comp);
    const tot = sumRows(comp);
    autoTable(doc, {
      startY: y,
      margin: { left: M, right: M },
      head: [
        [{ content: company.name, colSpan: columns.length, styles: { fillColor: [106, 168, 79], textColor: 255, fontSize: 9.5, halign: "left" } }],
        columns.map(c => ({ content: headerLabel(c, lines, defaultPct), styles: { halign: align(c) } }))
      ],
      body: lines.map((l, i) => columns.map(col => {
        const v = cellValue(col, l, comp[i]);
        const cell = { content: fmt(col, v), styles: { halign: align(col) } };
        if (col.kind === "text") cell.styles.fillColor = [255, 242, 204];
        if (col.kind === "status") {
          const tone = statusInfo(l.status)[2];
          cell.styles.textColor = tone === "green" ? [46, 125, 50] : tone === "red" ? [198, 40, 40] : [154, 103, 0];
          cell.styles.fontStyle = "bold";
        }
        if (col.key === "owed" && comp[i].owed > 0) cell.styles.textColor = [198, 40, 40];
        return cell;
      })),
      foot: [columns.map((col, i) => ({
        content: i === 0 ? "Total" : isMoney(col) || col.kind === "count" ? fmt(col, tot[col.key], true) : "",
        styles: { halign: align(col) }
      }))],
      theme: "grid",
      styles: { fontSize: 6.8, cellPadding: 2.4, lineColor: [200, 200, 200], lineWidth: 0.4, overflow: "linebreak" },
      headStyles: { fillColor: [217, 234, 211], textColor: 20, fontStyle: "bold", fontSize: 6.6 },
      footStyles: { fillColor: [243, 243, 243], textColor: 20, fontStyle: "bold" },
      showFoot: "lastPage",
      columnStyles: Object.fromEntries(columns.map((c, i) => [i, c.kind === "notes" ? { cellWidth: 80 } : {}]))
    });
    y = doc.lastAutoTable.finalY + 14;
  }

  if (groups.length > 1) {
    const g = sumRows(all);
    const keys = [["Load Pay", "load_pay"], ["Fuel", "fuel"], ["Deductions", "deduction"], ["Driver Payments", "driver_payment"],
      ["Total", "total"], ["Net", "net"], ["Paid", "paid_amount"], ["Still Owed", "outstanding"]];
    autoTable(doc, {
      startY: y,
      margin: { left: M, right: M },
      head: [[{ content: "GRAND TOTAL — ALL COMPANIES", colSpan: keys.length, styles: { fillColor: [56, 118, 29], textColor: 255 } }], keys.map(k => k[0])],
      body: [keys.map(k => money(g[k[1]]))],
      theme: "grid",
      styles: { fontSize: 8.5, cellPadding: 4, halign: "right" },
      headStyles: { fillColor: [217, 234, 211], textColor: 20, halign: "right" }
    });
  }

  const pages = doc.internal.getNumberOfPages();
  for (let p = 1; p <= pages; p++) {
    doc.setPage(p);
    doc.setFontSize(7.5);
    doc.setTextColor(130);
    doc.text(`${BRAND} · Page ${p} of ${pages}`, W - M, doc.internal.pageSize.getHeight() - 14, { align: "right" });
  }
  doc.save(`${fileBase(week, company)}.pdf`);
}
