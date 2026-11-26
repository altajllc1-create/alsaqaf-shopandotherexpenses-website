import React, { useEffect, useState } from "react";
import { X } from "lucide-react";
import { useI18n } from "./i18n.js";

export function Modal({ title, sub, onClose, children, wide }) {
  const { t } = useI18n();
  useEffect(() => {
    const onKey = e => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="modal-backdrop" onMouseDown={e => e.target === e.currentTarget && onClose()}>
      <div className={wide ? "modal wide" : "modal"} role="dialog" aria-modal="true">
        <div className="modal-head">
          <div>
            <h2>{title}</h2>
            {sub && <p>{sub}</p>}
          </div>
          <button type="button" className="icon-action" onClick={onClose} aria-label={t("close")}>
            <X />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function Status({ value }) {
  const { t } = useI18n();
  return <span className={`status st-${value}`}>{t(`st_${value}`)}</span>;
}

export function Metric({ label, value, note, red, icon: Icon, tone }) {
  return (
    <div className={tone ? `metric tone-${tone}` : "metric"}>
      <div className="metric-top">
        <div className="metric-label">{label}</div>
        {Icon && <span className="metric-icon"><Icon /></span>}
      </div>
      <div className={red ? "metric-value red" : "metric-value"}>{value}</div>
      <div className="metric-note">{note}</div>
    </div>
  );
}

export function PageHeader({ title, sub, children }) {
  const { t } = useI18n();
  return (
    <header className="page-header">
      <div>
        <div className="eyebrow">{t("company")}</div>
        <h1>{title}</h1>
        {sub && <p>{sub}</p>}
      </div>
      {children && <div className="header-actions">{children}</div>}
    </header>
  );
}

export function Tabs({ value, onChange, items }) {
  return (
    <div className="tabs" role="tablist">
      {items.map(([key, label, count]) => (
        <button
          key={key}
          role="tab"
          aria-selected={value === key}
          className={value === key ? "tab active" : "tab"}
          onClick={() => onChange(key)}
        >
          {label} {count !== undefined && <span>{count}</span>}
        </button>
      ))}
    </div>
  );
}

export function ErrorNote({ error }) {
  return error ? <div className="error">{error}</div> : null;
}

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

/** Load data with reload(). */
export function useLoad(fn, deps) {
  const [state, setState] = useState({ data: null, error: "", loading: true });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    setState(s => ({ ...s, loading: true }));
    fn()
      .then(data => live && setState({ data, error: "", loading: false }))
      .catch(e => live && setState({ data: null, error: e.message || String(e), loading: false }));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick]);
  return { ...state, reload: () => setTick(x => x + 1) };
}

export function PeriodPicker({ value, onChange, custom, onCustom }) {
  const { t } = useI18n();
  return (
    <div className="period-picker">
      <select value={value} onChange={e => onChange(e.target.value)}>
        <option value="all">{t("allTime")}</option>
        <option value="month">{t("thisMonth")}</option>
        <option value="quarter">{t("thisQuarter")}</option>
        <option value="year">{t("thisYear")}</option>
        <option value="custom">{t("custom")}</option>
      </select>
      {value === "custom" && (
        <>
          <input type="date" value={custom.from || ""} onChange={e => onCustom({ ...custom, from: e.target.value })} />
          <input type="date" value={custom.to || ""} onChange={e => onCustom({ ...custom, to: e.target.value })} />
        </>
      )}
    </div>
  );
}
