/**
 * Weekly driver payments (schema pay): weeks carry drivers over with blank numbers, records are
 * protected from deletion, driver edits reach only current weeks, and access is role-based.
 */
import type pg from "pg";
import { describe, expect, it } from "vitest";
import { actAs, errorCodeOf, inRollbackTx } from "./db.js";
import { createUser } from "./fixtures.js";

type Client = pg.Client;

async function company(client: Client) {
  await client.query("RESET ROLE");
  const owner = await createUser(client, `owner-${Math.random().toString(36).slice(2)}@co.test`);
  const { rows } = await client.query<{ t: string }>("SELECT app.bootstrap_tenant('Co', $1, false) AS t", [owner.userId]);
  const tenantId = rows[0]!.t;
  const as = (userId: string) => actAs(client, { sub: userId, tenant_id: tenantId, aal: "aal2", role: "authenticated" });
  async function member(roleKey: string) {
    await client.query("RESET ROLE");
    const u = await createUser(client, `${roleKey}-${Math.random().toString(36).slice(2)}@co.test`);
    await client.query(`INSERT INTO app.membership (tenant_id, user_id, status, created_by) VALUES ($1, $2, 'active', $2)`, [tenantId, u.userId]);
    await client.query(
      `INSERT INTO app.user_role (tenant_id, user_id, role_id, created_by)
       SELECT $1, $2, id, $2 FROM app.role WHERE key = $3 AND tenant_id IS NULL`,
      [tenantId, u.userId, roleKey],
    );
    return { asMe: () => as(u.userId) };
  }
  return { tenantId, asOwner: () => as(owner.userId), member };
}

async function one<T>(client: Client, sql: string, params: unknown[] = []): Promise<T> {
  const { rows } = await client.query(sql, params);
  return rows[0] as T;
}

const iso = (d: Date) => d.toISOString().slice(0, 10);
const daysFromToday = (n: number) => iso(new Date(Date.now() + n * 86400000));

async function setup(client: Client) {
  const co = await company(client);
  await co.asOwner();
  const c = await one<{ id: string; name: string }>(client, "SELECT id, name FROM pay.company");
  const d1 = await one<{ id: string }>(client,
    "INSERT INTO pay.driver (company_id, name, truck_number) VALUES ($1, 'Sam Driver', '101') RETURNING id", [c.id]);
  const d2 = await one<{ id: string }>(client,
    "INSERT INTO pay.driver (company_id, name, truck_number) VALUES ($1, 'Ali Driver', '102') RETURNING id", [c.id]);
  return { co, c, d1, d2 };
}

async function openWeek(client: Client, start: string) {
  return (await one<{ w: string }>(client, "SELECT pay.open_week($1) AS w", [start])).w;
}

describe("payroll: weekly sheets", () => {
  it("seeds the main company and creates a week with every active driver and blank numbers", async () => {
    await inRollbackTx(async (client) => {
      const { c, d2 } = await setup(client);
      expect(c.name).toBe("ALSAQQAF LOGISTICS LLC");

      const w1 = await openWeek(client, "2026-11-15");
      const wk = await one<{ week_end: string }>(client, "SELECT week_end::text FROM pay.week WHERE id = $1", [w1]);
      expect(wk.week_end).toBe("2026-11-21");
      expect(await openWeek(client, "2026-11-15")).toBe(w1); // opening again returns the same sheet

      const { rows } = await client.query("SELECT driver_name, truck_number, pct, load_pay, status FROM pay.line WHERE week_id = $1 ORDER BY driver_name", [w1]);
      expect(rows).toEqual([
        { driver_name: "Ali Driver", truck_number: "102", pct: "12.000", load_pay: null, status: "not_paid" },
        { driver_name: "Sam Driver", truck_number: "101", pct: "12.000", load_pay: null, status: "not_paid" },
      ]);

      await client.query("UPDATE pay.line SET load_pay = 2500, fuel = 600, status = 'paid' WHERE week_id = $1", [w1]);
      await client.query("UPDATE pay.driver SET active = false WHERE id = $1", [d2.id]);
      const w2 = await openWeek(client, "2026-11-22");
      const next = await client.query("SELECT driver_name, load_pay, fuel, status FROM pay.line WHERE week_id = $1", [w2]);
      expect(next.rows).toEqual([{ driver_name: "Sam Driver", load_pay: null, fuel: null, status: "not_paid" }]);
      // the earlier week is untouched
      const prev = await one<{ n: string }>(client, "SELECT count(*) AS n FROM pay.line WHERE week_id = $1 AND load_pay = 2500", [w1]);
      expect(Number(prev.n)).toBe(2);
    });
  });

  it("protects weeks and lines that hold payment records", async () => {
    await inRollbackTx(async (client) => {
      const { d1 } = await setup(client);
      const w = await openWeek(client, "2026-11-15");
      await client.query("UPDATE pay.line SET load_pay = 100 WHERE week_id = $1 AND driver_id = $2", [w, d1.id]);

      expect(await errorCodeOf(client, "DELETE FROM pay.line WHERE week_id = $1 AND driver_id = $2", [w, d1.id])).toBe("23001");
      expect(await errorCodeOf(client, "DELETE FROM pay.week WHERE id = $1", [w])).toBe("23001");
      // a driver with history is archived, not deleted; one without history is deleted
      expect((await one<{ r: string }>(client, "SELECT pay.remove_driver($1) AS r", [d1.id])).r).toBe("archived");
      const kept = await one<{ active: boolean }>(client, "SELECT active FROM pay.driver WHERE id = $1", [d1.id]);
      expect(kept.active).toBe(false);

      // an empty week can be deleted (e.g. created by mistake)
      await client.query("UPDATE pay.line SET load_pay = null WHERE week_id = $1", [w]);
      await client.query("DELETE FROM pay.week WHERE id = $1", [w]);
      expect((await one<{ n: string }>(client, "SELECT count(*) AS n FROM pay.week")).n).toBe("0");
    });
  });

  it("carries driver edits and new drivers into current weeks only", async () => {
    await inRollbackTx(async (client) => {
      const { c, d1 } = await setup(client);
      const past = await openWeek(client, daysFromToday(-30));
      const current = await openWeek(client, daysFromToday(-2));

      await client.query("UPDATE pay.driver SET name = 'Sam Renamed', truck_number = '909' WHERE id = $1", [d1.id]);
      const p = await one<{ driver_name: string; truck_number: string }>(client,
        "SELECT driver_name, truck_number FROM pay.line WHERE week_id = $1 AND driver_id = $2", [past, d1.id]);
      expect(p).toEqual({ driver_name: "Sam Driver", truck_number: "101" });
      const cur = await one<{ driver_name: string; truck_number: string }>(client,
        "SELECT driver_name, truck_number FROM pay.line WHERE week_id = $1 AND driver_id = $2", [current, d1.id]);
      expect(cur).toEqual({ driver_name: "Sam Renamed", truck_number: "909" });

      await client.query("INSERT INTO pay.driver (company_id, name, truck_number) VALUES ($1, 'New Hire', '303')", [c.id]);
      const counts = await client.query("SELECT week_id, count(*)::int AS n FROM pay.line GROUP BY week_id");
      const byWeek = Object.fromEntries(counts.rows.map(r => [r.week_id, r.n]));
      expect(byWeek[past]).toBe(2);
      expect(byWeek[current]).toBe(3);
    });
  });

  it("keeps each week's formulas, and saves new defaults for the chosen weeks", async () => {
    await inRollbackTx(async (client) => {
      await setup(client);
      const past = await openWeek(client, daysFromToday(-30));
      const current = await openWeek(client, daysFromToday(-2));
      const f = { pct_amount: "load_pay * pct / 100", driver_payment: "", total: "load_pay - fuel", net: "total", owed: "driver_payment - paid" };
      await client.query("SELECT pay.save_formulas($1, 'current')", [JSON.stringify(f)]);
      const rows = await client.query("SELECT id, formulas->>'total' AS total FROM pay.week");
      const t = Object.fromEntries(rows.rows.map(r => [r.id, r.total]));
      expect(t[current]).toBe("load_pay - fuel");
      expect(t[past]).toBe("load_pay - pct_amount - fuel - deduction - tolls + credit");
      const s = await one<{ total: string }>(client, "SELECT formulas->>'total' AS total FROM pay.settings");
      expect(s.total).toBe("load_pay - fuel");
    });
  });

  it("limits payroll by role and keeps companies apart", async () => {
    await inRollbackTx(async (client) => {
      const { co } = await setup(client);
      const w = await openWeek(client, "2026-11-15");

      const accountant = await co.member("accountant");
      await accountant.asMe();
      await client.query("UPDATE pay.line SET load_pay = 10 WHERE week_id = $1", [w]);
      expect(await errorCodeOf(client, "SELECT pay.save_formulas('{}'::jsonb, 'new')")).toBe("42501");

      const auditor = await co.member("auditor");
      await auditor.asMe();
      expect((await one<{ n: string }>(client, "SELECT count(*) AS n FROM pay.line")).n).toBe("2");
      const upd = await client.query("UPDATE pay.line SET load_pay = 99 WHERE week_id = $1", [w]);
      expect(upd.rowCount).toBe(0);
      expect(await errorCodeOf(client, "SELECT pay.open_week('2026-12-06')")).toBe("42501");

      const clerk = await co.member("shop_clerk");
      await clerk.asMe();
      expect((await one<{ n: string }>(client, "SELECT count(*) AS n FROM pay.line")).n).toBe("0");

      const other = await company(client);
      await other.asOwner();
      expect((await one<{ n: string }>(client, "SELECT count(*) AS n FROM pay.line")).n).toBe("0");
      expect((await one<{ n: string }>(client, "SELECT count(*) AS n FROM pay.company")).n).toBe("1");
    });
  });
});

describe("payroll: office staff and company payments received", () => {
  it("keeps office staff and duplicate driver names as separate rows, in their own companies", async () => {
    await inRollbackTx(async (client) => {
      await setup(client);
      const lts = await one<{ id: string }>(client, "INSERT INTO pay.company (name, sort) VALUES ('LTS LOGISTICS', 50) RETURNING id");
      const staff = await one<{ id: string; kind: string }>(client, "INSERT INTO pay.company (name, sort, kind) VALUES ('OFFICE STAFF', 1000, 'staff') RETURNING id, kind");
      expect(staff.kind).toBe("staff");
      await client.query("INSERT INTO pay.driver (company_id, name, truck_number) VALUES ($1, 'Sam Driver', '007')", [lts.id]);
      await client.query("INSERT INTO pay.driver (company_id, name) VALUES ($1, 'Zaman')", [staff.id]);
      const w = await openWeek(client, "2026-11-15");
      const { rows } = await client.query(
        "SELECT c.name AS company, l.driver_name, l.truck_number FROM pay.line l JOIN pay.company c ON c.id = l.company_id WHERE l.week_id = $1 ORDER BY c.sort, l.driver_name", [w]);
      expect(rows).toEqual([
        { company: "ALSAQQAF LOGISTICS LLC", driver_name: "Ali Driver", truck_number: "102" },
        { company: "ALSAQQAF LOGISTICS LLC", driver_name: "Sam Driver", truck_number: "101" },
        { company: "LTS LOGISTICS", driver_name: "Sam Driver", truck_number: "007" },
        { company: "OFFICE STAFF", driver_name: "Zaman", truck_number: null },
      ]);
      expect(await errorCodeOf(client, "INSERT INTO pay.company (name, kind) VALUES ('X', 'other')")).toBe("23514");
    });
  });

  it("records pay received per company per week and protects it from deletion", async () => {
    await inRollbackTx(async (client) => {
      const { c, co } = await setup(client);
      const w = await openWeek(client, "2026-11-15");
      const r = await one<{ id: string }>(client, "INSERT INTO pay.company_receipt (week_id, company_id) VALUES ($1, $2) RETURNING id", [w, c.id]);
      expect(await errorCodeOf(client, "INSERT INTO pay.company_receipt (week_id, company_id) VALUES ($1, $2)", [w, c.id])).toBe("23505");
      await client.query("UPDATE pay.company_receipt SET amount = 12500, status = 'received' WHERE id = $1", [r.id]);

      expect(await errorCodeOf(client, "DELETE FROM pay.company_receipt WHERE id = $1", [r.id])).toBe("23001");
      expect(await errorCodeOf(client, "DELETE FROM pay.week WHERE id = $1", [w])).toBe("23001");
      expect((await one<{ r: string }>(client, "SELECT pay.remove_company($1) AS r", [c.id])).r).toBe("archived");

      const auditor = await co.member("auditor");
      await auditor.asMe();
      expect((await one<{ n: string }>(client, "SELECT count(*) AS n FROM pay.company_receipt")).n).toBe("1");
      expect((await client.query("UPDATE pay.company_receipt SET amount = 1 WHERE id = $1", [r.id])).rowCount).toBe(0);

      const other = await company(client);
      await other.asOwner();
      expect((await one<{ n: string }>(client, "SELECT count(*) AS n FROM pay.company_receipt")).n).toBe("0");
    });
  });
});
