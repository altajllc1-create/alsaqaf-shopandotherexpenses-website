/**
 * Truck Expenses redesign (migration 20261207100000): notes on an expense, the Dashboard totals
 * (week / month / year / all time, per truck) and the grouped reports. Totals must follow edits
 * and deletes immediately.
 */
import type pg from "pg";
import { describe, expect, it } from "vitest";
import { actAs, errorCodeOf, inRollbackTx } from "./db.js";
import { createUser } from "./fixtures.js";

type Client = pg.Client;

async function company(client: Client) {
  const user = await createUser(client, `owner-${Math.random().toString(36).slice(2)}@co.test`);
  const { rows } = await client.query<{ t: string }>("SELECT app.bootstrap_tenant('Co', $1, false) AS t", [user.userId]);
  const tenantId = rows[0]!.t;
  const cats = await client.query<{ key: string; id: string }>("SELECT key, id FROM app.expense_category WHERE tenant_id = $1", [tenantId]);
  const cat = Object.fromEntries(cats.rows.map((r) => [r.key, r.id]));
  const as = () => actAs(client, { sub: user.userId, tenant_id: tenantId, aal: "aal2", role: "authenticated" });
  return { tenantId, cat, as };
}

async function rpc<T = Record<string, any>>(client: Client, sql: string, params: unknown[] = []): Promise<T> {
  const { rows } = await client.query<{ r: T }>(`SELECT ${sql} AS r`, params);
  return rows[0]!.r;
}

const bill = (date: string, cents: string, lines: Array<{ category_id: string; unit_price_minor: string }>, extra: Record<string, unknown> = {}) => ({
  expense_date: date,
  description: "Repair",
  lines,
  idempotency_key: crypto.randomUUID(),
  ...extra,
});

// Wednesday 2026-11-25 → week starts Sunday 2026-11-22
const TODAY = "2026-11-25";

async function setup(client: Client) {
  const co = await company(client);
  await co.as();
  const t101 = await rpc(client, "api.register_unit($1)", [{ unit_number: "101" }]);
  const t202 = await rpc(client, "api.register_unit($1)", [{ unit_number: "202" }]);
  const shop = await rpc(client, "api.register_vendor($1)", [{ name: "Joe's Diesel" }]);
  const save = (b: Record<string, unknown>) => rpc(client, "api.save_expense(null, null, $1, false)", [b]);
  const r = co.cat.repairs!, p = co.cat.parts!;
  const e = {
    week101: await save(bill("2026-11-24", "", [{ category_id: r, unit_price_minor: "10000" }], { unit_id: t101.id, vendor_id: shop.id, notes: "  warranty until 2027  " })),
    month101: await save(bill("2026-11-03", "", [{ category_id: r, unit_price_minor: "5000" }, { category_id: p, unit_price_minor: "2500" }], { unit_id: t101.id })),
    year202: await save(bill("2026-03-01", "", [{ category_id: p, unit_price_minor: "40000" }], { unit_id: t202.id, vendor_id: shop.id })),
    lastYear202: await save(bill("2025-12-30", "", [{ category_id: r, unit_price_minor: "99900" }], { unit_id: t202.id })),
    noTruck: await save(bill("2026-11-22", "", [{ category_id: co.cat.towing!, unit_price_minor: "1234" }])),
  };
  return { co, t101, t202, shop, e };
}

describe("expense redesign", () => {
  it("saves notes (trimmed), lets them be edited or cleared, and makes them searchable", async () => {
    await inRollbackTx(async (client) => {
      const { co, e } = await setup(client);
      expect(e.week101.notes).toBe("warranty until 2027");
      const found = await client.query("SELECT id, notes FROM app.expense_list WHERE search_text LIKE '%warranty%'");
      expect(found.rows).toEqual([{ id: e.week101.id, notes: "warranty until 2027" }]);

      const { idempotency_key, ...rest } = bill("2026-11-24", "", [{ category_id: co.cat.repairs!, unit_price_minor: "10000" }], { notes: "" });
      const edited = await rpc(client, "api.save_expense($1, $2, $3, false)", [e.week101.id, e.week101.version, rest]);
      expect(edited.notes).toBeNull();
      await co.as();
      expect(await errorCodeOf(client, "SELECT api.save_expense(null, null, $1, false)",
        [bill("2026-11-24", "", [{ category_id: co.cat.repairs!, unit_price_minor: "1" }], { notes: "x".repeat(4001) })])).not.toBeNull();
    });
  });

  it("dashboard: week (Sunday start), month, year and all-time totals, overall and per truck", async () => {
    await inRollbackTx(async (client) => {
      const { co, t101, t202 } = await setup(client);
      await co.as();
      const d = await rpc(client, "api.expense_dashboard($1)", [TODAY]);
      expect(d.week_from).toBe("2026-11-22");
      expect(d.week).toEqual({ count: 2, total_minor: "11234" });          // 10000 + 1234
      expect(d.month).toEqual({ count: 3, total_minor: "18734" });         // + 7500
      expect(d.year).toEqual({ count: 4, total_minor: "58734" });          // + 40000
      expect(d.all).toEqual({ count: 5, total_minor: "158634" });          // + 99900
      const by = Object.fromEntries(d.units.map((u: any) => [u.unit_number ?? "none", u]));
      expect(by["101"]).toMatchObject({ unit_id: t101.id, week_minor: "10000", month_minor: "17500", year_minor: "17500", all_minor: "17500", count: 2, year_count: 2, last_date: "2026-11-24" });
      expect(by["202"]).toMatchObject({ unit_id: t202.id, week_minor: "0", month_minor: "0", year_minor: "40000", all_minor: "139900", count: 2, year_count: 1 });
      expect(by["none"]).toMatchObject({ unit_id: null, week_minor: "1234", all_minor: "1234" });
      // sorted by this year's spending
      expect(d.units[0].unit_number).toBe("202");
    });
  });

  it("totals follow edits and deletes immediately", async () => {
    await inRollbackTx(async (client) => {
      const { co, t202, e } = await setup(client);
      // move the $100 week bill from truck 101 to 202 and make it $300
      const { idempotency_key, ...rest } = bill("2026-11-24", "", [{ category_id: co.cat.repairs!, unit_price_minor: "30000" }], { unit_id: t202.id });
      await rpc(client, "api.save_expense($1, $2, $3, false)", [e.week101.id, e.week101.version, rest]);
      await co.as();
      let d = await rpc(client, "api.expense_dashboard($1)", [TODAY]);
      expect(d.week.total_minor).toBe("31234");
      let by = Object.fromEntries(d.units.map((u: any) => [u.unit_number ?? "none", u]));
      expect(by["101"].week_minor).toBe("0");
      expect(by["202"].week_minor).toBe("30000");

      await rpc(client, "api.delete_expense($1)", [e.week101.id]);
      await co.as();
      d = await rpc(client, "api.expense_dashboard($1)", [TODAY]);
      expect(d.week).toEqual({ count: 1, total_minor: "1234" });
      expect(d.all.count).toBe(4);
      by = Object.fromEntries(d.units.map((u: any) => [u.unit_number ?? "none", u]));
      expect(by["202"].all_minor).toBe("139900");

      await rpc(client, "api.restore_expense($1)", [e.week101.id]);
      await co.as();
      d = await rpc(client, "api.expense_dashboard($1)", [TODAY]);
      expect(d.week.total_minor).toBe("31234");
    });
  });

  it("reports group by week, month, year, truck, shop and category", async () => {
    await inRollbackTx(async (client) => {
      const { co, t101, t202, shop } = await setup(client);
      await co.as();
      const q = async (dim: string, from: string | null = null, to: string | null = null, unit: string | null = null) =>
        (await client.query("SELECT * FROM api.expense_report($1, $2, $3, $4)", [dim, from, to, unit])).rows;

      expect(await q("year")).toEqual([
        { key: "2026", label: null, count: "4", total_minor: "58734" },
        { key: "2025", label: null, count: "1", total_minor: "99900" },
      ]);
      expect((await q("month", "2026-01-01", "2026-12-31")).map((r) => [r.key, r.total_minor])).toEqual([
        ["2026-11", "18734"], ["2026-03", "40000"],
      ]);
      expect((await q("week", "2026-11-01", "2026-11-30")).map((r) => [r.key, r.total_minor])).toEqual([
        ["2026-11-22", "11234"], ["2026-11-01", "7500"],
      ]);
      const units = await q("unit", "2026-01-01", "2026-12-31");
      expect(units.map((r) => [r.key, r.label, r.total_minor])).toEqual([
        [t202.id, "202", "40000"], [t101.id, "101", "17500"], ["", null, "1234"],
      ]);
      const vendors = await q("vendor");
      expect(vendors.find((r) => r.key === shop.id)).toMatchObject({ label: "Joe's Diesel", count: "2", total_minor: "50000" });
      // a bill split across categories counts in each; totals add up to the bills' total
      const cats = await q("category", "2026-11-01", "2026-11-30", t101.id);
      expect(cats.map((r) => [r.key, r.count, r.total_minor])).toEqual([["repairs", "2", "15000"], ["parts", "1", "2500"]]);
      expect(await errorCodeOf(client, "SELECT * FROM api.expense_report('nope')")).toBe("22023");
    });
  });

  it("deletes and restores shops and trucks; their past expenses still count", async () => {
    await inRollbackTx(async (client) => {
      const { co, t101, shop } = await setup(client);
      await rpc(client, "api.delete_vendor($1)", [shop.id]);
      await rpc(client, "api.delete_unit($1)", [t101.id]);
      await co.as();
      const live = await client.query("SELECT id FROM app.vendor WHERE deleted_at IS NULL");
      expect(live.rows.map((r) => r.id)).not.toContain(shop.id);
      // money already spent stays in the totals and the truck stays visible while it has expenses
      const d = await rpc(client, "api.expense_dashboard($1)", [TODAY]);
      expect(d.all.total_minor).toBe("158634");
      expect(d.units.find((u: any) => u.unit_id === t101.id)).toMatchObject({ deleted: true, all_minor: "17500" });
      // a deleted truck with no expenses disappears
      const spare = await rpc(client, "api.register_unit($1)", [{ unit_number: "999" }]);
      await rpc(client, "api.delete_unit($1)", [spare.id]);
      await co.as();
      expect((await rpc(client, "api.expense_dashboard($1)", [TODAY])).units.find((u: any) => u.unit_id === spare.id)).toBeUndefined();
      // adding the same name again brings the old one back
      await co.as();
      const again = await rpc(client, "api.register_vendor($1)", [{ name: "JOE'S DIESEL" }]);
      expect(again).toMatchObject({ id: shop.id, deleted_at: null, is_active: true });
      await co.as();
      expect((await rpc(client, "api.restore_unit($1)", [t101.id])).deleted_at).toBeNull();
      await co.as();
      expect(await errorCodeOf(client, "SELECT api.restore_unit($1)", [t101.id])).toBe("P0002");
    });
  });

  it("another company sees none of it", async () => {
    await inRollbackTx(async (client) => {
      await setup(client);
      await client.query("RESET ROLE");
      const other = await company(client);
      await other.as();
      const d = await rpc(client, "api.expense_dashboard($1)", [TODAY]);
      expect(d.all).toEqual({ count: 0, total_minor: "0" });
      expect((await client.query("SELECT * FROM api.expense_report('vendor')")).rows).toEqual([]);
    });
  });
});
