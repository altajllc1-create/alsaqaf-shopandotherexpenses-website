/**
 * Expense workflow, ledger and audit invariants through the api.* command functions.
 * ADRs 0004, 0005, 0008, 0009, 0016; docs/ui-map.md §1–2.
 */
import type pg from "pg";
import { describe, expect, it } from "vitest";
import { actAs, actAsOwner, errorCodeOf, inRollbackTx } from "./db.js";
import { createUser } from "./fixtures.js";

type Client = pg.Client;

async function company(client: Client, roleKey = "owner", forbidSelf = false) {
  const user = await createUser(client, `${roleKey}-${Math.random().toString(36).slice(2)}@co.test`);
  const { rows } = await client.query<{ t: string }>("SELECT app.bootstrap_tenant('Co', $1, $2) AS t", [
    roleKey === "owner" ? user.userId : null,
    forbidSelf,
  ]);
  const tenantId = rows[0]!.t;
  if (roleKey !== "owner") {
    await client.query(
      `INSERT INTO app.membership (tenant_id, user_id, status, created_by) VALUES ($1, $2, 'active', $2);
       `,
      [tenantId, user.userId],
    );
    await client.query(
      `INSERT INTO app.user_role (tenant_id, user_id, role_id, created_by)
       SELECT $1, $2, id, $2 FROM app.role WHERE key = $3 AND tenant_id IS NULL`,
      [tenantId, user.userId, roleKey],
    );
    await client.query(
      `INSERT INTO app.user_branch (tenant_id, user_id, branch_id, created_by)
       SELECT $1, $2, id, $2 FROM app.branch WHERE tenant_id = $1`,
      [tenantId, user.userId],
    );
  }
  const cats = await client.query<{ key: string; id: string }>(
    "SELECT key, id FROM app.expense_category WHERE tenant_id = $1",
    [tenantId],
  );
  const cat = Object.fromEntries(cats.rows.map((r) => [r.key, r.id]));
  const as = () => actAs(client, { sub: user.userId, tenant_id: tenantId, aal: "aal2", role: "authenticated" });
  return { tenantId, user, cat, as };
}

async function rpc<T = Record<string, unknown>>(client: Client, sql: string, params: unknown[] = []): Promise<T> {
  const { rows } = await client.query<{ r: T }>(`SELECT ${sql} AS r`, params);
  return rows[0]!.r;
}

const draft = (cat: string, cents = "12345", extra: Record<string, unknown> = {}) => ({
  expense_date: "2026-11-20",
  description: "Brake job",
  lines: [{ category_id: cat, unit_price_minor: cents }],
  ...extra,
});

async function trialBalance(client: Client, tenantId: string) {
  await actAsOwner(client);
  const { rows } = await client.query<{ d: string; c: string }>(
    "SELECT coalesce(sum(debit_minor),0)::text d, coalesce(sum(credit_minor),0)::text c FROM app.journal_line WHERE tenant_id = $1",
    [tenantId],
  );
  return rows[0]!;
}

describe("expense workflow", () => {
  it("draft → submit → approve posts Dr expense / Cr AP and keeps the books balanced", async () => {
    await inRollbackTx(async (client) => {
      const co = await company(client);
      await co.as();
      const e = await rpc<{ id: string; status: string; total_minor: string; number: string }>(
        client, "api.create_expense($1)", [draft(co.cat.repairs!)]);
      expect(e.status).toBe("draft");
      expect(e.total_minor).toBe("12345");
      expect(e.number).toBe("EXP-000001");

      await rpc(client, "api.submit_expense($1)", [e.id]);
      const approved = await rpc<{ status: string; self_approved: boolean }>(client, "api.approve_expense($1)", [e.id]);
      expect(approved.status).toBe("approved");
      expect(approved.self_approved).toBe(true);

      const dash = await rpc<Record<string, string>>(client, "api.dashboard_totals()");
      expect(dash).toMatchObject({ total_minor: "12345", shop_minor: "12345", other_minor: "0", unpaid_minor: "12345" });

      const tb = await trialBalance(client, co.tenantId);
      expect(tb.d).toBe(tb.c);
      expect(tb.d).toBe("12345"); // Dr expense 12345 = Cr AP 12345
    });
  });

  it("computes line tax server-side and ignores client totals", async () => {
    await inRollbackTx(async (client) => {
      const co = await company(client);
      await actAsOwner(client);
      const { rows } = await client.query<{ id: string }>(
        "INSERT INTO app.tax_rate (tenant_id, name, rate_bp, created_by) VALUES ($1, 'MI 6%', 600, $2) RETURNING id",
        [co.tenantId, co.user.userId],
      );
      await co.as();
      const e = await rpc<{ subtotal_minor: string; tax_minor: string; total_minor: string }>(client, "api.create_expense($1)", [
        { expense_date: "2026-11-20", description: "Parts", lines: [
          { category_id: co.cat.parts, quantity: "3", unit_price_minor: "1999", tax_rate_id: rows[0]!.id },
        ] },
      ]);
      expect(e).toMatchObject({ subtotal_minor: "5997", tax_minor: "360", total_minor: "6357" });
    });
  });

  it("rejects unknown fields and fractional cents", async () => {
    await inRollbackTx(async (client) => {
      const co = await company(client);
      await co.as();
      expect(await errorCodeOf(client, "SELECT api.create_expense($1)", [{ ...draft(co.cat.repairs!), total_minor: "1" }])).toBe("22023");
      expect(await errorCodeOf(client, "SELECT api.create_expense($1)", [draft(co.cat.repairs!, "12.5")])).toBe("22023");
    });
  });

  it("submitted expenses cannot be edited; drafts can", async () => {
    await inRollbackTx(async (client) => {
      const co = await company(client);
      await co.as();
      const e = await rpc<{ id: string; version: number }>(client, "api.create_expense($1)", [draft(co.cat.repairs!)]);
      const edited = await rpc<{ total_minor: string; version: number }>(client, "api.update_expense_draft($1, $2, $3)", [
        e.id, e.version, draft(co.cat.repairs!, "500"),
      ]);
      expect(edited.total_minor).toBe("500");
      expect(await errorCodeOf(client, "SELECT api.update_expense_draft($1, $2, $3)", [e.id, e.version, draft(co.cat.repairs!)])).toBe("40001");
      await rpc(client, "api.submit_expense($1)", [e.id]);
      expect(await errorCodeOf(client, "SELECT api.update_expense_draft($1, $2, $3)", [e.id, edited.version + 1, draft(co.cat.repairs!)])).toBe("23514");
    });
  });

  it("partial and full payments move AP to cash; overpayment is refused", async () => {
    await inRollbackTx(async (client) => {
      const co = await company(client);
      await co.as();
      const e = await rpc<{ id: string }>(client, "api.create_expense($1)", [draft(co.cat.towing!, "10000", { submit: true })]);
      await rpc(client, "api.approve_expense($1)", [e.id]);

      await rpc(client, "api.record_payment($1)", [{ method: "check", reference: "1001", allocations: [{ expense_id: e.id, amount_minor: "4000" }] }]);
      let row = await rpc<{ status: string; paid_minor: string }>(client, "app.expense_json($1)", [e.id]);
      expect(row).toMatchObject({ status: "partially_paid", paid_minor: "4000" });

      expect(await errorCodeOf(client, "SELECT api.record_payment($1)", [
        { method: "cash", allocations: [{ expense_id: e.id, amount_minor: "6001" }] },
      ])).toBe("23514");

      await rpc(client, "api.record_payment($1)", [{ method: "cash", allocations: [{ expense_id: e.id, amount_minor: "6000" }] }]);
      row = await rpc(client, "app.expense_json($1)", [e.id]);
      expect(row).toMatchObject({ status: "paid", paid_minor: "10000" });

      const dash = await rpc<Record<string, string>>(client, "api.dashboard_totals()");
      expect(dash).toMatchObject({ total_minor: "10000", other_minor: "10000", unpaid_minor: "0" });
      const tb = await trialBalance(client, co.tenantId);
      expect(tb.d).toBe(tb.c);
    });
  });

  it("voiding an approved expense reverses its posting exactly; paid expenses must have payments voided first", async () => {
    await inRollbackTx(async (client) => {
      const co = await company(client);
      await co.as();
      const e = await rpc<{ id: string }>(client, "api.create_expense($1)", [draft(co.cat.repairs!, "7500", { submit: true })]);
      await rpc(client, "api.approve_expense($1)", [e.id]);
      const pay = await rpc<{ id: string }>(client, "api.record_payment($1)", [{ method: "ach", allocations: [{ expense_id: e.id, amount_minor: "7500" }] }]);

      expect(await errorCodeOf(client, "SELECT api.void_expense($1, 'dup')", [e.id])).toBe("23514");
      await rpc(client, "api.void_payment($1, 'wrong account')", [pay.id]);
      const voided = await rpc<{ status: string }>(client, "api.void_expense($1, 'duplicate entry')", [e.id]);
      expect(voided.status).toBe("voided");

      const dash = await rpc<Record<string, string>>(client, "api.dashboard_totals()");
      expect(dash).toMatchObject({ total_minor: "0", unpaid_minor: "0" });
      const tb = await trialBalance(client, co.tenantId);
      expect(tb.d).toBe(tb.c);
    });
  });

  it("expenses can never be deleted, even by the owner role through SQL", async () => {
    await inRollbackTx(async (client) => {
      const co = await company(client);
      await co.as();
      const e = await rpc<{ id: string }>(client, "api.create_expense($1)", [draft(co.cat.repairs!)]);
      expect(await errorCodeOf(client, "DELETE FROM app.expense WHERE id = $1", [e.id])).toBe("42501");
      expect(await errorCodeOf(client, "UPDATE app.expense SET total_minor = 1 WHERE id = $1", [e.id])).toBe("42501");
    });
  });

  it("idempotency key replays the original result and refuses a different body", async () => {
    await inRollbackTx(async (client) => {
      const co = await company(client);
      await co.as();
      const body = { ...draft(co.cat.repairs!), idempotency_key: "key-0001-abcdef" };
      const a = await rpc<{ id: string }>(client, "api.create_expense($1)", [body]);
      const b = await rpc<{ id: string }>(client, "api.create_expense($1)", [body]);
      expect(b.id).toBe(a.id);
      expect(await errorCodeOf(client, "SELECT api.create_expense($1)", [{ ...body, description: "other" }])).toBe("22023");
    });
  });

  it("self-approval is refused when the tenant forbids it (ADR 0016)", async () => {
    await inRollbackTx(async (client) => {
      const co = await company(client, "owner", true);
      await co.as();
      const e = await rpc<{ id: string }>(client, "api.create_expense($1)", [draft(co.cat.repairs!, "100", { submit: true })]);
      expect(await errorCodeOf(client, "SELECT api.approve_expense($1)", [e.id])).toBe("42501");
    });
  });

  it("drivers can create and submit but not approve, and see only their own expenses", async () => {
    await inRollbackTx(async (client) => {
      const owner = await company(client);
      const driver = await createUser(client, "driver@co.test");
      await client.query(`INSERT INTO app.membership (tenant_id, user_id, status, created_by) VALUES ($1, $2, 'active', $2)`, [owner.tenantId, driver.userId]);
      await client.query(`INSERT INTO app.user_role (tenant_id, user_id, role_id, created_by) SELECT $1, $2, id, $2 FROM app.role WHERE key = 'driver' AND tenant_id IS NULL`, [owner.tenantId, driver.userId]);
      await client.query(`INSERT INTO app.user_branch (tenant_id, user_id, branch_id, created_by) SELECT $1, $2, id, $2 FROM app.branch WHERE tenant_id = $1`, [owner.tenantId, driver.userId]);

      await owner.as();
      await rpc(client, "api.create_expense($1)", [draft(owner.cat.repairs!)]);

      await actAsOwner(client);
      await actAs(client, { sub: driver.userId, tenant_id: owner.tenantId, aal: "aal2", role: "authenticated" });
      const mine = await rpc<{ id: string }>(client, "api.create_expense($1)", [draft(owner.cat.roadside!, "9000", { submit: true })]);
      expect(await errorCodeOf(client, "SELECT api.approve_expense($1)", [mine.id])).toBe("42501");
      const { rows } = await client.query("SELECT id FROM app.expense");
      expect(rows.map((r) => r.id)).toEqual([mine.id]);
    });
  });

  it("closed periods refuse postings", async () => {
    await inRollbackTx(async (client) => {
      const co = await company(client);
      await co.as();
      const p = await rpc<{ id: string }>(client, "api.create_period('Nov', '2026-11-01', '2026-11-30')");
      await rpc(client, "api.close_period($1)", [p.id]);
      const e = await rpc<{ id: string }>(client, "api.create_expense($1)", [draft(co.cat.repairs!, "100", { submit: true })]);
      expect(await errorCodeOf(client, "SELECT api.approve_expense($1)", [e.id])).toBe("23514");
    });
  });

  it("every command leaves a hash-chained event that verifies, and the log is append-only", async () => {
    await inRollbackTx(async (client) => {
      const co = await company(client);
      await co.as();
      const e = await rpc<{ id: string }>(client, "api.create_expense($1)", [draft(co.cat.repairs!, "100", { submit: true })]);
      await rpc(client, "api.approve_expense($1)", [e.id]);
      const { rows } = await client.query<{ event_type: string }>(
        "SELECT event_type FROM app.domain_event WHERE stream_id = $1 ORDER BY stream_version", [e.id]);
      expect(rows.map((r) => r.event_type)).toEqual(["ExpenseDrafted", "ExpenseSubmitted", "ExpenseApproved"]);

      await actAsOwner(client);
      expect(await rpc(client, "app.verify_event_chain($1)", [co.tenantId])).toBeNull();
      expect(await errorCodeOf(client, "UPDATE app.domain_event SET payload = '{}' WHERE tenant_id = $1", [co.tenantId])).toBe("42501");
    });
  });
});

describe("legacy import", () => {
  it("imports legacy rows as approved (paid ones with a payment) and totals match to the cent", async () => {
    await inRollbackTx(async (client) => {
      await client.query(`CREATE TEMP TABLE IF NOT EXISTS _noop (x int)`);
      const exists = await client.query("SELECT to_regclass('public.expenses') IS NOT NULL AS e");
      if (!exists.rows[0].e) return; // seed not loaded
      await client.query("DELETE FROM public.expenses");
      await client.query(`INSERT INTO public.expenses (category, expense_date, unit_number, amount, description, paid) VALUES
        ('shop', '2026-10-01', 'T-9', 100.10, 'a', true), ('other', '2026-10-02', 't-9', 0.20, 'b', false)`);
      const t = await rpc<string>(client, "app.bootstrap_tenant('Imp', null, false)");
      const res = await rpc<Record<string, unknown>>(client, "app.import_legacy($1)", [t]);
      expect(res).toMatchObject({ imported: 2, paid: 1, units_created: 1, new_total_minor: "10030" });
      const again = await rpc<Record<string, unknown>>(client, "app.import_legacy($1)", [t]);
      expect(again).toMatchObject({ imported: 0 });
      const { rows } = await client.query<{ status: string }>("SELECT status FROM app.expense WHERE tenant_id = $1 ORDER BY legacy_id", [t]);
      expect(rows.map((r) => r.status)).toEqual(["paid", "approved"]);
      const tb = await trialBalance(client, t);
      expect(tb.d).toBe(tb.c);
    });
  });
});
