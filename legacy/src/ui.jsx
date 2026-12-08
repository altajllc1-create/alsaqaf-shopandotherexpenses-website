import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, X } from "lucide-react";
import { useI18n } from "./i18n.js";

// ------------------------------------------------------------- friendly errors

const PLAIN = "\u0001";
/** Mark a message that is already written for people (shown as is). */
export const plain = text => PLAIN + text;

/** Turn a database / network error into a sentence a person can act on. */
export function friendlyError(raw, t) {
  const msg = raw instanceof Error ? raw.message : String(raw || "");
  if (msg.startsWith(PLAIN)) return msg.slice(PLAIN.length);
  const rules = [
    [/failed to fetch|networkerror|load failed|network request failed/i, "err_network"],
    [/jwt|not authenticated|session/i, "err_session"],
    [/permission|not allowed|42501|forbidden|row-level security/i, "err_permission"],
    [/changed by someone else/i, "err_conflict"],
    [/unit_number|unit.*already exists|duplicate key.*unit/i, "err_truck_exists"],
    [/vendor.*already exists|duplicate key.*vendor/i, "err_shop_exists"],
    [/expense_category_tenant_id_key|duplicate key.*categor/i, "err_cat_exists"],
    [/description is required/i, "err_description"],
    [/expense date is missing or out of range/i, "err_date"],
    [/amount must be greater than zero|unit_price_minor/i, "err_amount"],
    [/paid together with other expenses/i, "err_shared_payment"],
    [/larger than 10 mb|payload too large|exceeded the maximum/i, "err_file_big"],
    [/mime type|invalid.*content.?type/i, "err_file_type"],
    [/more than the amount still owed/i, "err_overpay"],
    [/already paid in full/i, "err_already_paid"],
    [/due date cannot be before/i, "err_due_before"],
    [/already has [0-9]+ cents paid/i, "err_paid_more"],
    [/payment was already removed/i, "err_payment_removed"],
    [/payment date cannot be in the future/i, "err_pay_date"],
    [/covers several bills/i, "err_shared_payment"],
    [/already deleted/i, "err_already_deleted"],
    [/was deleted; restore it first/i, "err_deleted"]
  ];
  for (const [re, key] of rules) if (re.test(msg)) return t(key);
  return msg ? `${t("err_generic")} (${msg})` : t("err_generic");
}

// ------------------------------------------------------------- toasts

const ToastCtx = createContext(() => {});
export const useToast = () => useContext(ToastCtx);

export function ToastProvider({ children }) {
  const [items, setItems] = useState([]);
  const remove = useCallback(id => setItems(xs => xs.filter(x => x.id !== id)), []);
  const push = useCallback((text, opts = {}) => {
    const id = Math.random().toString(36).slice(2);
    setItems(xs => [...xs.slice(-2), { id, text, tone: opts.tone || "ok", action: opts.action }]);
    setTimeout(() => remove(id), opts.action ? 8000 : 4000);
  }, [remove]);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        {items.map(x => (
          <div key={x.id} className={`toast ${x.tone}`}>
            {x.tone === "error" ? <AlertTriangle size={18} /> : <CheckCircle2 size={18} />}
            <span>{x.text}</span>
            {x.action && (
              <button className="toast-action" onClick={() => { x.action.run(); remove(x.id); }}>{x.action.label}</button>
            )}
            <button className="toast-close" onClick={() => remove(x.id)} aria-label="Close"><X size={15} /></button>
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

// ------------------------------------------------------------- overlays

function useEscape(onClose, ref) {
  useEffect(() => {
    const onKey = e => {
      if (e.key !== "Escape") return;
      const all = document.querySelectorAll(".overlay");
      if (ref?.current && all[all.length - 1] !== ref.current) return;
      onClose();
    };
    window.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
    };
  }, [onClose]);
}

export function Modal({ title, sub, onClose, children, size = "", footer }) {
  const { t } = useI18n();
  const ref = useRef(null);
  useEscape(onClose, ref);
  return (
    <div ref={ref} className="overlay" onMouseDown={e => e.target === e.currentTarget && onClose()}>
      <div className={`modal ${size}`} role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal-head">
          <div>
            <h2>{title}</h2>
            {sub && <p>{sub}</p>}
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label={t("close")}><X size={20} /></button>
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  );
}

export function Drawer({ title, sub, onClose, children, footer }) {
  const { t } = useI18n();
  const ref = useRef(null);
  useEscape(onClose, ref);
  return (
    <div ref={ref} className="overlay drawer-overlay" onMouseDown={e => e.target === e.currentTarget && onClose()}>
      <aside className="drawer" role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal-head">
          <div>
            <h2>{title}</h2>
            {sub && <p>{sub}</p>}
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label={t("close")}><X size={20} /></button>
        </div>
        <div className="drawer-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </aside>
    </div>
  );
}

/** "Are you sure?" dialog. onConfirm may be async; errors are shown in the dialog. */
export function Confirm({ title, children, confirmLabel, danger, onConfirm, onClose }) {
  const { t } = useI18n();
  const act = useAction();
  const ref = useRef(null);
  useEffect(() => ref.current?.focus(), []);
  return (
    <Modal title={title} onClose={onClose} size="small"
      footer={<>
        <button type="button" className="btn secondary" onClick={onClose}>{t("cancel")}</button>
        <button ref={ref} type="button" className={danger ? "btn danger" : "btn primary"} disabled={act.busy}
          onClick={async () => { if (await act.run(async () => { await onConfirm(); return true; })) onClose(); }}>
          {act.busy ? t("working") : confirmLabel}
        </button>
      </>}>
      {children}
      <ErrorNote error={act.error} />
    </Modal>
  );
}

// ------------------------------------------------------------- page pieces

export function PageHeader({ title, sub, children, back }) {
  return (
    <header className="page-header">
      <div className="page-title">
        {back}
        <h1>{title}</h1>
        {sub && <p>{sub}</p>}
      </div>
      {children && <div className="page-actions">{children}</div>}
    </header>
  );
}

export function ErrorNote({ error }) {
  const { t } = useI18n();
  if (!error) return null;
  return <div className="error-note" role="alert"><AlertTriangle size={17} /> <span>{friendlyError(error, t)}</span></div>;
}

export function Empty({ icon: Icon, title, children }) {
  return (
    <div className="empty">
      {Icon && <Icon size={30} strokeWidth={1.5} />}
      <b>{title}</b>
      {children && <div>{children}</div>}
    </div>
  );
}

export function Stat({ label, value, sub, onClick, tone }) {
  const Tag = onClick ? "button" : "div";
  return (
    <Tag className={`stat ${tone || ""} ${onClick ? "link" : ""}`} onClick={onClick}>
      <small>{label}</small>
      <b>{value}</b>
      {sub && <span>{sub}</span>}
    </Tag>
  );
}

export function Segmented({ value, onChange, items, label }) {
  return (
    <div className="segmented" role="tablist" aria-label={label}>
      {items.map(([key, text]) => (
        <button key={key} type="button" role="tab" aria-selected={value === key} className={value === key ? "on" : ""} onClick={() => onChange(key)}>
          {text}
        </button>
      ))}
    </div>
  );
}

export function Skeleton({ rows = 5 }) {
  return <div className="skeleton">{Array.from({ length: rows }, (_, i) => <div key={i} />)}</div>;
}

// ------------------------------------------------------------- hooks

/** Run an async action with busy + error state. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function run(fn) {
    setBusy(true);
    setError("");
    try {
      return await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return undefined;
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, setError, run };
}

/** Load data; reloads when deps change. Keeps the previous data while reloading (no flicker). */
export function useLoad(fn, deps) {
  const [state, setState] = useState({ data: null, error: "", loading: true });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    setState(s => ({ ...s, loading: true }));
    fn()
      .then(data => live && setState({ data, error: "", loading: false }))
      .catch(e => live && setState(s => ({ data: s.data, error: e.message || String(e), loading: false })));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick]);
  return { ...state, reload: () => setTick(x => x + 1) };
}

export function useDebounced(value, ms = 250) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const h = setTimeout(() => setV(value), ms);
    return () => clearTimeout(h);
  }, [value, ms]);
  return v;
}
