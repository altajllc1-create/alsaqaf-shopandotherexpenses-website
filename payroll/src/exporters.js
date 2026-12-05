// Excel and PDF reports for a weekly sheet. The libraries load only when someone exports.
import {
  computeLine, computeStaff, download, fmtShort, fmtWeek, isStaff, money, pctLabel, receiptInfo, sortCompanies, sortLines,
  STAFF_COLUMNS, statusInfo, sumRows, methodLabel
} from "./lib.js";

const BRAND = "ALSAQQAF LOGISTICS LLC";
const GREEN = "FF6AA84F";
const GREEN_LIGHT = "FFD9EAD3";
const YELLOW = "FFFFF2CC";
const MONEY_FMT = '"$"#,##0.00;[Red]-"$"#,##0.00';

function cellValue(col, line, c) {
  switch (col.kind) {
    case "text": case "notes": return line[col.key] || "";
    case "date": return line[col.key] ? fmtShort(line[col.key]) : "";
    case "status": return statusInfo(line.status)[1];
    case "method": return methodLabel(line.paid_method);
    case "pct": return `${+Number(line.pct).toFixed(3)}%`;
    case "count": return c.blocks || "";
    default: return c[col.key] || null; // leave empty amounts blank
  }
}
const headerLabel = (col, lines, defaultPct) => (col.key === "pct_amount" ? pctLabel(lines, defaultPct) : col.label);
const isMoney = col => ["money", "calc"].includes(col.kind);
const toneArgb = tone => (tone === "green" ? "FF2E7D32" : tone === "red" ? "FFC62828" : "FF9A6700");
// Same column widths in every trucking company table, so the sections line up (Note takes what is left).
const pdfWidth = c => ({ truck_number: 34, driver_name: 78 })[c.key] ?? ({ count: 34, pct: 30, status: 46, date: 42, notes: "auto" })[c.kind] ?? 40;
const toneRgb = tone => (tone === "green" ? [46, 125, 50] : tone === "red" ? [198, 40, 40] : [154, 103, 0]);

/** The sections of a week: trucking companies, then office staff, each with its columns and math. */
function sections({ week, groups, staffGroups = [], columns }) {
  return [
    ...groups.map(g => ({ ...g, cols: columns, fn: l => computeLine(l, week.formulas), staff: false })),
    ...staffGroups.map(g => ({ ...g, cols: STAFF_COLUMNS, fn: computeStaff, staff: true }))
  ];
}

function fileBase(week, company) {
  const part = company ? `-${company.name.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "")}` : "";
  return `driver-payments-${week.week_start}${part}`;
}

// ------------------------------------------------------------- Excel

function addWeekSheet(wb, args) {
  const { week, groups, receipts = [], columns, defaultPct, title } = args;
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
  const greenHead = name => {
    const h = ws.addRow([name]);
    ws.mergeCells(h.number, 1, h.number, n);
    h.height = 20;
    h.getCell(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: GREEN } };
    h.getCell(1).font = { bold: true, color: { argb: "FFFFFFFF" }, size: 12 };
  };
  const colHead = labels => {
    const head = ws.addRow(labels);
    head.eachCell(cell => {
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: GREEN_LIGHT } };
      cell.font = { bold: true, size: 10 };
      cell.border = box;
      cell.alignment = { vertical: "middle", horizontal: "center", wrapText: true };
    });
  };
  const truckComputed = [];

  for (const { company, lines, cols, fn, staff } of sections(args)) {
    greenHead(company.name);
    colHead(cols.map(c => headerLabel(c, lines, defaultPct)));
    for (const line of lines) {
      const c = fn(line);
      if (!staff) truckComputed.push(c);
      const r = ws.addRow(cols.map(col => cellValue(col, line, c)));
      cols.forEach((col, i) => {
        const cell = r.getCell(i + 1);
        cell.border = box;
        if (isMoney(col)) cell.numFmt = MONEY_FMT;
        if (col.kind === "text") cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: YELLOW } };
        if (col.kind === "status") cell.font = { bold: true, color: { argb: toneArgb(statusInfo(line.status)[2]) } };
        if (col.key === "owed" && c.owed > 0) cell.font = { color: { argb: "FFC62828" } };
      });
    }
    const tot = sumRows(lines.map(fn));
    const tr = ws.addRow(cols.map((col, i) => (i === 0 ? `${company.name} total` : isMoney(col) ? tot[col.key] : col.kind === "count" ? tot.blocks || "" : "")));
    tr.font = { bold: true };
    tr.eachCell({ includeEmpty: true }, (cell, i) => {
      if (i > cols.length) return;
      cell.border = box;
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF3F3F3" } };
      if (isMoney(cols[i - 1] || {})) cell.numFmt = MONEY_FMT;
    });
    if (!staff) ws.mergeCells(tr.number, 1, tr.number, 2);
    ws.addRow([]);

    // the grand total goes right after the last trucking company
    const last = groups[groups.length - 1];
    if (!staff && last && company.id === last.company.id && groups.length > 1) {
      const g = sumRows(truckComputed);
      const gr = ws.addRow(columns.map((col, i) => (i === 0 ? "GRAND TOTAL · ALL COMPANIES" : isMoney(col) ? g[col.key] : col.kind === "count" ? g.blocks || "" : "")));
      gr.font = { bold: true, color: { argb: "FFFFFFFF" } };
      gr.eachCell({ includeEmpty: true }, (cell, i) => {
        if (i > columns.length) return;
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF38761D" } };
        cell.border = box;
        if (isMoney(columns[i - 1] || {})) cell.numFmt = '"$"#,##0.00;-"$"#,##0.00';
      });
      ws.mergeCells(gr.number, 1, gr.number, 2);
      ws.addRow([]);
    }
  }

  if (receipts.length) {
    greenHead("COMPANY PAYMENTS RECEIVED");
    colHead(["Company", "Pay Received", "Pay Received Status", "Date Received", "Note"]);
    for (const { company, receipt } of receipts) {
      const [, label, tone] = receiptInfo(receipt.status);
      const r = ws.addRow([company.name, receipt.amount ?? null, label, receipt.received_date ? fmtShort(receipt.received_date) : "", receipt.notes || ""]);
      r.eachCell({ includeEmpty: true }, (cell, i) => { if (i <= 5) cell.border = box; });
      r.getCell(2).numFmt = MONEY_FMT;
      r.getCell(3).font = { bold: true, color: { argb: toneArgb(tone) } };
    }
    const tr = ws.addRow(["Total received", receipts.reduce((s, x) => s + (Number(x.receipt.amount) || 0), 0)]);
    tr.font = { bold: true };
    tr.getCell(2).numFmt = MONEY_FMT;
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
export async function exportBackup({ weeks, linesByWeek, receiptsByWeek = {}, companies, drivers, columns, defaultPct }) {
  const { default: ExcelJS } = await import("exceljs");
  const wb = new ExcelJS.Workbook();
  wb.creator = BRAND;
  const byId = Object.fromEntries(companies.map(c => [c.id, c]));

  const cs = wb.addWorksheet("Companies");
  cs.columns = [{ header: "Company", width: 34 }, { header: "Section", width: 14 }, { header: "Default %", width: 12 }, { header: "Active", width: 10 }];
  sortCompanies(companies).forEach(c => cs.addRow([c.name, isStaff(c) ? "Office staff" : "Trucking", c.default_pct ?? "", c.active ? "Yes" : "No"]));
  const ds = wb.addWorksheet("Drivers & Staff");
  ds.columns = [{ header: "Company", width: 34 }, { header: "Truck#", width: 12 }, { header: "Name", width: 28 }, { header: "Active", width: 10 }];
  drivers.forEach(d => ds.addRow([byId[d.company_id]?.name || "", d.truck_number || "", d.name, d.active ? "Yes" : "No"]));
  [cs, ds].forEach(s => { s.getRow(1).font = { bold: true }; });

  for (const week of [...weeks].sort((a, b) => b.week_start.localeCompare(a.week_start))) {
    const lines = linesByWeek[week.id] || [];
    const all = sortCompanies([...new Set(lines.map(l => l.company_id))].map(id => byId[id] || { id, name: "Company", sort: 0 }))
      .map(company => ({ company, lines: sortLines(lines.filter(l => l.company_id === company.id)) }));
    const receipts = (receiptsByWeek[week.id] || []).filter(r => byId[r.company_id])
      .map(r => ({ company: byId[r.company_id], receipt: r }))
      .sort((a, b) => a.company.sort - b.company.sort);
    addWeekSheet(wb, {
      week, groups: all.filter(g => !isStaff(g.company)), staffGroups: all.filter(g => isStaff(g.company)), receipts, columns, defaultPct
    });
  }
  const buf = await wb.xlsx.writeBuffer();
  download(`driver-payments-backup-${new Date().toISOString().slice(0, 10)}.xlsx`,
    new Blob([buf], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
}

// ------------------------------------------------------------- PDF

export async function exportPdf(args) {
  const { week, groups, receipts = [], defaultPct, title, summary, company } = args;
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
      doc.setFontSize(6.5);
      doc.setTextColor(110);
      doc.text(label.toUpperCase(), x + 5, y + 12);
      doc.setFontSize(9.5);
      doc.setTextColor(0);
      doc.setFont("helvetica", "bold");
      doc.text(value, x + 5, y + 27);
      doc.setFont("helvetica", "normal");
    });
    y += 46;
  }

  const truckComputed = [];
  const align = col => (isMoney(col) || col.kind === "count" || col.kind === "pct" ? "right" : "left");
  const fmt = (col, v, keepZero = false) => (isMoney(col) ? (v || (keepZero && v === 0) ? money(v) : "") : v === 0 ? "" : String(v ?? ""));
  const base = {
    margin: { left: M, right: M },
    theme: "grid",
    styles: { fontSize: 6.8, cellPadding: 2.4, lineColor: [200, 200, 200], lineWidth: 0.4, overflow: "linebreak" },
    headStyles: { fillColor: [217, 234, 211], textColor: 20, fontStyle: "bold", fontSize: 6.6 },
    footStyles: { fillColor: [243, 243, 243], textColor: 20, fontStyle: "bold" },
    showFoot: "lastPage"
  };

  for (const { company: co, lines, cols, fn, staff } of sections(args)) {
    const comp = lines.map(fn);
    if (!staff) truckComputed.push(...comp);
    const tot = sumRows(comp);
    autoTable(doc, {
      ...base,
      startY: y,
      ...(staff ? { tableWidth: 520 } : {}),
      head: [
        [{ content: co.name, colSpan: cols.length, styles: { fillColor: [106, 168, 79], textColor: 255, fontSize: 9.5, halign: "left" } }],
        cols.map(c => ({ content: headerLabel(c, lines, defaultPct), styles: { halign: align(c) } }))
      ],
      body: lines.map((l, i) => cols.map(col => {
        const cell = { content: fmt(col, cellValue(col, l, comp[i])), styles: { halign: align(col) } };
        if (col.kind === "text") cell.styles.fillColor = [255, 242, 204];
        if (col.kind === "status") {
          cell.styles.textColor = toneRgb(statusInfo(l.status)[2]);
          cell.styles.fontStyle = "bold";
        }
        if (col.key === "owed" && comp[i].owed > 0) cell.styles.textColor = [198, 40, 40];
        return cell;
      })),
      foot: [cols.map((col, i) => ({
        content: i === 0 ? (staff ? "Office staff total" : "Total") : isMoney(col) || col.kind === "count" ? fmt(col, tot[col.key], true) : "",
        styles: { halign: align(col) }
      }))],
      columnStyles: Object.fromEntries(cols.map((c, i) => [i, staff ? (c.kind === "notes" ? { cellWidth: 120 } : {}) : { cellWidth: pdfWidth(c) }]))
    });
    y = doc.lastAutoTable.finalY + 14;

    const last = groups[groups.length - 1];
    if (!staff && last && co.id === last.company.id && groups.length > 1) {
      const g = sumRows(truckComputed);
      const keys = [["Load Pay", "load_pay"], ["12%", "pct_amount"], ["Fuel", "fuel"], ["Deduction", "deduction"], ["Credit", "credit"], ["Tolls", "tolls"],
        ["Driver Payed", "driver_payment"], ["Total", "total"], ["Net", "net"], ["Driver Payment", "paid_amount"], ["Still Owed", "outstanding"]];
      autoTable(doc, {
        ...base,
        startY: y,
        head: [[{ content: "GRAND TOTAL · ALL COMPANIES", colSpan: keys.length, styles: { fillColor: [56, 118, 29], textColor: 255, halign: "left" } }], keys.map(k => k[0])],
        body: [keys.map(k => money(g[k[1]]))],
        styles: { ...base.styles, fontSize: 8, cellPadding: 4, halign: "right" },
        headStyles: { ...base.headStyles, halign: "right", fontSize: 7.5 }
      });
      y = doc.lastAutoTable.finalY + 14;
    }
  }

  if (receipts.length) {
    autoTable(doc, {
      ...base,
      startY: y,
      tableWidth: 520,
      head: [[{ content: "COMPANY PAYMENTS RECEIVED", colSpan: 5, styles: { fillColor: [106, 168, 79], textColor: 255, fontSize: 9.5 } }],
        ["Company", { content: "Pay Received", styles: { halign: "right" } }, "Pay Received Status", "Date Received", "Note"]],
      body: receipts.map(({ company: c, receipt: r }) => {
        const [, label, tone] = receiptInfo(r.status);
        return [c.name, { content: r.amount ? money(r.amount) : "", styles: { halign: "right" } },
          { content: label, styles: { textColor: toneRgb(tone), fontStyle: "bold" } }, r.received_date ? fmtShort(r.received_date) : "", r.notes || ""];
      }),
      foot: [["Total received", { content: money(receipts.reduce((s, x) => s + (Number(x.receipt.amount) || 0), 0)), styles: { halign: "right" } }, "", "", ""]],
      styles: { ...base.styles, fontSize: 8 }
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
