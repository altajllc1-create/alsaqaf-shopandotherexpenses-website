// Form 1099-NEC copies for the recipient and your records, and filing data for an accountant or e-file service.
// Copy A for the IRS must be filed electronically (IRIS/FIRE or a filing service) or on the official scannable
// red form; a page printed from this website is not accepted as Copy A, so it isn't produced here.
import { download, fmtShort, money } from "./lib.js";

const COPIES = [
  ["Copy B", "For Recipient", "This is important tax information and is being furnished to the IRS. If you are required to file a return, a negligence penalty or other sanction may be imposed on you if this income is taxable and the IRS determines that it has not been reported."],
  ["Copy 1", "For State Tax Department", ""],
  ["Copy 2", "To be filed with recipient's state income tax return, when required", ""],
  ["Copy C", "For Payer", "Keep for your records."]
];

const maskTin = (type, last4) => (last4 ? (type === "EIN" ? `**-***${last4}` : `***-**-${last4}`) : "");
const fmtTin = (type, digits) => (!digits ? "" : type === "EIN" ? `${digits.slice(0, 2)}-${digits.slice(2)}` : `${digits.slice(0, 3)}-${digits.slice(3, 5)}-${digits.slice(5)}`);
const addr = s => [s.address1, s.address2, [s.city, s.state].filter(Boolean).join(", ") + (s.zip ? ` ${s.zip}` : "")].filter(x => x && x.trim()).join("\n");

/** One page per copy. tins = { payer: digits|null, recipient: digits|null } (full numbers only for recipient-facing copies). */
export async function form1099NecPdf(form, { tins = {}, copies = ["Copy B", "Copy C"], save = true } = {}) {
  const { jsPDF } = await import("jspdf");
  const doc = new jsPDF({ unit: "pt", format: "letter" });
  const p = form.payer_snapshot, r = form.recipient_snapshot;
  const payerTin = tins.payer ? fmtTin("EIN", tins.payer) : maskTin("EIN", p.tin_last4);
  const recTin = tins.recipient ? fmtTin(r.tin_type, tins.recipient) : maskTin(r.tin_type, r.tin_last4);
  let first = true;
  for (const [copy, sub, legal] of COPIES.filter(c => copies.includes(c[0]))) {
    if (!first) doc.addPage();
    first = false;
    const x = 40, y = 50, W = 532;
    doc.setDrawColor(0); doc.setLineWidth(0.8);
    doc.setFont("helvetica", "bold"); doc.setFontSize(15);
    doc.text(`Form 1099-NEC  ${form.tax_year}`, x, y);
    doc.setFontSize(10); doc.setFont("helvetica", "normal");
    doc.text("Nonemployee Compensation", x, y + 14);
    doc.text(`${copy} — ${sub}`, x + W, y, { align: "right" });
    if (form.corrected_of) { doc.setFont("helvetica", "bold"); doc.text("CORRECTED", x + W, y + 14, { align: "right" }); doc.setFont("helvetica", "normal"); }

    const box = (bx, by, bw, bh, label, value, big) => {
      doc.rect(bx, by, bw, bh);
      doc.setFontSize(7); doc.text(label, bx + 4, by + 10);
      doc.setFontSize(big ? 13 : 10); doc.text(String(value ?? ""), bx + 6, by + (big ? 30 : 24), { maxWidth: bw - 10 });
    };
    const top = y + 30;
    doc.rect(x, top, 300, 110);
    doc.setFontSize(7); doc.text("PAYER'S name, street address, city or town, state or province, country, ZIP or foreign postal code, and telephone no.", x + 4, top + 10, { maxWidth: 292 });
    doc.setFontSize(10); doc.text([p.legal_name, p.dba ? `DBA ${p.dba}` : null, addr(p), p.phone].filter(Boolean).join("\n"), x + 6, top + 30);
    box(x, top + 110, 150, 40, "PAYER'S TIN", payerTin);
    box(x + 150, top + 110, 150, 40, "RECIPIENT'S TIN", recTin);
    doc.rect(x, top + 150, 300, 90);
    doc.setFontSize(7); doc.text("RECIPIENT'S name, street address (including apt. no.), city or town, state, ZIP", x + 4, top + 160);
    doc.setFontSize(10); doc.text([r.legal_name, r.business_name, addr(r)].filter(Boolean).join("\n"), x + 6, top + 178);
    box(x, top + 240, 300, 30, "Account number (see instructions)", form.id.slice(0, 8).toUpperCase());

    box(x + 300, top, 232, 50, "1 Nonemployee compensation", money(Number(form.box1)), true);
    box(x + 300, top + 50, 232, 40, "2 Payer made direct sales totaling $5,000 or more of consumer products to recipient for resale", "");
    box(x + 300, top + 90, 232, 40, "3 Excess golden parachute payments", "");
    box(x + 300, top + 130, 232, 40, "4 Federal income tax withheld", Number(form.box4) ? money(Number(form.box4)) : "");
    box(x + 300, top + 170, 77, 50, "5 State tax withheld", form.state_tax ? money(Number(form.state_tax)) : "");
    box(x + 377, top + 170, 77, 50, "6 State/Payer's state no.", [form.state_code, form.state_payer_no].filter(Boolean).join(" "));
    box(x + 454, top + 170, 78, 50, "7 State income", form.state_income ? money(Number(form.state_income)) : "");
    box(x + 300, top + 220, 232, 50, "Status in this website", `${form.status.toUpperCase()}${form.finalized_at ? ` · ${fmtShort(form.finalized_at.slice(0, 10))}` : ""}`);

    doc.setFontSize(8);
    if (legal) doc.text(legal, x, top + 295, { maxWidth: W });
    doc.text("Prepared with the ALSAQQAF payments website. This copy is not Copy A and is not filed with the IRS by printing it.", x, top + 330, { maxWidth: W });

    // How box 1 was calculated (Copy C only, so the recipient copy stays a clean form).
    if (copy === "Copy C") {
      const pays = (form.calc?.payments || []).filter(pm => pm.reportable);
      const { default: autoTable } = await import("jspdf-autotable");
      doc.setFontSize(10); doc.text("Payments counted in box 1", x, top + 360);
      autoTable(doc, {
        startY: top + 368, margin: { left: x, right: x }, styles: { fontSize: 7, cellPadding: 2 },
        head: [["Pay date", "Week", "Company", "Truck", "Method", "Amount"]],
        body: pays.map(pm => [fmtShort(pm.pay_date) + (pm.date_basis === "week_end_assumed" ? "*" : ""), pm.week_start ? fmtShort(pm.week_start) : "",
          pm.company || "", pm.truck || "", pm.method || "", money(Number(pm.amount))]),
        foot: [["", "", "", "", "Total", money(Number(form.box1))]]
      });
      doc.setFontSize(7);
      doc.text("* No Date Paid recorded; the last day of the week was used.", x, doc.lastAutoTable.finalY + 12);
    }
  }
  const file = `1099-NEC-${form.tax_year}-${(r.legal_name || "recipient").replace(/[^A-Za-z0-9]+/g, "-")}${form.corrected_of ? "-CORRECTED" : ""}.pdf`;
  const blob = doc.output("blob");
  if (save) download(file, blob);
  return { blob, file };
}

/** Everything an accountant or filing service needs, one row per form. Full TINs only when given. */
export async function filingExport({ year, forms, contractors, tins = {}, format = "xlsx" }) {
  const head = ["Tax year", "Form", "Status", "Corrected", "Payer name", "Payer TIN", "Payer address", "Payer city", "Payer state", "Payer ZIP",
    "Recipient name", "Business name", "TIN type", "Recipient TIN", "Address", "Address 2", "City", "State", "ZIP", "Email",
    "Box 1 nonemployee compensation", "Box 4 federal tax withheld", "State", "State payer no.", "State income", "Prepared", "Reviewed",
    "Finalized", "Given to recipient", "IRS filing status", "Filed via", "Confirmation", "Filed on"];
  const rows = forms.map(f => {
    const p = f.payer_snapshot, r = f.recipient_snapshot, k = contractors.find(c => c.id === f.contractor_id) || {};
    return [f.tax_year, f.form, f.status, f.corrected_of ? "Yes" : "", p.legal_name, tins.payer ? fmtTin("EIN", tins.payer) : maskTin("EIN", p.tin_last4),
      p.address1 || "", p.city || "", p.state || "", p.zip || "", r.legal_name, r.business_name || "", r.tin_type || "",
      tins[f.contractor_id] ? fmtTin(r.tin_type, tins[f.contractor_id]) : maskTin(r.tin_type, r.tin_last4),
      r.address1 || "", r.address2 || "", r.city || "", r.state || "", r.zip || "", k.email || "", Number(f.box1), Number(f.box4),
      f.state_code || "", f.state_payer_no || "", f.state_income ? Number(f.state_income) : "", (f.prepared_at || "").slice(0, 10),
      (f.reviewed_at || "").slice(0, 10), (f.finalized_at || "").slice(0, 10), f.delivered_on || "", f.filing_status, f.filed_via || "",
      f.filing_confirmation || "", f.filed_on || ""];
  });
  if (format === "csv") {
    const esc = v => { const s = String(v ?? ""); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    download(`1099-NEC-${year}-filing-data.csv`, new Blob([[head, ...rows].map(r => r.map(esc).join(",")).join("\r\n")], { type: "text/csv" }));
    return;
  }
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(`1099-NEC ${year}`);
  ws.addRow(head).font = { bold: true };
  rows.forEach(r => ws.addRow(r));
  ws.columns.forEach(c => { c.width = 18; });
  ws.getColumn(21).numFmt = ws.getColumn(22).numFmt = '"$"#,##0.00';
  ws.views = [{ state: "frozen", ySplit: 1 }];
  download(`1099-NEC-${year}-filing-data.xlsx`, new Blob([await wb.xlsx.writeBuffer()]));
}
