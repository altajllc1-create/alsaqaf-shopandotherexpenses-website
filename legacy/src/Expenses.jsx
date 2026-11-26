import React, { useEffect, useMemo, useState } from "react";
import { Eye, Paperclip, Plus, Search } from "lucide-react";
import { centsToInput, db, money, newKey, rows, rpc, supabase, toCents, today } from "./lib.js";
import { useI18n } from "./i18n.js";
import { ErrorNote, Modal, PageHeader, Status, Tabs, useAction, useLoad } from "./ui.jsx";

const PAGE = 25;

/** Categories, units, vendors and tax rates used by forms. */
export function useRefData(deps = []) {
  return useLoad(async () => {
    const [categories, units, vendors, taxRates] = await Promise.all([
      rows(db("expense_category").select("id,key,group,name_en,name_ar,is_active").order("group").order("name_en")),
      rows(db("unit").select("id,unit_number,status").order("unit_number")),
      rows(db("vendor").select("id,name,is_active").order("name")),
      rows(db("tax_rate").select("id,name,rate_bp").eq("is_active", true).order("name"))
    ]);
    return { categories, units, vendors, taxRates };
  }, deps);
}

export function Expenses({ ctx, can, openExpenseId, onOpenHandled }) {
  const { t, locale } = useI18n();
  const [tab, setTab] = useState("shop");
  const [status, setStatus] = useState("");
  const [q, setQ] = useState("");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const [form, setForm] = useState(null); // { expense? , group }
  const [detail, setDetail] = useState(null);
  const ref = useRefData([form === null]);

  useEffect(() => {
    const h = setTimeout(() => {
      setQuery(q.trim());
      setPage(0);
    }, 250);
    return () => clearTimeout(h);
  }, [q]);

  useEffect(() => {
    if (openExpenseId) {
      setDetail(openExpenseId);
      onOpenHandled?.();
    }
  }, [openExpenseId]);

  const group = tab === "all" ? null : tab;
  const list = useLoad(async () => {
    let qb = db("expense_list").select("*", { count: "exact" });
    if (group) qb = qb.contains("groups", [group]);
    if (status) qb = qb.eq("status", status);
    if (query) qb = qb.ilike("search_text", `%${query.toLowerCase()}%`);
    qb = qb.order("expense_date", { ascending: false }).order("number", { ascending: false }).range(page * PAGE, page * PAGE + PAGE - 1);
    const [{ data, count }, total] = await Promise.all([
      rows(qb),
      rpc("expense_list_total", { p_group: group, p_q: query || null, p_status: status || null })
    ]);
    return { data, count, total };
  }, [group, status, query, page]);

  const counts = useLoad(async () => {
    const c = async g => {
      let qb = db("expense_list").select("id", { count: "exact", head: true }).neq("status", "voided");
      if (g) qb = qb.contains("groups", [g]);
      const { count, error } = await qb;
      if (error) throw new Error(error.message);
      return count;
    };
    const [shop, other, all] = await Promise.all([c("shop"), c("other"), c(null)]);
    return { shop, other, all };
  }, [list.data]);

  const refresh = () => list.reload();
  const pages = Math.max(1, Math.ceil((list.data?.count || 0) / PAGE));

  return (
    <>
      <PageHeader title={t("expenses")} sub={t("expensesSub")}>
        {can("expense.create") && (
          <button className="primary" onClick={() => setForm({ group: group || "shop" })}>
            <Plus size={16} /> {t("addExpense")}
          </button>
        )}
      </PageHeader>

      <section className="panel">
        <Tabs
          value={tab}
          onChange={k => {
            setTab(k);
            setPage(0);
          }}
          items={[
            ["shop", t("shop"), counts.data?.shop],
            ["other", t("other"), counts.data?.other],
            ["all", t("all"), counts.data?.all]
          ]}
        />

        <div className="history-tools">
          <div className="search">
            <Search size={16} />
            <input placeholder={t("search")} value={q} onChange={e => setQ(e.target.value)} />
          </div>
          <select className="compact" value={status} onChange={e => { setStatus(e.target.value); setPage(0); }}>
            <option value="">{t("allStatuses")}</option>
            {["draft", "submitted", "approved", "rejected", "partially_paid", "paid", "voided"].map(s => (
              <option key={s} value={s}>{t(`st_${s}`)}</option>
            ))}
          </select>
          <b>
            {t("sectionTotal")}: {money(list.data?.total?.total_minor, locale)}
          </b>
        </div>

        <ErrorNote error={list.error} />

        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>{t("date")}</th>
                <th>{t("number")}</th>
                <th>{t("unit")}</th>
                <th>{t("vendor")}</th>
                {tab === "all" && <th>{t("category")}</th>}
                <th>{t("description")}</th>
                <th className="num">{t("amount")}</th>
                <th>{t("status")}</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {(list.data?.data || []).map(x => (
                <tr key={x.id} className="clickable" onClick={() => setDetail(x.id)}>
                  <td>{x.expense_date}</td>
                  <td className="mono">{x.number}</td>
                  <td>{x.unit_number || "—"}</td>
                  <td>{x.vendor_name || "—"}</td>
                  {tab === "all" && <td>{(x.groups || []).map(g => t(g)).join(", ")}</td>}
                  <td>
                    {x.description}
                    {x.attachment_count > 0 && <Paperclip size={12} className="inline-icon" />}
                  </td>
                  <td className="num">
                    <b>{money(x.total_minor, locale)}</b>
                    {x.status === "partially_paid" && <small className="sub">{t("open")}: {money(x.open_minor, locale)}</small>}
                  </td>
                  <td><Status value={x.status} /></td>
                  <td>
                    <button className="icon-action" title={t("open")} onClick={e => { e.stopPropagation(); setDetail(x.id); }}>
                      <Eye size={15} />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!list.loading && !(list.data?.data || []).length && <div className="empty">{t("noExpenses")}</div>}
        </div>

        {pages > 1 && (
          <div className="pager">
            <button className="secondary" disabled={page === 0} onClick={() => setPage(p => p - 1)}>{t("prev")}</button>
            <span>{page + 1} / {pages}</span>
            <button className="secondary" disabled={page + 1 >= pages} onClick={() => setPage(p => p + 1)}>{t("next")}</button>
          </div>
        )}
      </section>

      {form && (
        <ExpenseForm
          ctx={ctx}
          can={can}
          ref_={ref}
          initial={form}
          onClose={() => setForm(null)}
          onSaved={e => {
            setForm(null);
            refresh();
            setDetail(e.id);
          }}
        />
      )}
      {detail && (
        <ExpenseDetail
          id={detail}
          ctx={ctx}
          can={can}
          onClose={() => setDetail(null)}
          onChanged={refresh}
          onEdit={e => {
            setDetail(null);
            setForm({ expense: e });
          }}
        />
      )}
    </>
  );
}

// ------------------------------------------------------------------ form

function blankLine(categoryId = "") {
  return { category_id: categoryId, description: "", quantity: "1", price: "", tax_rate_id: "" };
}

export function ExpenseForm({ ctx, can, ref_, initial, onClose, onSaved }) {
  const { t, locale } = useI18n();
  const e0 = initial.expense;
  const cats = (ref_.data?.categories || []).filter(c => c.is_active);
  const defaultCat = cats.find(c => c.group === (initial.group || "shop"))?.id || "";
  const [h, setH] = useState(() => ({
    expense_date: e0?.expense_date || today(),
    unit_id: e0?.unit_id || "",
    vendor_id: e0?.vendor_id || "",
    description: e0?.description || ""
  }));
  const [itemised, setItemised] = useState(() => (e0?.lines?.length || 0) > 1 || !!e0?.lines?.some(l => l.tax_rate_id));
  const [lines, setLines] = useState(() =>
    e0?.lines?.length
      ? e0.lines.map(l => ({
          category_id: l.category_id,
          description: l.description || "",
          quantity: String(Number(l.quantity)),
          price: centsToInput(l.unit_price_minor),
          tax_rate_id: l.tax_rate_id || ""
        }))
      : [blankLine(defaultCat)]
  );
  const [file, setFile] = useState(null);
  const [newUnit, setNewUnit] = useState(null);
  const [newVendor, setNewVendor] = useState(null);
  const act = useAction();

  useEffect(() => {
    if (!lines[0].category_id && defaultCat) setLines(ls => [{ ...ls[0], category_id: defaultCat }, ...ls.slice(1)]);
  }, [defaultCat]);

  const setLine = (i, patch) => setLines(ls => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));

  const preview = useMemo(() => {
    let total = 0n;
    for (const l of lines) {
      const c = toCents(l.price);
      if (c === null) return null;
      const q = Number(l.quantity || 1);
      const net = BigInt(Math.round(q * Number(c)));
      const rate = (ref_.data?.taxRates || []).find(r => r.id === l.tax_rate_id)?.rate_bp || 0;
      total += net + BigInt(Math.round((Number(net) * rate) / 10000));
    }
    return total.toString();
  }, [lines, ref_.data]);

  async function save(submit) {
    await act.run(async () => {
      let unitId = h.unit_id;
      let vendorId = h.vendor_id;
      if (newUnit?.unit_number) unitId = (await rpc("register_unit", { p: { unit_number: newUnit.unit_number } })).id;
      if (newVendor?.name) vendorId = (await rpc("register_vendor", { p: { name: newVendor.name } })).id;
      const payloadLines = lines.map((l, i) => {
        const cents = toCents(l.price);
        if (cents === null || cents === "0") throw new Error(`${t("amount")} (${i + 1})`);
        if (!l.category_id) throw new Error(`${t("category")} (${i + 1})`);
        return {
          category_id: l.category_id,
          unit_price_minor: cents,
          quantity: itemised ? String(l.quantity || "1") : "1",
          ...(itemised && l.description ? { description: l.description } : {}),
          ...(itemised && l.tax_rate_id ? { tax_rate_id: l.tax_rate_id } : {})
        };
      });
      const body = {
        expense_date: h.expense_date,
        description: h.description,
        unit_id: unitId || null,
        vendor_id: vendorId || null,
        lines: payloadLines
      };
      let e;
      if (e0) {
        e = await rpc("update_expense_draft", { p_id: e0.id, p_expected_version: e0.version, p: body });
        if (submit) e = await rpc("submit_expense", { p_id: e.id });
      } else {
        e = await rpc("create_expense", { p: { ...body, submit, idempotency_key: newKey() } });
      }
      if (file) await uploadReceipt(ctx, e.id, file);
      onSaved(e);
    });
  }

  const unitSelect = (
    <label>
      {t("unit")}
      {newUnit ? (
        <input autoFocus placeholder="Unit #" value={newUnit.unit_number} onChange={e => setNewUnit({ unit_number: e.target.value })} />
      ) : (
        <select value={h.unit_id} onChange={e => (e.target.value === "__new" ? setNewUnit({ unit_number: "" }) : setH({ ...h, unit_id: e.target.value }))}>
          <option value="">{t("none")}</option>
          {(ref_.data?.units || []).map(u => <option key={u.id} value={u.id}>{u.unit_number}</option>)}
          {can("unit.manage") && <option value="__new">{t("addNewUnit")}</option>}
        </select>
      )}
    </label>
  );
  const vendorSelect = (
    <label>
      {t("vendor")}
      {newVendor ? (
        <input autoFocus placeholder={t("name")} value={newVendor.name} onChange={e => setNewVendor({ name: e.target.value })} />
      ) : (
        <select value={h.vendor_id} onChange={e => (e.target.value === "__new" ? setNewVendor({ name: "" }) : setH({ ...h, vendor_id: e.target.value }))}>
          <option value="">{t("none")}</option>
          {(ref_.data?.vendors || []).filter(v => v.is_active || v.id === h.vendor_id).map(v => <option key={v.id} value={v.id}>{v.name}</option>)}
          {can("vendor.manage") && <option value="__new">{t("addNewVendor")}</option>}
        </select>
      )}
    </label>
  );
  const catName = c => (locale === "ar" ? c.name_ar : c.name_en);
  const catOptions = (
    <>
      {["shop", "other"].map(g => (
        <optgroup key={g} label={t(g)}>
          {cats.filter(c => c.group === g).map(c => <option key={c.id} value={c.id}>{catName(c)}</option>)}
        </optgroup>
      ))}
    </>
  );

  return (
    <Modal title={e0 ? `${t("editExpense")} ${e0.number}` : t("newExpense")} onClose={onClose} wide={itemised}>
      <form onSubmit={e => { e.preventDefault(); save(false); }}>
        <div className="form-grid">
          <label>
            {t("date")}
            <input type="date" value={h.expense_date} onChange={e => setH({ ...h, expense_date: e.target.value })} required />
          </label>
          {unitSelect}
        </div>
        {vendorSelect}

        {!itemised ? (
          <div className="form-grid">
            <label>
              {t("category")}
              <select value={lines[0].category_id} onChange={e => setLine(0, { category_id: e.target.value })} required>
                {catOptions}
              </select>
            </label>
            <label>
              {t("amountUsd")}
              <input inputMode="decimal" placeholder="0.00" value={lines[0].price} onChange={e => setLine(0, { price: e.target.value })} required />
            </label>
          </div>
        ) : (
          <div className="lines-editor">
            {lines.map((l, i) => (
              <div className="line-row" key={i}>
                <select value={l.category_id} onChange={e => setLine(i, { category_id: e.target.value })}>{catOptions}</select>
                <input placeholder={t("description")} value={l.description} onChange={e => setLine(i, { description: e.target.value })} />
                <input className="qty" inputMode="decimal" title={t("quantity")} value={l.quantity} onChange={e => setLine(i, { quantity: e.target.value })} />
                <input className="price" inputMode="decimal" placeholder={t("unitPrice")} value={l.price} onChange={e => setLine(i, { price: e.target.value })} />
                <select value={l.tax_rate_id} onChange={e => setLine(i, { tax_rate_id: e.target.value })}>
                  <option value="">{t("noTax")}</option>
                  {(ref_.data?.taxRates || []).map(r => <option key={r.id} value={r.id}>{r.name}</option>)}
                </select>
                {lines.length > 1 && (
                  <button type="button" className="icon-action" onClick={() => setLines(ls => ls.filter((_, j) => j !== i))}>×</button>
                )}
              </div>
            ))}
            <button type="button" className="add-line" onClick={() => setLines(ls => [...ls, blankLine(ls[ls.length - 1].category_id)])}>
              <Plus size={13} /> {t("addLine")}
            </button>
          </div>
        )}
        <label className="check-label">
          <input type="checkbox" checked={itemised} onChange={e => setItemised(e.target.checked)} /> {t("itemised")}
        </label>

        <label>
          {t("description")}
          <textarea rows="3" value={h.description} onChange={e => setH({ ...h, description: e.target.value })} required />
        </label>

        <label>
          {t("receipt")}
          <input type="file" accept="image/jpeg,image/png,image/heic,application/pdf" onChange={e => setFile(e.target.files?.[0] || null)} />
        </label>

        {preview && <div className="preview-total">{t("total")}: <b>{money(preview, locale)}</b></div>}
        <ErrorNote error={act.error} />

        <div className="modal-actions">
          <button type="button" className="secondary" onClick={onClose}>{t("cancel")}</button>
          <button className="secondary strong" disabled={act.busy}>{act.busy ? t("saving") : t("saveDraft")}</button>
          {can("expense.submit") && (
            <button type="button" className="primary" disabled={act.busy} onClick={() => save(true)}>
              {t("submitApproval")}
            </button>
          )}
        </div>
      </form>
    </Modal>
  );
}

export async function uploadReceipt(ctx, expenseId, file) {
  if (file.size > 10 * 1024 * 1024) throw new Error("Receipt is larger than 10 MB");
  const safe = file.name.replace(/[^\w.-]+/g, "_").slice(-80);
  const path = `${ctx.tenant.id}/${expenseId}/${Date.now()}-${safe}`;
  const { error } = await supabase.storage.from("receipts").upload(path, file, { contentType: file.type, upsert: false });
  if (error) throw new Error(error.message);
  const buf = await file.arrayBuffer();
  const digest = await crypto.subtle.digest("SHA-256", buf);
  const sha = [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, "0")).join("");
  await rpc("add_attachment", {
    p_expense: expenseId,
    p_storage_key: path,
    p_file_name: file.name,
    p_content_type: file.type,
    p_byte_size: file.size,
    p_sha256: sha
  });
}

// ------------------------------------------------------------------ detail

export function ExpenseDetail({ id, ctx, can, onClose, onChanged, onEdit }) {
  const { t, locale } = useI18n();
  const [prompt, setPrompt] = useState(null); // 'reject' | 'void'
  const [reason, setReason] = useState("");
  const [pay, setPay] = useState(false);
  const act = useAction();

  const d = useLoad(async () => {
    const [e] = await rows(db("expense").select("*").eq("id", id));
    if (!e) throw new Error("Expense not found");
    const [lines, attachments, events, allocations, unit, vendor, cats] = await Promise.all([
      rows(db("expense_line").select("*").eq("expense_id", id).order("line_no")),
      rows(db("attachment").select("*").eq("expense_id", id).order("uploaded_at")),
      rows(db("domain_event").select("seq,event_type,payload,actor_id,occurred_at").eq("stream_id", id).order("seq")),
      rows(db("payment_allocation").select("amount_minor, payment(id,method,reference,paid_on,voided_at)").eq("expense_id", id)),
      e.unit_id ? rows(db("unit").select("unit_number").eq("id", e.unit_id)) : [],
      e.vendor_id ? rows(db("vendor").select("name").eq("id", e.vendor_id)) : [],
      rows(db("expense_category").select("id,name_en,name_ar"))
    ]);
    let postings = [];
    if (can("report.read")) {
      postings = await rows(
        db("journal_line").select("debit_minor,credit_minor, account(code,name_en), entry:journal_entry(posting_date,memo)").eq("expense_id", id)
      );
    }
    return { e, lines, attachments, events, allocations, unit: unit[0], vendor: vendor[0], cats, postings };
  }, [id]);

  async function command(name, args) {
    const ok = await act.run(() => rpc(name, args));
    if (ok !== undefined) {
      setPrompt(null);
      setReason("");
      d.reload();
      onChanged();
    }
  }

  async function openReceipt(a) {
    const { data, error } = await supabase.storage.from("receipts").createSignedUrl(a.storage_key, 300);
    if (error) return act.setError(error.message);
    window.open(data.signedUrl, "_blank", "noopener");
  }

  const e = d.data?.e;
  const catName = cid => {
    const c = d.data?.cats.find(x => x.id === cid);
    return c ? (locale === "ar" ? c.name_ar : c.name_en) : "";
  };
  const mine = e && e.created_by === ctx.user_id;

  return (
    <Modal title={e ? `${e.number}` : "…"} sub={e?.description} onClose={onClose} wide>
      <ErrorNote error={d.error || act.error} />
      {e && (
        <>
          <div className="detail-head">
            <div><small>{t("status")}</small><span><Status value={e.status} /></span></div>
            <div><small>{t("date")}</small><b>{e.expense_date}</b></div>
            <div><small>{t("unit")}</small><b>{d.data.unit?.unit_number || "—"}</b></div>
            <div><small>{t("vendor")}</small><b>{d.data.vendor?.name || "—"}</b></div>
            <div><small>{t("total")}</small><b>{money(e.total_minor, locale)}</b></div>
            <div><small>{t("paid")}</small><b>{money(e.paid_minor, locale)}</b></div>
          </div>
          {e.rejection_reason && e.status === "rejected" && <div className="notice">{t("reject")}: {e.rejection_reason}</div>}
          {e.void_reason && <div className="notice">{t("void")}: {e.void_reason}</div>}

          <div className="detail-actions">
            {["draft", "rejected"].includes(e.status) && can("expense.create") && (mine || can("expense.read_all")) && (
              <button className="secondary strong" onClick={() => onEdit({ ...e, lines: d.data.lines })}>{t("edit")}</button>
            )}
            {e.status === "draft" && can("expense.submit") && (
              <button className="primary" disabled={act.busy} onClick={() => command("submit_expense", { p_id: e.id })}>{t("submit")}</button>
            )}
            {e.status === "submitted" && can("expense.approve") && (
              <>
                <button className="primary" disabled={act.busy} onClick={() => command("approve_expense", { p_id: e.id })}>{t("approve")}</button>
                <button className="secondary strong" onClick={() => setPrompt("reject")}>{t("reject")}</button>
              </>
            )}
            {["approved", "partially_paid"].includes(e.status) && can("payment.record") && (
              <button className="primary" onClick={() => setPay(true)}>{t("recordPayment")}</button>
            )}
            {e.status !== "voided" && Number(e.paid_minor) === 0 && can("expense.void") && (
              <button className="secondary danger" onClick={() => setPrompt("void")}>{t("void")}</button>
            )}
            {can("expense.create") && e.status !== "voided" && (
              <label className="secondary upload">
                <Paperclip size={13} /> {t("uploadReceipt")}
                <input
                  type="file"
                  hidden
                  accept="image/jpeg,image/png,image/heic,application/pdf"
                  onChange={async ev => {
                    const f = ev.target.files?.[0];
                    if (f && (await act.run(() => uploadReceipt(ctx, e.id, f))) !== undefined) d.reload();
                  }}
                />
              </label>
            )}
          </div>

          {prompt && (
            <form className="reason-box" onSubmit={ev => { ev.preventDefault(); command(prompt === "reject" ? "reject_expense" : "void_expense", { p_id: e.id, p_reason: reason }); }}>
              <label>
                {t("reason")}
                <input autoFocus value={reason} onChange={ev => setReason(ev.target.value)} required minLength={3} />
              </label>
              <button className={prompt === "void" ? "primary danger" : "primary"} disabled={act.busy}>{t(prompt)}</button>
              <button type="button" className="secondary" onClick={() => setPrompt(null)}>{t("cancel")}</button>
            </form>
          )}

          <h3>{t("lines")}</h3>
          <table className="compact-table">
            <thead><tr><th>#</th><th>{t("category")}</th><th>{t("description")}</th><th className="num">{t("quantity")}</th><th className="num">{t("unitPrice")}</th><th className="num">{t("tax")}</th><th className="num">{t("total")}</th></tr></thead>
            <tbody>
              {d.data.lines.map(l => (
                <tr key={l.id}>
                  <td>{l.line_no}</td><td>{catName(l.category_id)}</td><td>{l.description || ""}</td>
                  <td className="num">{Number(l.quantity)}</td><td className="num">{money(l.unit_price_minor, locale)}</td>
                  <td className="num">{money(l.tax_minor, locale)}</td><td className="num"><b>{money(l.total_minor, locale)}</b></td>
                </tr>
              ))}
            </tbody>
          </table>

          {d.data.attachments.length > 0 && (
            <>
              <h3>{t("receipts")}</h3>
              <ul className="plain-list">
                {d.data.attachments.map(a => (
                  <li key={a.id}><button className="text-link" onClick={() => openReceipt(a)}><Paperclip size={12} /> {a.file_name}</button> <small>{Math.round(a.byte_size / 1024)} KB</small></li>
                ))}
              </ul>
            </>
          )}

          {d.data.allocations.length > 0 && (
            <>
              <h3>{t("paymentsHdr")}</h3>
              <ul className="plain-list">
                {d.data.allocations.map((a, i) => (
                  <li key={i}>
                    {a.payment.paid_on} · {t(`m_${a.payment.method}`)} {a.payment.reference || ""} · <b>{money(a.amount_minor, locale)}</b>
                    {a.payment.voided_at && <span className="status st-voided">{t("st_voided")}</span>}
                    {!a.payment.voided_at && can("payment.void") && <VoidPayment id={a.payment.id} onDone={() => { d.reload(); onChanged(); }} />}
                  </li>
                ))}
              </ul>
            </>
          )}

          <h3>{t("history")}</h3>
          <ol className="timeline">
            {d.data.events.map(ev => (
              <li key={ev.seq}>
                <b>{ev.event_type.replace(/([a-z])([A-Z])/g, "$1 $2")}</b>
                <small>{new Date(ev.occurred_at).toLocaleString(locale === "ar" ? "ar" : "en-US")}</small>
                {ev.payload?.reason && <small> — {ev.payload.reason}</small>}
                {ev.payload?.self_approved && <small> (self-approved)</small>}
              </li>
            ))}
          </ol>

          {d.data.postings.length > 0 && (
            <>
              <h3>{t("ledger")}</h3>
              <table className="compact-table">
                <tbody>
                  {d.data.postings.map((p, i) => (
                    <tr key={i}>
                      <td>{p.entry.posting_date}</td><td>{p.account.code} {p.account.name_en}</td>
                      <td className="num">{Number(p.debit_minor) ? money(p.debit_minor, locale) : ""}</td>
                      <td className="num">{Number(p.credit_minor) ? money(p.credit_minor, locale) : ""}</td>
                      <td><small>{p.entry.memo}</small></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
        </>
      )}
      {pay && e && (
        <QuickPayment
          expense={e}
          onClose={() => setPay(false)}
          onDone={() => { setPay(false); d.reload(); onChanged(); }}
        />
      )}
    </Modal>
  );
}

function VoidPayment({ id, onDone }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const act = useAction();
  if (!open) return <button className="text-link danger" onClick={() => setOpen(true)}>{t("voidPayment")}</button>;
  return (
    <form className="inline-form" onSubmit={async e => { e.preventDefault(); if ((await act.run(() => rpc("void_payment", { p_id: id, p_reason: reason }))) !== undefined) onDone(); }}>
      <input autoFocus placeholder={t("reason")} value={reason} onChange={e => setReason(e.target.value)} minLength={3} required />
      <button className="primary danger" disabled={act.busy}>{t("void")}</button>
      <ErrorNote error={act.error} />
    </form>
  );
}

function QuickPayment({ expense, onClose, onDone }) {
  const { t, locale } = useI18n();
  const open = (BigInt(expense.total_minor) - BigInt(expense.paid_minor)).toString();
  const [f, setF] = useState({ method: "check", reference: "", paid_on: today(), amount: centsToInput(open) });
  const act = useAction();
  async function save(ev) {
    ev.preventDefault();
    await act.run(async () => {
      const cents = toCents(f.amount);
      if (!cents || cents === "0") throw new Error(t("amount"));
      await rpc("record_payment", {
        p: {
          method: f.method,
          reference: f.reference || null,
          paid_on: f.paid_on,
          vendor_id: expense.vendor_id || null,
          idempotency_key: newKey(),
          allocations: [{ expense_id: expense.id, amount_minor: cents }]
        }
      });
      onDone();
    });
  }
  return (
    <Modal title={`${t("recordPayment")} · ${expense.number}`} sub={`${t("open")}: ${money(open, locale)}`} onClose={onClose}>
      <form onSubmit={save}>
        <div className="form-grid">
          <label>{t("method")}
            <select value={f.method} onChange={e => setF({ ...f, method: e.target.value })}>
              {["cash", "check", "ach", "card"].map(m => <option key={m} value={m}>{t(`m_${m}`)}</option>)}
            </select>
          </label>
          <label>{t("paidOn")}<input type="date" value={f.paid_on} onChange={e => setF({ ...f, paid_on: e.target.value })} required /></label>
        </div>
        <label>{t("reference")}<input value={f.reference} onChange={e => setF({ ...f, reference: e.target.value })} /></label>
        <label>{t("amountUsd")}<input inputMode="decimal" value={f.amount} onChange={e => setF({ ...f, amount: e.target.value })} required /></label>
        <ErrorNote error={act.error} />
        <div className="modal-actions">
          <button type="button" className="secondary" onClick={onClose}>{t("cancel")}</button>
          <button className="primary" disabled={act.busy}>{t("savePayment")}</button>
        </div>
      </form>
    </Modal>
  );
}
