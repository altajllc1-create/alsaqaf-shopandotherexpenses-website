import React, { useEffect, useState } from "react";
import { Banknote, ExternalLink, FileText, Paperclip, Pencil, RotateCcw, Trash2 } from "lucide-react";
import { db, fmtDate, localDate, money, pct, rows, rpc } from "./lib.js";
import { useI18n } from "./i18n.js";
import { useApp } from "./appContext.js";
import { Confirm, Drawer, ErrorNote, plain, useAction, useLoad, useToast } from "./ui.jsx";
import { RECEIPT_ACCEPT, receiptProblem, receiptUrl, uploadReceipt } from "./ExpenseForm.jsx";
import { BillPayments, DueText, PayBadge, PaymentForm } from "./Payments.jsx";

export const canEdit = (x, can) =>
  x.status !== "voided" && (["draft", "rejected"].includes(x.status) ? can("expense.create") : can("expense.void"));

/** Delete with confirmation; the toast offers Undo (restore). */
export function useDeleteExpense() {
  const { t, locale } = useI18n();
  const { changed } = useApp();
  const toast = useToast();
  const [target, setTarget] = useState(null);
  const dialog = target && (
    <Confirm title={t("deleteTitle")} danger confirmLabel={t("deleteConfirm")} onClose={() => setTarget(null)}
      onConfirm={async () => {
        const x = target;
        await rpc("delete_expense", { p_id: x.id });
        changed();
        target.onDone?.();
        toast(t("toastDeleted", { amount: money(x.total_minor, locale) }), {
          action: { label: t("undo"), run: () => rpc("restore_expense", { p_id: x.id }).then(() => { changed(); toast(t("toastRestored")); }, e => toast(e.message, { tone: "error" })) }
        });
      }}>
      <div className="confirm-box">
        <b>{money(target.total_minor, locale)}</b>
        <span>{fmtDate(target.expense_date, locale)} · {target.unit_number ? `${t("truck")} ${target.unit_number}` : t("noTruck")} · {target.vendor_name || "—"}</span>
        <span>{target.description}</span>
      </div>
      <p>{t("deleteMsg")}</p>
    </Confirm>
  );
  return { ask: (x, onDone) => setTarget({ ...x, onDone }), dialog };
}

export function ExpenseDetail({ id, onClose }) {
  const { t, locale } = useI18n();
  const { ctx, can, version, changed, editExpense } = useApp();
  const toast = useToast();
  const del = useDeleteExpense();
  const act = useAction();
  const [paying, setPaying] = useState(false);
  const data = useLoad(async () => {
    const [[x], [e], attachments, payments] = await Promise.all([
      rows(db("expense_list").select("*").eq("id", id)),
      rows(db("expense").select("id,notes,status,paid_minor,created_at,updated_at").eq("id", id)),
      rows(db("attachment").select("*").eq("expense_id", id).order("uploaded_at")),
      rows(db("expense_payment_list").select("*").eq("expense_id", id).order("paid_on").order("created_at"))
    ]);
    if (!x) throw new Error(t("notFound"));
    return { x: { ...x, notes: e?.notes ?? x.notes }, attachments, payments };
  }, [id, version]);

  const x = data.data?.x;
  const deleted = x?.status === "voided";
  const owed = x ? BigInt(x.total_minor) - BigInt(x.paid_minor) : 0n;
  const canPay = x && !deleted && owed > 0n && can("payment.record") && ["approved", "partially_paid"].includes(x.status);

  async function addReceipts(list) {
    const files = [...(list || [])];
    const bad = files.map(f => receiptProblem(f, t) && `${f.name}: ${receiptProblem(f, t)}`).filter(Boolean);
    if (bad.length) return act.setError(plain(bad.join(" · ")));
    const ok = await act.run(async () => {
      for (const f of files) await uploadReceipt(ctx, id, f);
      return true;
    });
    if (ok) {
      toast(t("toastReceiptAdded"));
      changed();
    }
  }

  return (
    <Drawer title={x ? x.description : t("loading")} sub={x ? `${x.number}` : null} onClose={onClose}
      footer={x && (deleted ? (
        can("expense.void") && <button className="btn primary" disabled={act.busy} onClick={async () => {
          if (await act.run(() => rpc("restore_expense", { p_id: id }))) { changed(); toast(t("toastRestored")); }
        }}><RotateCcw size={16} /> {t("restore")}</button>
      ) : (
        <>
          {can("expense.void") && <button className="btn ghost-danger" onClick={() => del.ask(x, onClose)}><Trash2 size={16} /> {t("delete")}</button>}
          <span className="spacer" />
          {canEdit(x, can) && <button className={canPay ? "btn secondary" : "btn primary"} onClick={() => editExpense(x)}><Pencil size={16} /> {t("edit")}</button>}
          {canPay && <button className="btn primary" onClick={() => setPaying(true)}><Banknote size={16} /> {t("recordPayment")}</button>}
        </>
      ))}>
      <ErrorNote error={data.error || act.error} />
      {x && (
        <>
          <div className="detail-amount">
            <b>{money(x.total_minor, locale)}</b>
            {deleted ? <span className="badge red">{t("deleted")}</span> : <PayBadge status={x.pay_status} />}
          </div>
          {!deleted && (
            <div className="pay-facts">
              <span><small>{t("billAmount")}</small><b>{money(x.total_minor, locale)}</b></span>
              <span><small>{t("paidSoFar")}</small><b className="paid">{money(x.paid_minor, locale)}</b></span>
              <span><small>{t("stillOwed")}</small><b className={owed > 0n ? "owed" : ""}>{money(owed.toString(), locale)}</b></span>
              <i className="pay-progress" aria-hidden="true"><i style={{ width: pct(x.paid_minor, x.total_minor) + "%" }} /></i>
            </div>
          )}
          <dl className="detail-list">
            <dt>{t("truck")}</dt><dd><b>{x.unit_number || t("noTruck")}</b></dd>
            <dt>{t("date")}</dt><dd>{fmtDate(x.expense_date, locale, { weekday: "short", month: "short", day: "numeric", year: "numeric" })}</dd>
            <dt>{t("dueDate")}</dt><dd>{x.due_date ? <>{fmtDate(x.due_date, locale)} <DueText due={x.due_date} open={owed.toString()} /></> : <span className="muted">{t("noDueDate")}</span>}</dd>
            <dt>{t("shop")}</dt><dd>{x.vendor_name || "—"}</dd>
            <dt>{t("category")}</dt><dd>{catText(x.category_names) || "—"}</dd>
            <dt>{t("description")}</dt><dd>{x.description}</dd>
            <dt>{t("notes")}</dt><dd className="pre">{x.notes || "—"}</dd>
          </dl>

          {!deleted && <BillPayments bill={x} payments={data.data.payments} onChanged={changed} />}

          <section className="receipts">
            <div className="receipts-head">
              <h3>{t("receipts")} <span className="count">{data.data.attachments.length}</span></h3>
              {!deleted && can("expense.create") && (
                <label className="btn secondary small">
                  <Paperclip size={15} /> {act.busy ? t("uploading") : t("addReceipt")}
                  <input type="file" hidden multiple accept={RECEIPT_ACCEPT} onChange={e => { addReceipts(e.target.files); e.target.value = ""; }} />
                </label>
              )}
            </div>
            {data.data.attachments.length === 0 ? <p className="muted">{t("noReceipts")}</p> : (
              <div className="receipt-grid">
                {data.data.attachments.map(a => <Receipt key={a.id} a={a} />)}
              </div>
            )}
          </section>
          <p className="meta">{t("recordedOn")} {fmtDate(localDate(new Date(x.created_at)), locale)}</p>
        </>
      )}
      {del.dialog}
      {paying && x && <PaymentForm bill={x} onClose={() => setPaying(false)} onSaved={changed} />}
    </Drawer>
  );
}

export const catText = names => (names || "").split(", ").filter(n => n && !/uncategori[sz]ed/i.test(n)).join(", ");

function Receipt({ a }) {
  const { t } = useI18n();
  const [src, setSrc] = useState("");
  const [err, setErr] = useState("");
  const image = (a.content_type || "").startsWith("image/") && a.content_type !== "image/heic";
  useEffect(() => {
    let live = true;
    receiptUrl(a).then(u => live && setSrc(u), e => live && setErr(e.message));
    return () => { live = false; };
  }, [a.id]);
  return (
    <a className="receipt" href={src || undefined} target="_blank" rel="noopener noreferrer" aria-disabled={!src} title={t("openReceipt")}>
      {image && src ? <img src={src} alt={a.file_name} loading="lazy" /> : <span className="receipt-icon"><FileText size={28} /></span>}
      <span className="receipt-name">{a.file_name}</span>
      <small>{err ? t("err_generic") : <><ExternalLink size={11} /> {t("open")}</>}</small>
    </a>
  );
}
