import React, { useMemo, useState } from "react";
import { ArrowLeft, Mail, MapPin, Pencil, Phone, Plus, Search, Store, Tags, Trash2 } from "lucide-react";
import { money, rpc, today } from "./lib.js";
import { ExpenseList, EMPTY_FILTERS } from "./Expenses.jsx";
import { PaymentList } from "./Payments.jsx";
import { useI18n } from "./i18n.js";
import { useApp } from "./appContext.js";
import { Confirm, Empty, ErrorNote, Modal, PageHeader, Skeleton, Stat, plain, useAction, useLoad, useToast } from "./ui.jsx";

const big = v => BigInt(v || 0);

export function ShopsPage() {
  const { t } = useI18n();
  const { can } = useApp();
  const [tab, setTab] = useState("shops");
  const [adding, setAdding] = useState(false);
  const canShops = can("vendor.manage");
  const canCats = can("category.manage");
  return (
    <>
      <PageHeader title={t("shops")} sub={tab === "shops" ? t("shopsSub") : t("categoriesSub")}>
        {tab === "shops" && canShops && <button className="btn primary" onClick={() => setAdding(true)}><Plus /> {t("addShop")}</button>}
        {tab === "categories" && canCats && <button className="btn primary" onClick={() => setAdding(true)}><Plus /> {t("addCategory")}</button>}
      </PageHeader>
      <div className="tabs" role="tablist">
        <button role="tab" aria-selected={tab === "shops"} className={tab === "shops" ? "tab active" : "tab"} onClick={() => { setTab("shops"); setAdding(false); }}>{t("shopsTab")}</button>
        <button role="tab" aria-selected={tab === "categories"} className={tab === "categories" ? "tab active" : "tab"} onClick={() => { setTab("categories"); setAdding(false); }}>{t("categoriesTab")}</button>
      </div>
      {tab === "shops" ? <ShopList adding={adding} setAdding={setAdding} /> : <CategoryList adding={adding} setAdding={setAdding} />}
    </>
  );
}

// ------------------------------------------------------------- shops

function ShopList({ adding, setAdding }) {
  const { t, locale } = useI18n();
  const { can, ref, version, go, changed } = useApp();
  const toast = useToast();
  const [q, setQ] = useState("");
  const [edit, setEdit] = useState(null);
  const [del, setDel] = useState(null);
  const y = today().slice(0, 4);
  const spend = useLoad(async () => {
    const [year, bal] = await Promise.all([
      rpc("expense_report", { p_dim: "vendor", p_from: `${y}-01-01`, p_to: `${y}-12-31` }),
      rpc("vendor_balances", { p_today: today() })
    ]);
    return { year: Object.fromEntries(year.map(r => [r.key, r])), bal: Object.fromEntries(bal.map(r => [r.vendor_id, r])) };
  }, [version]);

  const shops = useMemo(() => {
    const s = spend.data;
    return ref.vendors
      .filter(v => !q.trim() || v.name.toLowerCase().includes(q.trim().toLowerCase()))
      .map(v => {
        const b = s?.bal[v.id];
        return { ...v, year: s?.year[v.id]?.total_minor || "0", all: b?.total_minor || "0", count: Number(b?.count || 0),
          open: b?.open_minor || "0", overdue: Number(b?.overdue_count || 0) };
      })
      .sort((a, b) => (big(b.year) === big(a.year) ? (big(b.all) > big(a.all) ? 1 : big(b.all) < big(a.all) ? -1 : a.name.localeCompare(b.name)) : big(b.year) > big(a.year) ? 1 : -1));
  }, [ref.vendors, spend.data, q]);

  async function remove(v) {
    await rpc("delete_vendor", { p_id: v.id });
    changed();
    toast(t("toastShopDeleted", { shop: v.name }), {
      action: { label: t("undo"), run: async () => { await rpc("restore_vendor", { p_id: v.id }); changed(); toast(t("toastShopRestored", { shop: v.name })); } }
    });
  }

  return (
    <>
      <ErrorNote error={spend.error} />
      <section className="card">
        <div className="toolbar">
          <div className="search-box narrow">
            <Search />
            <input type="search" placeholder={t("findShop")} value={q} onChange={e => setQ(e.target.value)} aria-label={t("findShop")} />
          </div>
          <span className="hint push">{t("clickShopHint")}</span>
        </div>
        {!spend.data ? <Skeleton rows={6} /> : shops.length === 0 ? <Empty icon={Store} title={t("noShops")} /> : (
          <div className="table-wrap">
            <table className="shop-table">
              <thead>
                <tr><th>{t("shop")}</th><th>{t("phone")}</th><th className="num">{t("thisYear")}</th><th className="num">{t("allTime")}</th><th className="num">{t("stillOwed")}</th><th className="num">{t("billsCol")}</th><th /></tr>
              </thead>
              <tbody>
                {shops.map(v => (
                  <tr key={v.id} onClick={() => go(`shops/${v.id}`)}>
                    <td data-label={t("shop")}><b>{v.name}</b>{!v.is_active && <span className="badge">{t("notUsed")}</span>}</td>
                    <td data-label={t("phone")}>{v.phone ? <a href={`tel:${v.phone}`} onClick={e => e.stopPropagation()}>{v.phone}</a> : <span className="muted">—</span>}</td>
                    <td className="num" data-label={t("thisYear")}><b>{money(v.year, locale)}</b></td>
                    <td className="num" data-label={t("allTime")}>{money(v.all, locale)}</td>
                    <td className="num" data-label={t("stillOwed")}>
                      {big(v.open) > 0n ? <b className="owed">{money(v.open, locale)}</b> : <span className="muted">—</span>}
                      {v.overdue > 0 && <span className="badge red">{t("overdueN", { n: v.overdue })}</span>}
                    </td>
                    <td className="num" data-label={t("expensesCol")}>{v.count}</td>
                    <td className="c-actions" onClick={e => e.stopPropagation()}>
                      {can("vendor.manage") && (
                        <div className="row-actions">
                          <button className="icon-btn" title={t("edit")} aria-label={`${t("edit")} ${v.name}`} onClick={() => setEdit(v)}><Pencil /></button>
                          <button className="icon-btn danger" title={t("deleteShop")} aria-label={`${t("delete")} ${v.name}`} onClick={() => setDel(v)}><Trash2 /></button>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {(edit || adding) && <ShopForm row={edit || {}} onClose={() => { setEdit(null); setAdding(false); }} />}
      {del && (
        <Confirm title={t("deleteShopTitle", { shop: del.name })} confirmLabel={t("deleteShop")} danger onClose={() => setDel(null)} onConfirm={() => remove(del)}>
          <p>{t(del.count ? "deleteShopMsg" : "deleteShopMsgNone", { shop: del.name, count: del.count, amount: money(del.all, locale) })}</p>
        </Confirm>
      )}
    </>
  );
}

export function ShopForm({ row, onClose }) {
  const { t } = useI18n();
  const { changed } = useApp();
  const toast = useToast();
  const [f, setF] = useState({ name: row.name || "", phone: row.phone || "", email: row.email || "", terms: String(row.payment_terms_days || ""),
    address: row.address || "", notes: row.notes || "", is_active: row.id ? row.is_active : true });
  const act = useAction();
  async function save(e) {
    e.preventDefault();
    const terms = f.terms.trim() === "" ? 0 : Number(f.terms);
    if (!Number.isInteger(terms) || terms < 0 || terms > 365) return act.setError(plain(t("v_terms")));
    const p = { name: f.name.trim(), phone: f.phone.trim(), email: f.email.trim(), payment_terms_days: String(terms),
      address: f.address.trim(), notes: f.notes.trim(), ...(row.id ? { is_active: f.is_active } : {}) };
    if (await act.run(() => rpc(row.id ? "update_vendor" : "register_vendor", row.id ? { p_id: row.id, p } : { p }))) {
      changed();
      toast(row.id ? t("toastShopSaved") : t("toastShopAdded", { shop: p.name }));
      onClose();
    }
  }
  return (
    <Modal title={row.id ? `${t("editShop")} · ${row.name}` : t("addShop")} onClose={onClose} size="small"
      footer={<><button type="button" className="btn secondary" onClick={onClose}>{t("cancel")}</button><button form="shop-form" className="btn primary" disabled={act.busy}>{act.busy ? t("saving") : t("save")}</button></>}>
      <form id="shop-form" onSubmit={save}>
        <label className="field"><span className="field-label">{t("f_name")} <i>*</i></span>
          <input value={f.name} required autoFocus onChange={e => setF({ ...f, name: e.target.value })} />
        </label>
        <div className="grid-2">
          <label className="field"><span className="field-label">{t("phone")} <em>{t("optional")}</em></span>
            <input type="tel" value={f.phone} onChange={e => setF({ ...f, phone: e.target.value })} />
          </label>
          <label className="field"><span className="field-label">{t("emailShort")} <em>{t("optional")}</em></span>
            <input type="email" value={f.email} onChange={e => setF({ ...f, email: e.target.value })} />
          </label>
        </div>
        <label className="field"><span className="field-label">{t("payTerms")} <em>{t("optional")}</em></span>
          <span className="with-unit"><input inputMode="numeric" value={f.terms} placeholder="0" onChange={e => setF({ ...f, terms: e.target.value.replace(/[^0-9]/g, "") })} /><span>{t("days")}</span></span>
          <small className="hint">{t("payTermsHint")}</small>
        </label>
        <label className="field"><span className="field-label">{t("address")} <em>{t("optional")}</em></span>
          <input value={f.address} maxLength={500} onChange={e => setF({ ...f, address: e.target.value })} />
        </label>
        <label className="field"><span className="field-label">{t("notes")} <em>{t("optional")}</em></span>
          <textarea rows="2" value={f.notes} maxLength={2000} onChange={e => setF({ ...f, notes: e.target.value })} />
        </label>
        {row.id && (
          <label className="check"><input type="checkbox" checked={f.is_active} onChange={e => setF({ ...f, is_active: e.target.checked })} /> <span>{t("f_is_active")}</span></label>
        )}
      </form>
      <ErrorNote error={act.error} />
    </Modal>
  );
}

// ------------------------------------------------------------- one shop

export function ShopDetail({ id }) {
  const { t, locale } = useI18n();
  const { can, ref, version, go } = useApp();
  const [editing, setEditing] = useState(false);
  const data = useLoad(async () => {
    const all = await rpc("vendor_balances", { p_today: today() });
    return { bal: all.find(b => b.vendor_id === id) || null };
  }, [id, version]);
  const v = ref.vendors.find(x => x.id === id);
  const b = data.data?.bal;
  const back = <button className="back-link" onClick={() => go("shops")}><ArrowLeft size={16} /> {t("allShopsBack")}</button>;
  if (!v && ref.loaded) return <><PageHeader title={t("shopNotFound")} back={back} /></>;
  if (!v) return <Skeleton />;
  const initial = { ...EMPTY_FILTERS, period: { ...EMPTY_FILTERS.period } };
  return (
    <>
      <PageHeader title={v.name} back={back}
        sub={<span className="shop-contact">
          {v.phone && <a href={`tel:${v.phone}`}><Phone size={13} /> {v.phone}</a>}
          {v.email && <a href={`mailto:${v.email}`}><Mail size={13} /> {v.email}</a>}
          {v.address && <span><MapPin size={13} /> {v.address}</span>}
          <span>{v.payment_terms_days > 0 ? t("termsN", { n: v.payment_terms_days }) : t("termsNone")}</span>
        </span>}>
        {can("vendor.manage") && <button className="btn secondary" onClick={() => setEditing(true)}><Pencil size={16} /> {t("editShop")}</button>}
      </PageHeader>
      {v.notes && <p className="shop-notes pre">{v.notes}</p>}
      <ErrorNote error={data.error} />
      <div className="stats">
        <Stat label={t("totalSpentShop")} value={b ? money(b.total_minor, locale) : data.data ? money(0, locale) : "…"}
          sub={b ? `${b.count} ${Number(b.count) === 1 ? t("billOne") : t("billMany")}` : ""} onClick={() => go("expenses", { vendor: id })} />
        <Stat label={t("totalPaidAll")} value={b ? money(b.paid_minor, locale) : "…"} sub={t("seePayments")} onClick={() => go("payments", { vendor: id })} />
        <Stat label={t("stillOwed")} value={b ? money(b.open_minor, locale) : "…"} tone={b && big(b.open_minor) > 0n ? "owed" : ""}
          sub={t("seeUnpaid")} onClick={() => go("expenses", { vendor: id, pay: "unpaid" })} />
        <Stat label={t("overdueLabel")} value={b ? money(b.overdue_minor, locale) : "…"} tone={b && Number(b.overdue_count) > 0 ? "danger" : ""}
          sub={b ? `${b.overdue_count} ${Number(b.overdue_count) === 1 ? t("billOne") : t("billMany")}` : ""} onClick={() => go("expenses", { vendor: id, pay: "overdue" })} />
      </div>
      <ExpenseList key={`e-${id}`} initial={initial} fixedVendor={id} title={t("billHistory")} />
      <PaymentList key={`p-${id}`} fixedVendor={id} title={t("paymentsToShop")} />
      {editing && <ShopForm row={v} onClose={() => setEditing(false)} />}
    </>
  );
}

// ------------------------------------------------------------- categories

const isCatchAll = c => /uncategori/.test(c.key);

function CategoryList({ adding, setAdding }) {
  const { t, locale } = useI18n();
  const { can, ref, version, changed } = useApp();
  const toast = useToast();
  const [del, setDel] = useState(null);
  const used = useLoad(async () => Object.fromEntries((await rpc("expense_report", { p_dim: "category" })).map(r => [r.key, r])), [version]);
  const name = c => (locale === "ar" ? c.name_ar : c.name_en);
  const list = ref.categories.filter(c => c.is_active && !isCatchAll(c));

  async function remove(c) {
    await rpc("set_category_active", { p_id: c.id, p_active: false });
    changed();
    toast(t("toastCatRemoved", { cat: name(c) }), {
      action: { label: t("undo"), run: async () => { await rpc("set_category_active", { p_id: c.id, p_active: true }); changed(); toast(t("toastCatRestored", { cat: name(c) })); } }
    });
  }

  return (
    <>
      <ErrorNote error={used.error} />
      <section className="card">
        {!used.data ? <Skeleton rows={6} /> : list.length === 0 ? <Empty icon={Tags} title={t("noCategories")} /> : (
          <div className="table-wrap">
            <table className="shop-table">
              <thead><tr><th>{t("category")}</th><th>{t("catKind")}</th><th className="num">{t("timesUsed")}</th><th className="num">{t("allTime")}</th><th /></tr></thead>
              <tbody>
                {list.map(c => (
                  <tr key={c.id} className="static">
                    <td data-label={t("category")}><b>{name(c)}</b></td>
                    <td data-label={t("catKind")}>{t(`kindShort_${c.group}`)}</td>
                    <td className="num" data-label={t("timesUsed")}>{used.data[c.key]?.count || 0}</td>
                    <td className="num" data-label={t("allTime")}>{money(used.data[c.key]?.total_minor || "0", locale)}</td>
                    <td className="c-actions">
                      {can("category.manage") && (
                        <div className="row-actions">
                          <button className="icon-btn danger" title={t("delete")} aria-label={`${t("delete")} ${name(c)}`} onClick={() => setDel(c)}><Trash2 /></button>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {adding && <CategoryForm onClose={() => setAdding(false)} />}
      {del && (
        <Confirm title={t("deleteCategoryTitle", { cat: name(del) })} confirmLabel={t("delete")} danger onClose={() => setDel(null)} onConfirm={() => remove(del)}>
          <p>{t("deleteCategoryMsg")}</p>
        </Confirm>
      )}
    </>
  );
}

function CategoryForm({ onClose }) {
  const { t } = useI18n();
  const { ref, changed } = useApp();
  const toast = useToast();
  const [f, setF] = useState({ name: "", group: "shop" });
  const act = useAction();
  async function save(e) {
    e.preventDefault();
    const nm = f.name.trim();
    const ok = await act.run(async () => {
      // a removed category with the same name comes back instead of being duplicated
      const old = ref.categories.find(c => c.name_en.toLowerCase() === nm.toLowerCase() || c.name_ar === nm);
      if (old && old.is_active) throw new Error(plain(t("err_cat_exists")));
      if (old) return rpc("set_category_active", { p_id: old.id, p_active: true });
      // new categories post to the same books account as the group's catch-all category
      const home = ref.categories.find(c => c.key === `${f.group}_uncategorised`) || ref.categories.find(c => c.group === f.group);
      let key = nm.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "") || "category";
      while (ref.categories.some(c => c.key === key)) key = `${key}_${Math.floor(Math.random() * 900 + 100)}`;
      return rpc("create_category", { p: { key, group: f.group, name_en: nm, name_ar: nm, expense_account_id: home?.expense_account_id } });
    });
    if (ok) {
      changed();
      toast(t("toastCatAdded", { cat: nm }));
      onClose();
    }
  }
  return (
    <Modal title={t("addCategory")} onClose={onClose} size="small"
      footer={<><button type="button" className="btn secondary" onClick={onClose}>{t("cancel")}</button><button form="cat-form" className="btn primary" disabled={act.busy || !f.name.trim()}>{act.busy ? t("saving") : t("save")}</button></>}>
      <form id="cat-form" onSubmit={save}>
        <label className="field"><span className="field-label">{t("f_cat_name")} <i>*</i></span>
          <input value={f.name} required autoFocus maxLength={60} placeholder={t("catNamePh")} onChange={e => setF({ ...f, name: e.target.value })} />
        </label>
        <label className="field"><span className="field-label">{t("catKind")}</span>
          <select value={f.group} onChange={e => setF({ ...f, group: e.target.value })}>
            <option value="shop">{t("kind_shop")}</option>
            <option value="other">{t("kind_other")}</option>
          </select>
        </label>
      </form>
      <ErrorNote error={act.error} />
    </Modal>
  );
}
