/**
 * Payment tracking (migration 20261208100000): paid / partially paid / unpaid bills, several payments per bill,
 * no overpayment, edits and removals that keep an audit trail, bill edits that keep payments, due dates,
 * and the dashboard / list / shop totals behind every clickable number.
 */
import type pg from "pg";
import { describe, expect, it } from "vitest";
import { actAs, actAsOwner, errorCodeOf, inRollbackTx } from "./db.js";
import { createUser } from "./fixtures.js";

type Client = pg.Client;

async function rpc<T = Record<string, any>>(client: Client, sql: string, params: unknown[] = []): Promise<T> {
  const { rows } = await client.query<{ r: T }>(`SELECT ${sql} AS r`, params);
  return rows[0]!.r;
}

const TODAY = "2026-11-25";

async function setup(client: Client) {
  const user = await createUser(client, `owner-${Math.random().toString(36).slice(2)}@co.test`);
  const { rows } = await client.query<{ t: string }>("SELECT app.bootstrap_tenant('Co', $1, false) AS t", [user.userId]);
  const tenantId = rows[0]!.t;
  const cats = await client.query<{ key: string; id: string }>("SELECT key, id FROM app.expense_category WHERE tenant_id = $1", [tenantId]);
  const cat = Object.fromEntries(cats.rows.map((r) => [r.key, r.id]));
  const as = () => actAs(client, { sub: user.userId, tenant_id: tenantId, aal: "aal2", role: "authenticated" });
  await as();
  const truck = await rpc(client, "api.register_unit($1)", [{ unit_number: "2030" }]);
  await as();
  const shop = await rpc(client, "api.register_vendor($1)", [{ name: "Joe's Diesel", payment_terms_days: "30", address: "1 Main St", notes: "Ask for Joe" }]);
  await as();
  const save = async (cents: string, extra: Record<string, unknown> = {}) => {
    await as();
    return rpc(client, "api.save_expense(null, null, $1, false)", [{
      expense_date: "2026-11-01", description: "Repair", unit_id: truck.id, vendor_id: shop.id,
      lines: [{ category_id: cat.repairs, unit_price_minor: cents }], idempotency_key: crypto.randomUUID(), ...extra,
    }]);
  };
  const pay = async (expenseId: string, p: Record<string, unknown>) => {
    await as();
    return rpc(client, "api.record_expense_payment($1, $2)", [expenseId, { idempotency_key: crypto.randomUUID(), ...p }]);
  };
  const payments = async (expenseId: string) => {
    await as();
    return (await client.query("SELECT * FROM app.expense_payment_list WHERE expense_id = $1 ORDER BY voided_at NULLS FIRST, paid_on, created_at", [expenseId])).rows;
  };
  return { tenantId, cat, as, truck, shop, save, pay, payments };
}

describe("expense payments", () => {
  it("several payments: unpaid → partially paid → paid; overpaying is refused", async () => {
    await inRollbackTx(async (client) => {
      const s = await setup(client);
      const bill = await s.save("200000");
      expect(bill.status).toBe("approved"); // unpaid

      let r = await s.pay(bill.id, { amount_minor: "50000", paid_on: "2026-11-05", method: "check", reference: "1001", notes: "first" });
      expect(r).toMatchObject({ status: "partially_paid", paid_minor: "50000" });
      r = await s.pay(bill.id, { amount_minor: "70000", paid_on: "2026-11-10", method: "ach", reference: "ZL-7" });
      expect(r).toMatchObject({ status: "partially_paid", paid_minor: "120000" });

      await s.as();
      expect(await errorCodeOf(client, "SELECT api.record_expense_payment($1, $2)",
        [bill.id, { amount_minor: "80001", method: "cash", idempotency_key: crypto.randomUUID() }])).toBe("23514");
      await s.as();
      expect(await errorCodeOf(client, "SELECT api.record_expense_payment($1, $2)",
        [bill.id, { amount_minor: "0", method: "cash", idempotency_key: crypto.randomUUID() }])).toBe("23514");

      // no amount = pay the rest
      r = await s.pay(bill.id, { paid_on: "2026-11-20", method: "cash" });
      expect(r).toMatchObject({ status: "paid", paid_minor: "200000" });
      await s.as();
      expect(await errorCodeOf(client, "SELECT api.record_expense_payment($1, $2)",
        [bill.id, { amount_minor: "1", method: "cash", idempotency_key: crypto.randomUUID() }])).toBe("23514");

      const list = await s.payments(bill.id);
      expect(list.map((p) => [p.amount_minor, p.remaining_after_minor, p.method, p.reference])).toEqual([
        ["50000", "150000", "check", "1001"], ["70000", "80000", "ach", "ZL-7"], ["80000", "0", "cash", null],
      ]);
      expect(list[0]).toMatchObject({ notes: "first", unit_number: "2030", vendor_name: "Joe's Diesel", bill_total_minor: "200000" });

      // the same request twice records one payment
      const key = crypto.randomUUID();
      const other = await s.save("1000");
      await s.as();
      await rpc(client, "api.record_expense_payment($1, $2)", [other.id, { idempotency_key: key, amount_minor: "400", method: "cash" }]);
      await s.as();
      await rpc(client, "api.record_expense_payment($1, $2)", [other.id, { idempotency_key: key, amount_minor: "400", method: "cash" }]);
      expect((await s.payments(other.id)).length).toBe(1);

      // deferred checks (payment = its allocation, balanced ledger) hold
      await actAsOwner(client);
      await client.query("SET CONSTRAINTS ALL IMMEDIATE");
    });
  });

  it("editing a payment replaces it (old one kept as removed); removing one keeps an audit record", async () => {
    await inRollbackTx(async (client) => {
      const s = await setup(client);
      const bill = await s.save("200000");
      const p1 = await s.pay(bill.id, { amount_minor: "50000", paid_on: "2026-11-05", method: "check", reference: "1001" });
      const p2 = await s.pay(bill.id, { amount_minor: "150000", paid_on: "2026-11-06", method: "card" });
      expect(p2.status).toBe("paid");

      await s.as();
      const edited = await rpc(client, "api.edit_expense_payment($1, $2)", [p2.payment_id, { amount_minor: "100000", notes: "corrected" }]);
      expect(edited).toMatchObject({ status: "partially_paid", paid_minor: "150000" });
      let list = await s.payments(bill.id);
      const live = list.filter((p) => !p.voided_at);
      expect(live.map((p) => [p.amount_minor, p.method, p.paid_on.toISOString().slice(0, 10)])).toEqual([
        ["50000", "check", "2026-11-05"], ["100000", "card", "2026-11-06"],
      ]);
      expect(live[1]).toMatchObject({ replaces_payment_id: p2.payment_id, notes: "corrected", remaining_after_minor: "50000" });
      expect(list.find((p) => p.payment_id === p2.payment_id)).toMatchObject({ void_reason: "Edited", remaining_after_minor: null });

      // editing to more than is owed is refused
      await s.as();
      expect(await errorCodeOf(client, "SELECT api.edit_expense_payment($1, $2)", [live[1].payment_id, { amount_minor: "150001" }])).toBe("23514");

      await s.as();
      const removed = await rpc(client, "api.remove_expense_payment($1, $2)", [p1.payment_id, "Check bounced"]);
      expect(removed).toMatchObject({ status: "partially_paid", paid_minor: "100000" });
      list = await s.payments(bill.id);
      expect(list.find((p) => p.payment_id === p1.payment_id)).toMatchObject({ void_reason: "Check bounced" });
      await s.as();
      expect(await errorCodeOf(client, "SELECT api.remove_expense_payment($1, null)", [p1.payment_id])).toBe("23514");
      await s.as();
      const back = await rpc(client, "api.remove_expense_payment($1, null)", [live[1].payment_id]);
      expect(back).toMatchObject({ status: "approved", paid_minor: "0" });

      // the audit trail is in the event log
      await actAsOwner(client);
      const ev = await client.query("SELECT event_type FROM app.domain_event WHERE stream_id = $1 ORDER BY seq", [p1.payment_id]);
      expect(ev.rows.map((r) => r.event_type)).toEqual(["PaymentRecorded", "PaymentVoided"]);
      await client.query("SET CONSTRAINTS ALL IMMEDIATE");
    });
  });

  it("saving a bill can record a payment; due date is optional and cannot be before the bill date", async () => {
    await inRollbackTx(async (client) => {
      const s = await setup(client);
      const full = await s.save("30000", { payment: { paid_on: "2026-11-01", method: "cash" } });
      expect(full).toMatchObject({ status: "paid", paid_minor: "30000" });
      const part = await s.save("30000", { due_date: "2026-12-01", payment: { amount_minor: "10000", paid_on: "2026-11-01", method: "check", reference: "55", notes: "deposit" } });
      expect(part).toMatchObject({ status: "partially_paid", paid_minor: "10000", due_date: "2026-12-01" });
      expect((await s.payments(part.id))[0]).toMatchObject({ reference: "55", notes: "deposit", method: "check" });
      const none = await s.save("30000");
      expect(none).toMatchObject({ status: "approved", due_date: null });

      await s.as();
      expect(await errorCodeOf(client, "SELECT api.save_expense(null, null, $1, false)", [{
        expense_date: "2026-11-10", due_date: "2026-11-09", description: "x", lines: [{ category_id: s.cat.repairs, unit_price_minor: "100" }],
        idempotency_key: crypto.randomUUID(),
      }])).not.toBeNull();
      await s.as();
      expect(await errorCodeOf(client, "SELECT api.save_expense(null, null, $1, false)", [{
        expense_date: "2026-11-10", description: "x", lines: [{ category_id: s.cat.repairs, unit_price_minor: "100" }],
        payment: { amount_minor: "101", method: "cash" }, idempotency_key: crypto.randomUUID(),
      }])).toBe("23514");
    });
  });

  it("editing a bill keeps its payments", async () => {
    await inRollbackTx(async (client) => {
      const s = await setup(client);
      const bill = await s.save("200000");
      await s.pay(bill.id, { amount_minor: "50000", paid_on: "2026-11-05", method: "check", reference: "1001", notes: "n1" });
      const r2 = await s.pay(bill.id, { amount_minor: "70000", paid_on: "2026-11-10", method: "ach" });
      const base = { expense_date: "2026-11-01", unit_id: s.truck.id, vendor_id: s.shop.id, lines: [{ category_id: s.cat.repairs, unit_price_minor: "200000" }] };

      // only description / notes / due date: nothing in the books moves
      await s.as();
      let e = await rpc(client, "api.save_expense($1, $2, $3, false)", [bill.id, r2.version, { ...base, description: "Engine repair", notes: "warranty", due_date: "2026-11-20" }]);
      expect(e).toMatchObject({ status: "partially_paid", paid_minor: "120000", description: "Engine repair", due_date: "2026-11-20" });
      let list = await s.payments(bill.id);
      expect(list.filter((p) => p.voided_at)).toHaveLength(0);

      // amount goes up: same payments re-applied (same date, method, reference, notes), still partially paid
      await s.as();
      e = await rpc(client, "api.save_expense($1, $2, $3, false)", [bill.id, e.version,
        { ...base, description: "Engine repair", due_date: "2026-11-20", lines: [{ category_id: s.cat.repairs, unit_price_minor: "250000" }] }]);
      expect(e).toMatchObject({ status: "partially_paid", total_minor: "250000", paid_minor: "120000" });
      list = await s.payments(bill.id);
      const live = list.filter((p) => !p.voided_at);
      expect(live.map((p) => [p.amount_minor, p.method, p.reference, p.notes, p.remaining_after_minor])).toEqual([
        ["50000", "check", "1001", "n1", "200000"], ["70000", "ach", null, null, "130000"],
      ]);
      expect(live.every((p) => p.replaces_payment_id)).toBe(true);

      // amount below what was paid is refused (nothing changes)
      await s.as();
      expect(await errorCodeOf(client, "SELECT api.save_expense($1, $2, $3, false)", [bill.id, e.version,
        { ...base, description: "x", lines: [{ category_id: s.cat.repairs, unit_price_minor: "119999" }] }])).toBe("23514");

      // amount down to exactly what was paid → paid
      await s.as();
      e = await rpc(client, "api.save_expense($1, $2, $3, false)", [bill.id, e.version,
        { ...base, description: "x", lines: [{ category_id: s.cat.repairs, unit_price_minor: "120000" }] }]);
      expect(e).toMatchObject({ status: "paid", paid_minor: "120000" });

      // editing with a new payment attached
      const other = await s.save("10000");
      await s.as();
      e = await rpc(client, "api.save_expense($1, $2, $3, false)", [other.id, other.version,
        { ...base, description: "Repair", lines: [{ category_id: s.cat.repairs, unit_price_minor: "10000" }], payment: { amount_minor: "2500", method: "cash" } }]);
      expect(e).toMatchObject({ status: "partially_paid", paid_minor: "2500" });
      await actAsOwner(client);
      await client.query("SET CONSTRAINTS ALL IMMEDIATE");
    });
  });

  it("delete and restore keep partial payments exactly", async () => {
    await inRollbackTx(async (client) => {
      const s = await setup(client);
      const bill = await s.save("200000");
      await s.pay(bill.id, { amount_minor: "50000", paid_on: "2026-11-05", method: "check", reference: "1001" });
      await s.pay(bill.id, { amount_minor: "70000", paid_on: "2026-11-10", method: "ach" });
      await s.as();
      expect(await rpc(client, "api.delete_expense($1)", [bill.id])).toMatchObject({ status: "voided", paid_minor: "0" });
      await s.as();
      const r = await rpc(client, "api.restore_expense($1)", [bill.id]);
      expect(r).toMatchObject({ status: "partially_paid", paid_minor: "120000" });
      const live = (await s.payments(bill.id)).filter((p) => !p.voided_at);
      expect(live.map((p) => [p.amount_minor, p.method, p.reference])).toEqual([["50000", "check", "1001"], ["70000", "ach", null]]);
      await actAsOwner(client);
      await client.query("SET CONSTRAINTS ALL IMMEDIATE");
    });
  });

  it("dashboard, list totals and shop balances match the bills behind them", async () => {
    await inRollbackTx(async (client) => {
      const s = await setup(client);
      const a = await s.save("200000", { due_date: "2026-11-15" });                 // partial, overdue 10 days
      await s.pay(a.id, { amount_minor: "50000", method: "check" });
      const b = await s.save("30000", { due_date: "2026-11-28" });                   // unpaid, due in 3 days
      const c = await s.save("40000", { payment: { method: "cash" } });              // paid
      await s.save("10000");                                                         // unpaid, no due date → never overdue

      await s.as();
      const d = await rpc(client, "api.expense_dashboard($1)", [TODAY]);
      expect(d.money).toMatchObject({
        total_minor: "280000", paid_minor: "90000", open_minor: "190000",
        paid_count: 1, paid_full_minor: "40000",
        open_count: 3, unpaid_count: 2, unpaid_minor: "40000",
        partial_count: 1, partial_total_minor: "200000", partial_paid_minor: "50000", partial_open_minor: "150000",
        overdue_count: 1, overdue_minor: "150000", due_soon_count: 1, due_soon_minor: "30000",
      });
      // paid + open = original; paid = fully paid bills + partial payments
      expect(BigInt(d.money.paid_minor) + BigInt(d.money.open_minor)).toBe(BigInt(d.money.total_minor));
      expect(BigInt(d.money.paid_full_minor) + BigInt(d.money.partial_paid_minor)).toBe(BigInt(d.money.paid_minor));
      expect(d.alerts.overdue).toEqual([expect.objectContaining({ id: a.id, days: 10, open_minor: "150000" })]);
      expect(d.alerts.due_soon).toEqual([expect.objectContaining({ id: b.id, days: 3 })]);

      const sum = async (pay: string | null) => {
        await s.as();
        return rpc(client, "api.expense_list_summary(null, null, null, null, null, $1, $2)", [pay, TODAY]);
      };
      expect(await sum("unpaid")).toMatchObject({ count: 3, open_minor: d.money.open_minor, unpaid_count: 2, partial_count: 1 });
      expect(await sum("paid")).toMatchObject({ count: 1, total_minor: d.money.paid_full_minor });
      expect(await sum("partial")).toMatchObject({ count: 1, paid_minor: d.money.partial_paid_minor, open_minor: d.money.partial_open_minor });
      expect(await sum("overdue")).toMatchObject({ count: 1, open_minor: d.money.overdue_minor });
      expect(await sum("due_soon")).toMatchObject({ count: 1, open_minor: d.money.due_soon_minor });
      expect(await sum(null)).toMatchObject({ count: 4, total_minor: d.money.total_minor, paid_minor: d.money.paid_minor });

      // total of live payments = paid on the dashboard (each payment counted once)
      await s.as();
      const pays = await client.query("SELECT coalesce(sum(amount_sort), 0)::text AS s, count(*)::int AS n FROM app.expense_payment_list WHERE voided_at IS NULL");
      expect(pays.rows[0]).toEqual({ s: "90000", n: 2 });

      await s.as();
      const vb = (await client.query("SELECT * FROM api.vendor_balances($1)", [TODAY])).rows;
      expect(vb).toEqual([expect.objectContaining({
        vendor_id: s.shop.id, count: "4", total_minor: "280000", paid_minor: "90000", open_minor: "190000", overdue_count: "1", overdue_minor: "150000",
      })]);
      expect(c.status).toBe("paid");
    });
  });

  it("another company sees none of the payments", async () => {
    await inRollbackTx(async (client) => {
      const s = await setup(client);
      const bill = await s.save("1000");
      await s.pay(bill.id, { method: "cash" });
      await client.query("RESET ROLE");
      const other = await setup(client);
      await other.as();
      expect((await client.query("SELECT * FROM app.expense_payment_list")).rows).toEqual([]);
      await other.as();
      expect(await errorCodeOf(client, "SELECT api.record_expense_payment($1, $2)", [bill.id, { method: "cash", idempotency_key: crypto.randomUUID() }])).toBe("P0002");
    });
  });
});
