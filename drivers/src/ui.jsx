import React, { useEffect, useState } from "react";
import { ArrowDown, ArrowUp, ChevronsUpDown, X } from "lucide-react";

export function Modal({ title, sub, onClose, children, wide }) {
  useEffect(() => {
    const onKey = e => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="modal-backdrop" onMouseDown={e => e.target === e.currentTarget && onClose()}>
      <div className={wide ? "modal wide" : "modal"} role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal-head">
          <div>
            <h2>{title}</h2>
            {sub && <p>{sub}</p>}
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close"><X /></button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function Confirm({ title, message, confirmLabel, onConfirm, onClose, tone = "danger" }) {
  const act = useAction();
  return (
    <Modal title={title} onClose={onClose}>
      <p className="confirm-text">{message}</p>
      <ErrorNote error={act.error} />
      <div className="modal-actions">
        <button type="button" className="btn" onClick={onClose}>Cancel</button>
        <button type="button" className={`btn ${tone}`} disabled={act.busy}
          onClick={async () => { if ((await act.run(onConfirm)) !== undefined) onClose(); }}>
          {confirmLabel}
        </button>
      </div>
    </Modal>
  );
}

export function Badge({ label, tone }) {
  return <span className={`badge ${tone}`}>{label}</span>;
}

/** A status badge that is also a select when the user may edit it. */
export function StatusSelect({ value, options, describe, onChange, disabled, label }) {
  const [text, tone] = describe(value);
  if (disabled) return <Badge label={text} tone={tone} />;
  return (
    <span className={`badge select ${tone}`} onClick={e => e.stopPropagation()}>
      <select aria-label={label} value={value} onChange={e => onChange(e.target.value)}>
        {options.map(o => <option key={o} value={o}>{describe(o)[0]}</option>)}
      </select>
      {text}
    </span>
  );
}

export function SortTh({ k, sort, setSort, children, className }) {
  const active = sort.key === k;
  const Icon = !active ? ChevronsUpDown : sort.dir === "asc" ? ArrowUp : ArrowDown;
  return (
    <th className={className} aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}>
      <button type="button" className={active ? "sort active" : "sort"}
        onClick={() => setSort({ key: k, dir: active && sort.dir === "asc" ? "desc" : "asc" })}>
        {children} <Icon />
      </button>
    </th>
  );
}

export function sortRows(list, { key, dir }, get = (r, k) => r[k]) {
  const m = dir === "asc" ? 1 : -1;
  return [...list].sort((a, b) => {
    const x = get(a, key), y = get(b, key);
    if (x === y) return 0;
    if (x === null || x === undefined || x === "") return 1;
    if (y === null || y === undefined || y === "") return -1;
    if (typeof x === "number" && typeof y === "number") return (x - y) * m;
    return String(x).localeCompare(String(y), undefined, { numeric: true, sensitivity: "base" }) * m;
  });
}

export function PageHeader({ title, sub, children }) {
  return (
    <header className="page-header">
      <div>
        <h1>{title}</h1>
        {sub && <p>{sub}</p>}
      </div>
      {children && <div className="header-actions">{children}</div>}
    </header>
  );
}

export function ErrorNote({ error }) {
  return error ? <div className="error" role="alert">{error}</div> : null;
}

export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function run(fn) {
    setBusy(true);
    setError("");
    try {
      const r = await fn();
      return r === undefined ? true : r;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return undefined;
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, setError, run };
}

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

/** One column heading that can sort by each of the fields stacked in that column. */
export function SortHead({ cols, sort, setSort }) {
  const on = cols.find(c => c[0] === sort.key);
  return (
    <th aria-sort={on ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}>
      {cols.map(([k, label]) => {
        const active = sort.key === k;
        const Icon = !active ? ChevronsUpDown : sort.dir === "asc" ? ArrowUp : ArrowDown;
        return (
          <button key={k} type="button" className={active ? "sort active" : "sort"} title={`Sort by ${label}`}
            onClick={() => setSort({ key: k, dir: active && sort.dir === "asc" ? "desc" : "asc" })}>{label} <Icon /></button>
        );
      })}
    </th>
  );
}

export const Dash = () => <span className="muted">—</span>;

export function Section({ title, children, className = "" }) {
  return <section className={`info ${className}`}><h3>{title}</h3>{children}</section>;
}

export function Facts({ rows }) {
  return <dl className="facts">{rows.map(([k, v]) => <React.Fragment key={k}><dt>{k}</dt><dd>{v || <Dash />}</dd></React.Fragment>)}</dl>;
}

/** Counts that matter most; a click filters the list. */
export function Chips({ items }) {
  return <div className="chips">{items.map(([label, n, tone, on, toggle]) => (
    <button key={label} type="button" className={`chip ${n ? tone : ""}`} aria-pressed={on} onClick={toggle}><b>{n}</b> {label}</button>))}</div>;
}
