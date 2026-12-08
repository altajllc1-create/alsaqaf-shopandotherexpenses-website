import React, { useEffect, useMemo, useRef, useState } from "react";
import { Camera, FileText, Paperclip, Plus, Trash2, X } from "lucide-react";
import { PAY_METHODS, addDays, byUnitNumber, centsToInput, db, money, newKey, rows, rpc, supabase, toCents, today } from "./lib.js";
import { useI18n } from "./i18n.js";
import { useApp } from "./appContext.js";
import { ErrorNote, Modal, friendlyError, plain, useAction, useLoad, useToast } from "./ui.jsx";

const NO_TRUCK = "__none";
const NEW_TRUCK = "__new";
const MAX_FILE = 10 * 1024 * 1024;
const OK_TYPES = ["image/jpeg", "image/png", "image/heic", "application/pdf"];
export const RECEIPT_ACCEPT = ".jpg,.jpeg,.png,.heic,.pdf,image/jpeg,image/png,image/heic,application/pdf";

/** Receipts the storage bucket accepts: JPG, PNG, HEIC or PDF up to 10 MB. Returns an error text or "". */
export function receiptProblem(file, t) {
  if (file.size > MAX_FILE) return t("err_file_big");
  const ok = OK_TYPES.includes(file.type) || (!file.type && /\.(heic|jpe?g|png|pdf)$/i.test(file.name));
  return ok ? "" : t("err_file_type");
}
const contentType = file =>
  file.type || (/\.heic$/i.test(file.name) ? "image/heic" : /\.pdf$/i.test(file.name) ? "application/pdf" : /\.png$/i.test(file.name) ? "image/png" : "image/jpeg");

/** Default category for a new bill: Repairs if it exists, else the first shop category. */
function defaultCategory(cats) {
  return (cats.find(c => c.key === "repairs" && c.is_active) || cats.find(c => c.is_active && c.group === "shop") || cats[0])?.id || "";
}

/**
 * Add (row = null) or edit an expense.
 * prefill: { unit_id } when opened from a truck's page.
 */
export function ExpenseForm({ row, prefill, onClose, onSaved }) {
  const { t, locale } = useI18n();
  const { ctx, can, ref } = useApp();
  const toast = useToast();
  const cats = ref.categories;
  // a deleted truck still shows when editing one of its old expenses
  const units = useMemo(() => {
    const list = [...ref.units];
    if (row?.unit_id && !list.some(u => u.id === row.unit_id)) list.push({ id: row.unit_id, unit_number: row.unit_number });
    return list.sort(byUnitNumber);
  }, [ref.units, row]);
  const vendors = ref.vendors;

  const full = useLoad(async () => {
    if (!row) return null;
    const [[e], lines, attachments] = await Promise.all([
      rows(db("expense").select("*").eq("id", row.id)),
      rows(db("expense_line").select("*").eq("expense_id", row.id).order("line_no")),
      rows(db("attachment").select("*").eq("expense_id", row.id).order("uploaded_at"))
    ]);
    return { e, lines, attachments };
  }, [row?.id]);

  const [f, setF] = useState(null);
  const [lines, setLines] = useState(null); // only for bills that have several line items
  const [files, setFiles] = useState([]);
  const [problems, setProblems] = useState({});
  const act = useAction();
  const amountRef = useRef(null);
  const truckRef = useRef(null);

  // fill the form once: defaults for a new bill, saved values when editing
  useEffect(() => {
    if (f) return;
    if (!row) {
      setF({
        unit: prefill?.unit_id || "", newUnit: "", date: today(), amount: "", category: defaultCategory(cats),
        vendor: "", description: "", notes: "", due: "", dueTouched: false,
        pay: "none", payAmount: "", payDate: today(), payMethod: "check", payRef: "", payNotes: ""
      });
      return;
    }
    if (!full.data) return;
    const { e, lines: ls } = full.data;
    const vendorName = vendors.find(v => v.id === e.vendor_id)?.name || row.vendor_name || "";
    setF({
      unit: e.unit_id || NO_TRUCK, newUnit: "", date: e.expense_date, amount: ls.length === 1 ? centsToInput(ls[0].unit_price_minor) : "",
      category: ls[0]?.category_id || defaultCategory(cats), vendor: vendorName, description: e.description, notes: e.notes || "",
      due: e.due_date || "", dueTouched: true,
      pay: "none", payAmount: "", payDate: today(), payMethod: "check", payRef: "", payNotes: ""
    });
    const simple = ls.length === 1 && Number(ls[0].quantity) === 1 && !ls[0].tax_rate_id;
    if (!simple) {
      setLines(ls.map(l => ({ category_id: l.category_id, description: l.description || "", quantity: String(Number(l.quantity)),
        price: centsToInput(l.unit_price_minor), tax_rate_id: l.tax_rate_id || "" })));
    }
  }, [full.data, row, cats.length]);

  // put the cursor where the typing starts
  useEffect(() => {
    if (!f || row) return;
    (f.unit ? amountRef : truckRef).current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [!!f]);

  const title = row ? `${t("editExpense")} · ${row.number}` : t("addExpense");
  if (!f) {
    return <Modal title={title} onClose={onClose}><ErrorNote error={full.error} /><div className="loading-inline">{t("loading")}</div></Modal>;
  }

  const set = patch => {
    setF(s => ({ ...s, ...patch }));
    setProblems(p => { const n = { ...p }; Object.keys(patch).forEach(k => delete n[k]); return n; });
  };
  const catLabel = c => (locale === "ar" ? c.name_ar : c.name_en);
  const visibleCats = cats.filter(c => (c.is_active && !/uncategori/.test(c.key)) || c.id === f.category || lines?.some(l => l.category_id === c.id));
  const matchedVendor = vendors.find(v => v.name.trim().toLowerCase() === f.vendor.trim().toLowerCase());
  const willAddShop = f.vendor.trim() && !matchedVendor;
  const lineTotal = lines
    ? lines.reduce((s, l) => s + BigInt(toCents(l.price) || 0) * BigInt(Math.round(Number(l.quantity || 1) * 10000)) / 10000n, 0n).toString()
    : null;

  // payments: what is already paid (editing) and what this bill comes to
  const alreadyPaid = BigInt(row ? full.data?.e.paid_minor || 0 : 0);
  const billCents = lines ? BigInt(lineTotal || 0) : BigInt(toCents(f.amount) || 0);
  const owedNow = billCents - alreadyPaid;
  const payCents = f.pay === "full" ? (owedNow > 0n ? owedNow : 0n) : f.pay === "partial" ? BigInt(toCents(f.payAmount) || 0) : 0n;
  const terms = matchedVendor?.payment_terms_days || 0;
  const setVendor = name => {
    const v = vendors.find(x => x.name.trim().toLowerCase() === name.trim().toLowerCase());
    const patch = { vendor: name };
    if (!f.dueTouched && v?.payment_terms_days > 0 && f.date) patch.due = addDays(f.date, v.payment_terms_days);
    set(patch);
  };
  const setDate = date => {
    const patch = { date };
    if (!f.dueTouched && terms > 0 && date) patch.due = addDays(date, terms);
    set(patch);
  };

  function addFiles(list) {
    const picked = [...(list || [])];
    const bad = picked.filter(x => receiptProblem(x, t));
    act.setError(bad.length ? plain(bad.map(x => `${x.name}: ${receiptProblem(x, t)}`).join(" · ")) : "");
    setFiles(fs => [...fs, ...picked.filter(x => !bad.includes(x))]);
  }

  function validate() {
    const p = {};
    if (!f.unit) p.unit = t("v_truck");
    if (f.unit === NEW_TRUCK && !f.newUnit.trim()) p.unit = t("v_newTruck");
    if (!f.date) p.date = t("v_date");
    else if (f.date > today()) p.date = t("v_dateFuture");
    if (!lines) {
      const c = toCents(f.amount);
      if (c === null || c === "0") p.amount = t("v_amount");
    }
    if (!f.description.trim()) p.description = t("v_description");
    if (f.due && f.date && f.due < f.date) p.due = t("v_dueBefore");
    if (row && alreadyPaid > 0n && billCents > 0n && billCents < alreadyPaid) p.amount = t("v_belowPaid", { amount: money(alreadyPaid.toString(), locale) });
    if (f.pay !== "none") {
      if (!f.payDate) p.payDate = t("v_payDate");
      else if (f.payDate > today()) p.payDate = t("v_payDateFuture");
      if (f.pay === "partial") {
        const c = toCents(f.payAmount);
        if (c === null || c === "0") p.payAmount = t("v_amount");
        else if (BigInt(c) > owedNow) p.payAmount = t("v_overpay", { amount: money((owedNow > 0n ? owedNow : 0n).toString(), locale) });
        else if (BigInt(c) === owedNow) p.payAmount = t("v_partialIsFull");
      }
    }
    setProblems(p);
    return Object.keys(p).length === 0;
  }

  async function save(addAnother) {
    if (!validate()) return;
    const saved = await act.run(async () => {
      let unitId = f.unit === NO_TRUCK ? null : f.unit;
      if (f.unit === NEW_TRUCK) {
        const existing = units.find(u => String(u.unit_number).toLowerCase() === f.newUnit.trim().toLowerCase());
        unitId = existing ? existing.id : (await rpc("register_unit", { p: { unit_number: f.newUnit.trim() } })).id;
      }
      let vendorId = matchedVendor?.id || null;
      if (willAddShop) vendorId = (await rpc("register_vendor", { p: { name: f.vendor.trim() } })).id;

      const payloadLines = lines
        ? lines.map((l, i) => {
          const cents = toCents(l.price);
          if (cents === null) throw new Error(plain(`${t("v_amount")} (${i + 1})`));
          return {
            category_id: l.category_id, unit_price_minor: cents, quantity: String(l.quantity || "1"),
            ...(l.description ? { description: l.description } : {}), ...(l.tax_rate_id ? { tax_rate_id: l.tax_rate_id } : {})
          };
        })
        : [{ category_id: f.category, unit_price_minor: toCents(f.amount), quantity: "1" }];
      const p = {
        expense_date: f.date, description: f.description.trim(), notes: f.notes.trim(), due_date: f.due || null,
        unit_id: unitId, vendor_id: vendorId, lines: payloadLines
      };
      if (f.pay !== "none" && payCents > 0n && can("payment.record")) {
        p.payment = {
          ...(f.pay === "partial" ? { amount_minor: payCents.toString() } : {}),
          paid_on: f.payDate, method: f.payMethod, reference: f.payRef.trim(), notes: f.payNotes.trim()
        };
      }
      const res = row
        ? await rpc("save_expense", { p_id: row.id, p_expected_version: full.data.e.version, p, p_paid: false })
        : await rpc("save_expense", { p_id: null, p_expected_version: null, p: { ...p, idempotency_key: newKey() }, p_paid: false });
      const failed = [];
      for (const file of files) {
        try {
          await uploadReceipt(ctx, res.id, file);
        } catch (err) {
          failed.push(`${file.name}: ${friendlyError(err, t)}`);
        }
      }
      return { res, unitId, failed };
    });
    if (!saved) return;
    const truck = saved.unitId ? (units.find(u => u.id === saved.unitId)?.unit_number || f.newUnit.trim()) : null;
    const amountText = money(saved.res.total_minor, locale);
    toast(row ? t("toastUpdated", { amount: amountText }) : truck ? t("toastSaved", { amount: amountText, truck }) : t("toastSavedNoTruck", { amount: amountText }));
    if (saved.failed.length) toast(`${t("receiptFailed")} ${saved.failed.join("; ")}`, { tone: "error" });
    onSaved(saved.res);
    if (addAnother) {
      // keep date, truck and shop; clear the rest for the next bill
      setF(s => ({ ...s, unit: saved.unitId || NO_TRUCK, newUnit: "", amount: "", description: "", notes: "", pay: "none", payAmount: "", payRef: "", payNotes: "" }));
      setFiles([]);
      setTimeout(() => amountRef.current?.focus(), 30);
    } else {
      onClose();
    }
  }

  const submit = e => { e.preventDefault(); save(false); };

  return (
    <Modal title={title} sub={row ? null : t("addExpenseSub")} onClose={onClose} size="form"
      footer={<>
        <button type="button" className="btn secondary" onClick={onClose}>{t("cancel")}</button>
        {!row && <button type="button" className="btn secondary" disabled={act.busy} onClick={() => save(true)}>{t("saveAndAdd")}</button>}
        <button type="submit" form="expense-form" className="btn primary" disabled={act.busy}>{act.busy ? t("saving") : row ? t("saveChanges") : t("saveExpense")}</button>
      </>}>
      <form id="expense-form" className="expense-form" onSubmit={submit} noValidate>
        <div className="grid-2">
          <Field label={t("truck")} problem={problems.unit} required>
            {f.unit === NEW_TRUCK ? (
              <span className="with-btn">
                <input autoFocus placeholder={t("truckNumberPh")} value={f.newUnit} onChange={e => set({ newUnit: e.target.value, unit: NEW_TRUCK })} />
                <button type="button" className="icon-btn" onClick={() => set({ unit: "", newUnit: "" })} aria-label={t("cancel")}><X size={16} /></button>
              </span>
            ) : (
              <select ref={truckRef} value={f.unit} onChange={e => set({ unit: e.target.value })}>
                <option value="" disabled>{t("chooseTruck")}</option>
                {units.filter(u => u.status !== "retired" || u.id === f.unit).map(u => <option key={u.id} value={u.id}>{t("truck")} {u.unit_number}</option>)}
                <option value={NO_TRUCK}>{t("noTruck")}</option>
                {can("unit.manage") && <option value={NEW_TRUCK}>＋ {t("addNewTruck")}</option>}
              </select>
            )}
          </Field>
          <Field label={t("date")} problem={problems.date} required>
            <input type="date" value={f.date} max={today()} onChange={e => setDate(e.target.value)} />
          </Field>
        </div>

        {!lines ? (
          <div className="grid-2">
            <Field label={t("amount")} problem={problems.amount} required>
              <span className="money-input">
                <span>$</span>
                <input ref={amountRef} inputMode="decimal" autoComplete="off" placeholder="0.00" value={f.amount}
                  onChange={e => set({ amount: e.target.value })} />
              </span>
            </Field>
            <Field label={t("category")}>
              <select value={f.category} onChange={e => set({ category: e.target.value })}>
                {visibleCats.map(c => <option key={c.id} value={c.id}>{catLabel(c)}</option>)}
              </select>
            </Field>
          </div>
        ) : (
          <div className="lines-editor">
            <div className="lines-head">
              <b>{t("lineItems")}</b>
              <span>{t("total")}: <b>{money(lineTotal, locale)}</b></span>
            </div>
            {lines.map((l, i) => (
              <div className="line-row" key={i}>
                <select value={l.category_id} onChange={e => setLines(ls => ls.map((x, j) => (j === i ? { ...x, category_id: e.target.value } : x)))} aria-label={t("category")}>
                  {visibleCats.map(c => <option key={c.id} value={c.id}>{catLabel(c)}</option>)}
                </select>
                <input placeholder={t("description")} value={l.description} onChange={e => setLines(ls => ls.map((x, j) => (j === i ? { ...x, description: e.target.value } : x)))} />
                <input className="qty" inputMode="decimal" aria-label={t("quantity")} title={t("quantity")} value={l.quantity} onChange={e => setLines(ls => ls.map((x, j) => (j === i ? { ...x, quantity: e.target.value } : x)))} />
                <input className="price" inputMode="decimal" aria-label={t("unitPrice")} placeholder={t("unitPrice")} value={l.price} onChange={e => setLines(ls => ls.map((x, j) => (j === i ? { ...x, price: e.target.value } : x)))} />
                {lines.length > 1 && <button type="button" className="icon-btn" onClick={() => setLines(ls => ls.filter((_, j) => j !== i))} aria-label={t("delete")}><Trash2 size={15} /></button>}
              </div>
            ))}
            <small className="hint">{t("lineItemsHint")}</small>
          </div>
        )}

        <Field label={t("shop")} hint={willAddShop ? (can("vendor.manage") ? t("newShopHint") : t("newShopNoPerm")) : null}>
          <input list="shop-list" autoComplete="off" placeholder={t("shopPh")} value={f.vendor} onChange={e => setVendor(e.target.value)} />
          <datalist id="shop-list">
            {vendors.filter(v => v.is_active).map(v => <option key={v.id} value={v.name} />)}
          </datalist>
        </Field>

        <Field label={t("description")} problem={problems.description} required>
          <input placeholder={t("descriptionPh")} value={f.description} maxLength={2000} onChange={e => set({ description: e.target.value })} />
        </Field>

        <Field label={t("notes")} optional>
          <textarea rows="2" placeholder={t("notesPh")} value={f.notes} maxLength={4000} onChange={e => set({ notes: e.target.value })} />
        </Field>

        <Field label={t("dueDate")} optional problem={problems.due} hint={terms > 0 && !problems.due ? t("dueFromTerms", { n: terms }) : t("dueHint")}>
          <span className="with-btn">
            <input type="date" value={f.due} min={f.date || undefined} onChange={e => set({ due: e.target.value, dueTouched: true })} />
            {f.due && <button type="button" className="icon-btn" onClick={() => set({ due: "", dueTouched: true })} aria-label={t("clearDue")} title={t("clearDue")}><X size={16} /></button>}
          </span>
        </Field>

        {can("payment.record") && (
          <fieldset className="pay-box">
            <legend>{t("paymentStatus")}</legend>
            {row && alreadyPaid > 0n && (
              <p className="pay-already">{t("alreadyPaidOf", { paid: money(alreadyPaid.toString(), locale), total: money(billCents.toString(), locale) })}{owedNow > 0n && <> · <b>{t("stillOwedAmt", { amount: money(owedNow.toString(), locale) })}</b></>}</p>
            )}
            {owedNow <= 0n && row && alreadyPaid > 0n ? <p className="hint ok">{t("billIsPaid")}</p> : (
              <div className="segmented pay-choice" role="radiogroup" aria-label={t("paymentStatus")}>
                {(row && alreadyPaid > 0n
                  ? [["none", t("noNewPayment")], ["full", t("payRest")], ["partial", t("addPartial")]]
                  : [["none", row ? t("keepUnpaid") : t("ps_unpaid")], ["full", t("paidInFull")], ["partial", t("ps_partial")]]
                ).map(([k, label]) => (
                  <button key={k} type="button" role="radio" aria-checked={f.pay === k} className={f.pay === k ? "on" : ""} onClick={() => set({ pay: k })}>{label}</button>
                ))}
              </div>
            )}
            {f.pay !== "none" && (
              <div className="pay-fields">
                <div className="grid-2">
                  {f.pay === "partial" ? (
                    <Field label={t("amountPaid")} problem={problems.payAmount} required>
                      <span className="money-input"><span>$</span>
                        <input inputMode="decimal" autoComplete="off" placeholder="0.00" value={f.payAmount} onChange={e => set({ payAmount: e.target.value })} />
                      </span>
                    </Field>
                  ) : (
                    <div className="field"><span className="field-label">{t("amountPaid")}</span><b className="pay-full-amt">{money(payCents.toString(), locale)}</b></div>
                  )}
                  <Field label={t("payDate")} problem={problems.payDate} required>
                    <input type="date" value={f.payDate} max={today()} onChange={e => set({ payDate: e.target.value })} />
                  </Field>
                </div>
                <div className="grid-2">
                  <Field label={t("payMethod")}>
                    <select value={f.payMethod} onChange={e => set({ payMethod: e.target.value })}>
                      {PAY_METHODS.map(m => <option key={m} value={m}>{t(`pm_${m}`)}</option>)}
                    </select>
                  </Field>
                  <Field label={t("payReference")} optional>
                    <input value={f.payRef} maxLength={200} placeholder={t("payReferencePh")} onChange={e => set({ payRef: e.target.value })} />
                  </Field>
                </div>
                <Field label={t("payNotes")} optional>
                  <input value={f.payNotes} maxLength={2000} onChange={e => set({ payNotes: e.target.value })} />
                </Field>
                {billCents > 0n && (
                  <p className="pay-result">
                    {owedNow - payCents <= 0n ? t("willBePaid") : t("willBePartial", { amount: money((owedNow - payCents).toString(), locale) })}
                  </p>
                )}
              </div>
            )}
          </fieldset>
        )}

        <div className="field">
          <span className="field-label">{t("receipt")} <em>{t("optional")}</em></span>
          <div className="file-drop"
            onDragOver={e => { e.preventDefault(); e.currentTarget.classList.add("over"); }}
            onDragLeave={e => e.currentTarget.classList.remove("over")}
            onDrop={e => { e.preventDefault(); e.currentTarget.classList.remove("over"); addFiles(e.dataTransfer.files); }}>
            <label className="btn secondary small">
              <Paperclip size={15} /> {t("attachFile")}
              <input type="file" multiple hidden accept={RECEIPT_ACCEPT} onChange={e => { addFiles(e.target.files); e.target.value = ""; }} />
            </label>
            <label className="btn secondary small only-touch">
              <Camera size={15} /> {t("takePhoto")}
              <input type="file" hidden accept="image/*" capture="environment" onChange={e => { addFiles(e.target.files); e.target.value = ""; }} />
            </label>
            <small>{t("receiptHint")}</small>
          </div>
          {(files.length > 0 || full.data?.attachments?.length > 0) && (
            <ul className="file-list">
              {(full.data?.attachments || []).map(a => (
                <li key={a.id}><FileText size={15} /> <span>{a.file_name}</span> <small>{t("alreadyAttached")}</small></li>
              ))}
              {files.map((x, i) => (
                <li key={i} className="new">
                  <FileText size={15} /> <span>{x.name}</span> <small>{Math.max(1, Math.round(x.size / 1024))} KB</small>
                  <button type="button" className="icon-btn" onClick={() => setFiles(fs => fs.filter((_, j) => j !== i))} aria-label={t("remove")}><X size={14} /></button>
                </li>
              ))}
            </ul>
          )}
        </div>


        <ErrorNote error={act.error || full.error} />
        {Object.keys(problems).length > 0 && <div className="error-note soft">{t("fixHighlighted")}</div>}
        <button type="submit" hidden />
      </form>
    </Modal>
  );
}

function Field({ label, problem, hint, required, optional, children }) {
  const { t } = useI18n();
  return (
    <label className={problem ? "field bad" : "field"}>
      <span className="field-label">{label}{required && <i aria-hidden="true"> *</i>}{optional && <em>{t("optional")}</em>}</span>
      {children}
      {problem ? <small className="problem">{problem}</small> : hint ? <small className="hint">{hint}</small> : null}
    </label>
  );
}

export async function uploadReceipt(ctx, expenseId, file) {
  if (file.size > MAX_FILE) throw new Error("Receipt is larger than 10 MB");
  const safe = file.name.replace(/[^\w.-]+/g, "_").slice(-80);
  const path = `${ctx.tenant.id}/${expenseId}/${Date.now()}-${safe}`;
  const type = contentType(file);
  const { error } = await supabase.storage.from("receipts").upload(path, file, { contentType: type, upsert: false });
  if (error) throw new Error(error.message);
  const buf = await file.arrayBuffer();
  const digest = await crypto.subtle.digest("SHA-256", buf);
  const sha = [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, "0")).join("");
  await rpc("add_attachment", {
    p_expense: expenseId, p_storage_key: path, p_file_name: file.name, p_content_type: type,
    p_byte_size: file.size, p_sha256: sha
  });
}

export async function receiptUrl(a, seconds = 600) {
  const { data, error } = await supabase.storage.from("receipts").createSignedUrl(a.storage_key, seconds);
  if (error) throw new Error(error.message);
  return data.signedUrl;
}

