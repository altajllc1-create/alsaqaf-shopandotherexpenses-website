
import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { createClient } from "@supabase/supabase-js";
import {
  LayoutDashboard,
  Plus,
  Wrench,
  ReceiptText,
  Search,
  Pencil,
  Trash2,
  LogOut,
  X
} from "lucide-react";
import "./style.css";

const url = import.meta.env.VITE_SUPABASE_URL;
const anon = import.meta.env.VITE_SUPABASE_ANON_KEY;
const supabase = url && anon ? createClient(url, anon) : null;

const money = n =>
  Number(n || 0).toLocaleString("en-US", {
    style: "currency",
    currency: "USD"
  });

const localDate = date => {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
};

const today = () => localDate(new Date());

const getWeekStart = () => {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  const day = d.getDay();
  d.setDate(d.getDate() - (day === 0 ? 6 : day - 1));
  return localDate(d);
};

const getWeekEnd = () => {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  const day = d.getDay();
  d.setDate(d.getDate() + (day === 0 ? 0 : 7 - day));
  return localDate(d);
};

function Login({ onLogin }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError("");

    const { error } = await supabase.auth.signInWithPassword({
      email,
      password
    });

    if (error) {
      setError(error.message);
    } else {
      onLogin();
    }

    setBusy(false);
  }

  return (
    <div className="login-wrap">
      <form className="login-card" onSubmit={submit}>
        <img src="/logo.jpg" className="login-logo" />
        <div className="eyebrow">PRIVATE COMPANY WORKSPACE</div>
        <h1>Management login</h1>
        <p>Sign in to manage company expenses.</p>

        <label>
          Email address
          <input
            type="email"
            value={email}
            onChange={e => setEmail(e.target.value)}
            required
            autoComplete="username"
          />
        </label>

        <label>
          Password
          <input
            type="password"
            value={password}
            onChange={e => setPassword(e.target.value)}
            required
            autoComplete="current-password"
          />
        </label>

        {error && <div className="error">{error}</div>}

        <button className="primary full" disabled={busy}>
          {busy ? "Signing in…" : "Sign in"}
        </button>
      </form>
    </div>
  );
}

function App() {
  const [session, setSession] = useState(null);
  const [loading, setLoading] = useState(true);
  const [authorized, setAuthorized] = useState(false);
  const [authError, setAuthError] = useState("");

  const [items, setItems] = useState([]);
  const [page, setPage] = useState("dashboard");
  const [search, setSearch] = useState("");
  const [modal, setModal] = useState(false);
  const [editing, setEditing] = useState(null);
  const [category, setCategory] = useState("shop");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const [form, setForm] = useState({
    date: today(),
    unit: "",
    amount: "",
    description: "",
    paid: false
  });

  useEffect(() => {
    if (!supabase) {
      setLoading(false);
      return;
    }

    supabase.auth.getSession().then(({ data }) => {
      setSession(data.session);
      setLoading(false);
    });

    const {
      data: { subscription }
    } = supabase.auth.onAuthStateChange((_event, s) => {
      setSession(s);
    });

    return () => subscription.unsubscribe();
  }, []);

  useEffect(() => {
    if (session) {
      checkAccess();
    } else {
      setAuthorized(false);
      setItems([]);
    }
  }, [session]);

  async function checkAccess() {
    setAuthError("");

    const { data, error } = await supabase
      .from("management_users")
      .select("user_id")
      .eq("user_id", session.user.id)
      .maybeSingle();

    if (error) {
      setAuthError(error.message);
      return;
    }

    if (!data) {
      setAuthError("This account is not authorized for management access.");
      return;
    }

    setAuthorized(true);
    await loadItems();
  }

  async function loadItems() {
    const { data, error } = await supabase
      .from("expenses")
      .select("*")
      .order("expense_date", { ascending: false });

    if (error) {
      setError(error.message);
    } else {
      setItems(data || []);
    }
  }

  // Expense categories
  const shop = items.filter(x => x.category === "shop");
  const other = items.filter(x => x.category === "other");

  // Current week: Monday through Sunday
  const weekStart = getWeekStart();
  const weekEnd = getWeekEnd();

  const weekItems = items.filter(
    x => x.expense_date >= weekStart && x.expense_date <= weekEnd
  );

  const weekShop = weekItems.filter(x => x.category === "shop");
  const weekOther = weekItems.filter(x => x.category === "other");

  const weekShopTotal = weekShop.reduce(
    (sum, x) => sum + Number(x.amount),
    0
  );

  const weekOtherTotal = weekOther.reduce(
    (sum, x) => sum + Number(x.amount),
    0
  );

  const weekUnpaid = weekShop
    .filter(x => !x.paid)
    .reduce((sum, x) => sum + Number(x.amount), 0);

  const shopTotal = shop.reduce(
    (sum, x) => sum + Number(x.amount),
    0
  );

  const otherTotal = other.reduce(
    (sum, x) => sum + Number(x.amount),
    0
  );

  const unpaid = shop
    .filter(x => !x.paid)
    .reduce((sum, x) => sum + Number(x.amount), 0);

  function openForm(cat, record = null) {
    setCategory(record?.category || cat);
    setEditing(record);

    setForm(
      record
        ? {
            date: record.expense_date,
            unit: record.unit_number || "",
            amount: String(record.amount),
            description: record.description,
            paid: !!record.paid
          }
        : {
            date: today(),
            unit: "",
            amount: "",
            description: "",
            paid: false
          }
    );

    setError("");
    setModal(true);
  }

  async function save(e) {
    e.preventDefault();
    setSaving(true);
    setError("");

    const payload = {
      category,
      expense_date: form.date,
      unit_number: form.unit.trim() || null,
      amount: Number(form.amount),
      description: form.description.trim(),
      paid: category === "shop" && form.paid
    };

    let result;

    if (editing) {
      result = await supabase
        .from("expenses")
        .update(payload)
        .eq("id", editing.id);
    } else {
      result = await supabase
        .from("expenses")
        .insert(payload);
    }

    if (result.error) {
      setError(result.error.message);
    } else {
      setModal(false);
      await loadItems();
    }

    setSaving(false);
  }

  async function remove(id) {
    if (!confirm("Delete this expense permanently?")) return;

    const { error } = await supabase
      .from("expenses")
      .delete()
      .eq("id", id);

    if (error) {
      setError(error.message);
    } else {
      await loadItems();
    }
  }

  async function logout() {
    await supabase.auth.signOut();
    setPage("dashboard");
  }

  const current = page === "shop" ? shop : other;

  const filtered = current.filter(x =>
    [
      x.description,
      x.unit_number,
      x.expense_date
    ]
      .join(" ")
      .toLowerCase()
      .includes(search.toLowerCase())
  );

  const titles = {
    dashboard: [
      "Dashboard",
      "Your company expenses for this week only."
    ],
    shop: [
      "Shop Expenses",
      "Add shop expenses and view your complete shop expense history."
    ],
    other: [
      "Other Expenses",
      "Add other expenses and view your complete other expense history."
    ]
  };

  function rows(list) {
    return list.length ? (
      list.map(x => (
        <div className="expense-row" key={x.id}>
          <div className="expense-main">
            <b>
              {x.unit_number ? `Unit ${x.unit_number} · ` : ""}
              {x.description}
            </b>
            <small>
              {x.expense_date}
              {x.category === "shop"
                ? ` · ${x.paid ? "Paid" : "Unpaid"}`
                : ""}
            </small>
          </div>
          <strong>{money(x.amount)}</strong>
        </div>
      ))
    ) : (
      <div className="empty">No expenses recorded yet.</div>
    );
  }

  if (loading) {
    return <div className="loading">Loading workspace…</div>;
  }

  if (!supabase) {
    return (
      <div className="setup-screen">
        <div className="setup-card">
          <img src="/logo.jpg" />
          <h1>Finish website setup</h1>
          <p>
            Add your Supabase project URL and anon key to the .env file,
            then restart the site. Follow the SETUP GUIDE included with
            this project.
          </p>
        </div>
      </div>
    );
  }

  if (!session) {
    return <Login onLogin={() => {}} />;
  }

  if (authError) {
    return (
      <div className="setup-screen">
        <div className="setup-card">
          <img src="/logo.jpg" />
          <h1>Management access</h1>
          <p className="error">{authError}</p>
          <button className="primary" onClick={logout}>
            Sign out
          </button>
        </div>
      </div>
    );
  }

  if (!authorized) {
    return <div className="loading">Verifying management access…</div>;
  }

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <img src="/logo.jpg" />
          <div>
            <b>ALSAQQAF</b>
            <b>LOGISTICS LLC</b>
            <small>SHOP EXPENSES</small>
          </div>
        </div>

        <div className="nav-label">MAIN MENU</div>

        <button
          className={page === "dashboard" ? "nav active" : "nav"}
          onClick={() => {
            setPage("dashboard");
            setSearch("");
          }}
        >
          <LayoutDashboard />
          Dashboard
        </button>

        <button
          className={page === "shop" ? "nav active" : "nav"}
          onClick={() => {
            setPage("shop");
            setSearch("");
          }}
        >
          <Wrench />
          Shop Expenses
        </button>

        <button
          className={page === "other" ? "nav active" : "nav"}
          onClick={() => {
            setPage("other");
            setSearch("");
          }}
        >
          <ReceiptText />
          Other Expenses
        </button>

        <div className="sidebar-bottom">
          PRIVATE COMPANY WORKSPACE
          <br />
          Track company expenses only
          <button onClick={logout}>
            <LogOut size={14} />
            Sign out
          </button>
        </div>
      </aside>

      <main className="main">
        <header className="page-header">
          <div>
            <div className="eyebrow">ALSAQQAF LOGISTICS LLC</div>
            <h1>{titles[page][0]}</h1>
            <p>{titles[page][1]}</p>
          </div>

          {page !== "dashboard" && (
            <button
              className="primary"
              onClick={() => openForm(page)}
            >
              <Plus size={16} />
              Add {page === "shop" ? "shop expense" : "other expense"}
            </button>
          )}
        </header>

        {error && <div className="notice">{error}</div>}

        {/* DASHBOARD: THIS WEEK ONLY */}
        {page === "dashboard" && (
          <>
            <div className="metrics">
              <Metric
                label="THIS WEEK'S TOTAL"
                value={money(weekShopTotal + weekOtherTotal)}
                note="All company expenses this week"
              />

              <Metric
                label="SHOP EXPENSES THIS WEEK"
                value={money(weekShopTotal)}
                note="Shop expenses only"
              />

              <Metric
                label="OTHER EXPENSES THIS WEEK"
                value={money(weekOtherTotal)}
                note="Non-shop expenses"
              />

              <Metric
                label="UNPAID SHOP THIS WEEK"
                value={money(weekUnpaid)}
                note="Unpaid shop expenses"
                red
              />
            </div>

            <div className="dashboard-columns">
              <section className="panel">
                <div className="panel-head">
                  <div>
                    <h2>Shop Expenses This Week</h2>
                    <p>This week's shop expenses only</p>
                  </div>

                  <button
                    className="text-link"
                    onClick={() => {
                      setPage("shop");
                      setSearch("");
                    }}
                  >
                    View all history →
                  </button>
                </div>

                {rows(weekShop.slice(0, 5))}

                <button
                  className="add-line"
                  onClick={() => openForm("shop")}
                >
                  <Plus size={14} />
                  Add shop expense
                </button>
              </section>

              <section className="panel">
                <div className="panel-head">
                  <div>
                    <h2>Other Expenses This Week</h2>
                    <p>This week's other expenses only</p>
                  </div>

                  <button
                    className="text-link"
                    onClick={() => {
                      setPage("other");
                      setSearch("");
                    }}
                  >
                    View all history →
                  </button>
                </div>

                {rows(weekOther.slice(0, 5))}

                <button
                  className="add-line"
                  onClick={() => openForm("other")}
                >
                  <Plus size={14} />
                  Add other expense
                </button>
              </section>
            </div>
          </>
        )}

        {/* SHOP AND OTHER EXPENSE HISTORY */}
        {(page === "shop" || page === "other") && (
          <section className="panel">
            <div className="panel-head">
              <div>
                <h2>
                  {page === "shop"
                    ? "Shop Expense History"
                    : "Other Expense History"}
                </h2>
                <p>
                  {page === "shop"
                    ? "All shop expenses, repairs, labor, parts and maintenance."
                    : "All towing, roadside, recovery and non-shop expenses."}
                </p>
              </div>

              <button
                className="primary"
                onClick={() => openForm(page)}
              >
                <Plus size={15} />
                Add {page === "shop" ? "shop expense" : "other expense"}
              </button>
            </div>

            <div className="history-tools">
              <div className="search">
                <Search size={16} />
                <input
                  placeholder="Search by unit or description…"
                  value={search}
                  onChange={e => setSearch(e.target.value)}
                />
              </div>

              <b>
                Section total:{" "}
                {money(
                  current.reduce(
                    (sum, x) => sum + Number(x.amount),
                    0
                  )
                )}
              </b>
            </div>

            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Date</th>
                    <th>Unit</th>
                    <th>Description</th>
                    <th>Amount</th>
                    <th>Status</th>
                    <th>Actions</th>
                  </tr>
                </thead>

                <tbody>
                  {filtered.map(x => (
                    <tr key={x.id}>
                      <td>{x.expense_date}</td>
                      <td>{x.unit_number || "—"}</td>
                      <td>{x.description}</td>
                      <td>
                        <b>{money(x.amount)}</b>
                      </td>
                      <td>
                        {x.category === "shop" ? (
                          <span
                            className={
                              x.paid ? "status paid" : "status unpaid"
                            }
                          >
                            {x.paid ? "Paid" : "Unpaid"}
                          </span>
                        ) : (
                          "—"
                        )}
                      </td>
                      <td>
                        <button
                          className="icon-action"
                          onClick={() => openForm(page, x)}
                          title="Edit"
                        >
                          <Pencil size={15} />
                        </button>

                        <button
                          className="icon-action danger"
                          onClick={() => remove(x.id)}
                          title="Delete"
                        >
                          <Trash2 size={15} />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>

              {!filtered.length && (
                <div className="empty">
                  No expenses found in this section.
                </div>
              )}
            </div>
          </section>
        )}

        <footer>
          ALSAQQAF LOGISTICS LLC · SHOP EXPENSE MANAGEMENT
        </footer>
      </main>

      {/* ADD / EDIT EXPENSE WINDOW */}
      {modal && (
        <div
          className="modal-backdrop"
          onMouseDown={e => {
            if (e.target === e.currentTarget) setModal(false);
          }}
        >
          <form className="modal" onSubmit={save}>
            <div className="modal-head">
              <div>
                <h2>
                  {editing
                    ? "Edit expense"
                    : category === "shop"
                    ? "Add shop expense"
                    : "Add other expense"}
                </h2>
                <p>Enter the expense information</p>
              </div>

              <button
                type="button"
                className="icon-action"
                onClick={() => setModal(false)}
              >
                <X />
              </button>
            </div>

            <label>
              EXPENSE CATEGORY
              <select
                value={category}
                disabled={!!editing}
                onChange={e => setCategory(e.target.value)}
              >
                <option value="shop">Shop Expenses</option>
                <option value="other">Other Expenses</option>
              </select>
            </label>

            <div className="form-grid">
              <label>
                DATE
                <input
                  type="date"
                  value={form.date}
                  onChange={e =>
                    setForm({ ...form, date: e.target.value })
                  }
                  required
                />
              </label>

              <label>
                UNIT / TRUCK #
                <input
                  value={form.unit}
                  onChange={e =>
                    setForm({ ...form, unit: e.target.value })
                  }
                  placeholder="Optional"
                />
              </label>
            </div>

            <label>
              AMOUNT ($)
              <input
                type="number"
                min="0.01"
                step="0.01"
                value={form.amount}
                onChange={e =>
                  setForm({ ...form, amount: e.target.value })
                }
                placeholder="0.00"
                required
              />
            </label>

            <label>
              DESCRIPTION
              <textarea
                rows="3"
                value={form.description}
                onChange={e =>
                  setForm({ ...form, description: e.target.value })
                }
                placeholder="Describe the repair or expense…"
                required
              />
            </label>

            {category === "shop" && (
              <label className="check-label">
                <input
                  type="checkbox"
                  checked={form.paid}
                  onChange={e =>
                    setForm({ ...form, paid: e.target.checked })
                  }
                />
                Mark shop expense as paid
              </label>
            )}

            {error && <div className="error">{error}</div>}

            <div className="modal-actions">
              <button
                type="button"
                className="secondary"
                onClick={() => setModal(false)}
              >
                Cancel
              </button>

              <button className="primary" disabled={saving}>
                {saving ? "Saving…" : "Save expense"}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}

function Metric({ label, value, note, red }) {
  return (
    <div className="metric">
      <div className="metric-label">{label}</div>
      <div className={"metric-value " + (red ? "red" : "")}>
        {value}
      </div>
      {note && <div className="metric-note">{note}</div>}
    </div>
  );
}

createRoot(document.getElementById("root")).render(<App />);
