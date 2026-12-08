/**
 * Simple expenses (migration 20261129100000): save, edit any expense, Paid / Not paid,
 * delete (void) and restore — with the books staying balanced throughout.
 */
import type pg from "pg";
import { describe, expect, it } from "vitest";
import { actAs, actAsOwner, errorCodeOf, inRollbackTx } from "./db.js";
import { createUser } from "./fixtures.js";

type Client = pg.Client;

async function company(client: Client) {
  const user = await createUser(client, `owner-${Math.random().toString(36).slice(2)}@co.test`);
  const { rows } = await client.query<{ t: string }>("SELECT app.bootstrap_tenant('Co', $1, false) AS t", [user.userId]);
  const tenantId = rows[0]!.t;
  const cats = await client.query<{ key: string; id: string }>("SELECT key, id FROM app.expense_category WHERE tenant_id = $1", [tenantId]);
  const cat = Object.fromEntries(cats.rows.map((r) => [r.key, r.id]));
  const as = () => actAs(client, { sub: user.userId, tenant_id: tenantId, aal: "aal2", role: "authenticated" });
  return { tenantId, user, cat, as };
}

async function member(client: Client, tenantId: string, roleKey: string) {
  await client.query("RESET ROLE");
  const user = await createUser(client, `${roleKey}-${Math.random().toString(36).slice(2)}@co.test`);
  await client.query("INSERT INTO app.membership (tenant_id, user_id, status, created_by) VALUES ($1, $2, 'active', $2)", [tenantId, user.userId]);
  await client.query(
    "INSERT INTO app.user_role (tenant_id, user_id, role_id, created_by) SELECT $1, $2, id, $2 FROM app.role WHERE key = $3 AND tenant_id IS NULL",
    [tenantId, user.userId, roleKey]);
  await client.query(
    "INSERT INTO app.user_branch (tenant_id, user_id, branch_id, created_by) SELECT $1, $2, id, $2 FROM app.branch WHERE tenant_id = $1",
    [tenantId, user.userId]);
  return () => actAs(client, { sub: user.userId, tenant_id: tenantId, aal: "aal2", role: "authenticated" });
}

async function rpc<T = Record<string, any>>(client: Client, sql: string, params: unknown[] = []): Promise<T> {
  const { rows } = await client.query<{ r: T }>(`SELECT ${sql} AS r`, params);
  return rows[0]!.r;
}

const body = (cat: string, cents = "10000", extra: Record<string, unknown> = {}) => ({
  expense_date: "2026-11-20",
  description: "Brake job",
  lines: [{ category_id: cat, unit_price_minor: cents }],
  idempotency_key: crypto.randomUUID(),
  ...extra,
});
const edit = (b: Record<string, unknown>) => {
  const { idempotency_key, ...rest } = b;
  return rest;
};

/** Books balanced, and AP equals what's still unpaid on non-deleted expenses. */
async function books(client: Client, tenantId: string) {
  await actAsOwner(client);
  const { rows } = await client.query<{ d: string; c: string; ap: string; open: string }>(
    `SELECT coalesce(sum(debit_minor),0)::text d, coalesce(sum(credit_minor),0)::text c,
            coalesce(sum(credit_minor - debit_minor) FILTER (WHERE account_id = app.account_by_key($1, 'accounts_payable')),0)::text ap,
            (SELECT coalesce(sum(total_minor - paid_minor),0) FROM app.expense WHERE tenant_id = $1 AND status NOT IN ('voided','draft','submitted','rejected'))::text open
       FROM app.journal_line WHERE tenant_id = $1`, [tenantId]);
  return rows[0]!;
}
async function expectBalanced(client: Client, tenantId: string) {
  const b = await books(client, tenantId);
  expect(b.d).toBe(b.c);
  expect(b.ap).toBe(b.open);
}

describe("simple expenses", () => {
  it("saves straight into the books, paid or not", async () => {
    await inRollbackTx(async (client) => {
      const co = await company(client);
      await co.as();
      const a = await rpc(client, "api.save_expense(null, null, $1, false)", [body(co.cat.repairs!)]);
      expect(a.status).toBe("approved");
      const b = await rpc(client, "api.save_expense(null, null, $1, true)", [body(co.cat.repairs!, "2500")]);
      expect(b.status).toBe("paid");
      expect(b.paid_minor).toBe("2500");
      await expectBalanced(client, co.tenantId);
      await co.as();
      const tot = await rpc(client, "api.expense_totals()");
      expect(tot).toMatchObject({ count: 2, total_minor: "12500", unpaid_minor: "10000" });
      expect(tot.months).toEqual([{ month: "2026-11", count: 2, total_minor: "12500" }]);
    });
  });

  it("edits an expense that's already in the books, and keeps its Paid mark and date", async () => {
    await inRollbackTx(async (client) => {
      const co = await company(client);
      await co.as();
      const b0 = body(co.cat.repairs!);
      const e = await rpc(client, "api.save_expense(null, null, $1, true)", [b0]);
      const paidOn = (await client.query("SELECT paid_on FROM app.payment WHERE voided_at IS NULL")).rows[0].paid_on;
      const e2 = await rpc(client, "api.save_expense($1, $2, $3, true)",
        [e.id, e.version, edit({ ...b0, description: "Brake job + rotors", lines: [{ category_id: co.cat.repairs, unit_price_minor: "15000" }] })]);
      expect(e2).toMatchObject({ status: "paid", total_minor: "15000", paid_minor: "15000", description: "Brake job + rotors", number: e.number });
      // since 20261208100000 the first payment is kept as it was (same date and amount) and the extra $50 is a second payment
      const pays = await client.query("SELECT paid_on, amount_minor::text AS amount FROM app.payment WHERE voided_at IS NULL ORDER BY created_at");
      expect(pays.rows.map((r) => r.amount)).toEqual(["10000", "5000"]);
      expect(pays.rows[0].paid_on).toEqual(paidOn);
      await expectBalanced(client, co.tenantId);

      // a lower amount than what was paid is refused; remove the payments first, then it's Not paid with the new amount
      await co.as();
      expect(await errorCodeOf(client, "SELECT api.save_expense($1, $2, $3, false)",
        [e.id, e2.version, edit({ ...b0, lines: [{ category_id: co.cat.repairs, unit_price_minor: "9000" }] })])).toBe("23514");
      await co.as();
      const live = (await client.query("SELECT id FROM app.payment WHERE voided_at IS NULL")).rows;
      for (const p of live) {
        await co.as();
        await rpc(client, "api.remove_expense_payment($1, $2)", [p.id, "Not paid after all"]);
      }
      await co.as();
      const cur = await rpc(client, "app.expense_json($1)", [e.id]);
      await co.as();
      const e3 = await rpc(client, "api.save_expense($1, $2, $3, false)", [e.id, cur.version, edit({ ...b0, lines: [{ category_id: co.cat.repairs, unit_price_minor: "9000" }] })]);
      expect(e3).toMatchObject({ status: "approved", total_minor: "9000", paid_minor: "0" });
      await expectBalanced(client, co.tenantId);

      // a stale version is refused
      await co.as();
      expect(await errorCodeOf(client, "SELECT api.save_expense($1, $2, $3, false)", [e.id, e.version, edit(b0)])).toBe("40001");
    });
  });

  it("toggles Paid / Not paid from the list", async () => {
    await inRollbackTx(async (client) => {
      const co = await company(client);
      await co.as();
      const e = await rpc(client, "api.save_expense(null, null, $1, false)", [body(co.cat.repairs!)]);
      expect((await rpc(client, "api.set_expense_paid($1, true)", [e.id])).status).toBe("paid");
      await co.as();
      expect((await rpc(client, "api.set_expense_paid($1, false)", [e.id])).status).toBe("approved");
      await expectBalanced(client, co.tenantId);
    });
  });

  it("delete hides it from totals but keeps it; restore brings it back paid", async () => {
    await inRollbackTx(async (client) => {
      const co = await company(client);
      await co.as();
      const e = await rpc(client, "api.save_expense(null, null, $1, true)", [body(co.cat.repairs!)]);
      const d = await rpc(client, "api.delete_expense($1)", [e.id]);
      expect(d.status).toBe("voided");
      expect((await rpc(client, "api.expense_totals()")).count).toBe(0);
      await expectBalanced(client, co.tenantId);
      await co.as();
      expect(await errorCodeOf(client, "SELECT api.save_expense($1, $2, $3, false)", [e.id, d.version, edit(body(co.cat.repairs!))])).toBe("23514");
      await co.as();
      const r = await rpc(client, "api.restore_expense($1)", [e.id]);
      expect(r).toMatchObject({ status: "paid", total_minor: "10000", number: e.number });
      expect((await rpc(client, "api.expense_totals()")).count).toBe(1);
      await expectBalanced(client, co.tenantId);
      await actAsOwner(client);
      const n = await client.query("SELECT count(*)::int n FROM app.expense WHERE tenant_id = $1", [co.tenantId]);
      expect(n.rows[0].n).toBe(1);
    });
  });

  it("works on imported-style expenses (old approve + payment flow)", async () => {
    await inRollbackTx(async (client) => {
      const co = await company(client);
      await co.as();
      const { idempotency_key, ...old } = body(co.cat.repairs!);
      const e = await rpc(client, "api.create_expense($1)", [{ ...old, submit: true, idempotency_key: crypto.randomUUID() }]);
      await rpc(client, "api.approve_expense($1)", [e.id]);
      await rpc(client, "api.record_payment($1)", [{ method: "check", idempotency_key: crypto.randomUUID(), allocations: [{ expense_id: e.id, amount_minor: "4000" }] }]);
      const cur = await rpc(client, "app.expense_json($1)", [e.id]);
      expect(cur.status).toBe("partially_paid");
      const e2 = await rpc(client, "api.save_expense($1, $2, $3, true)", [e.id, cur.version, edit(body(co.cat.repairs!, "12000"))]);
      expect(e2).toMatchObject({ status: "paid", total_minor: "12000", paid_minor: "12000" });
      await expectBalanced(client, co.tenantId);
      await co.as();
      expect((await rpc(client, "api.delete_expense($1)", [e.id])).status).toBe("voided");
      await expectBalanced(client, co.tenantId);
    });
  });

  it("refuses to split a payment that covered several expenses", async () => {
    await inRollbackTx(async (client) => {
      const co = await company(client);
      await co.as();
      const a = await rpc(client, "api.save_expense(null, null, $1, false)", [body(co.cat.repairs!)]);
      const b = await rpc(client, "api.save_expense(null, null, $1, false)", [body(co.cat.repairs!)]);
      await rpc(client, "api.record_payment($1)", [{ method: "cash", idempotency_key: crypto.randomUUID(),
        allocations: [{ expense_id: a.id, amount_minor: "10000" }, { expense_id: b.id, amount_minor: "10000" }] }]);
      expect(await errorCodeOf(client, "SELECT api.delete_expense($1)", [a.id])).toBe("23514");
    });
  });

  it("roles: a clerk can add (not paid) but not edit saved expenses, delete, or mark paid", async () => {
    await inRollbackTx(async (client) => {
      const co = await company(client);
      const clerk = await member(client, co.tenantId, "shop_clerk");
      await clerk();
      const e = await rpc(client, "api.save_expense(null, null, $1, false)", [body(co.cat.repairs!)]);
      expect(e.status).toBe("approved");
      await clerk();
      expect(await errorCodeOf(client, "SELECT api.save_expense(null, null, $1, true)", [body(co.cat.repairs!)])).toBe("42501");
      await clerk();
      expect(await errorCodeOf(client, "SELECT api.save_expense($1, $2, $3, false)", [e.id, e.version, edit(body(co.cat.repairs!))])).toBe("42501");
      await clerk();
      expect(await errorCodeOf(client, "SELECT api.delete_expense($1)", [e.id])).toBe("42501");
      await clerk();
      expect(await errorCodeOf(client, "SELECT api.set_expense_paid($1, true)", [e.id])).toBe("42501");
      const auditor = await member(client, co.tenantId, "auditor");
      await auditor();
      expect(await errorCodeOf(client, "SELECT api.save_expense(null, null, $1, false)", [body(co.cat.repairs!)])).toBe("42501");
    });
  });

  it("totals follow the filters and split by month", async () => {
    await inRollbackTx(async (client) => {
      const co = await company(client);
      await co.as();
      await rpc(client, "api.save_expense(null, null, $1, false)", [body(co.cat.repairs!, "1000", { expense_date: "2026-10-05" })]);
      await rpc(client, "api.save_expense(null, null, $1, true)", [body(co.cat.repairs!, "2000", { expense_date: "2026-11-05", description: "Tires" })]);
      await rpc(client, "api.save_expense(null, null, $1, false)", [body(co.cat.repairs!, "3000", { expense_date: "2026-11-06" })]);
      const all = await rpc(client, "api.expense_totals()");
      expect(all.months).toEqual([
        { month: "2026-11", count: 2, total_minor: "5000" },
        { month: "2026-10", count: 1, total_minor: "1000" },
      ]);
      expect((await rpc(client, "api.expense_totals($1)", ["tires"])).total_minor).toBe("2000");
      expect((await rpc(client, "api.expense_totals(null, null, null, '2026-11-01', '2026-11-30')")).total_minor).toBe("5000");
      expect((await rpc(client, "api.expense_totals(null, null, null, null, null, false)")).total_minor).toBe("4000");
    });
  });
});
