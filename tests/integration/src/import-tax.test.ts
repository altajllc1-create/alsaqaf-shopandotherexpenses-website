/**
 * Historical import (ADR 0021) and the Year-End Tax Center (ADR 0022).
 */
import type pg from "pg";
import { describe, expect, it } from "vitest";
import { actAs, errorCodeOf, inRollbackTx } from "./db.js";
import { createUser } from "./fixtures.js";

type Client = pg.Client;

async function one<T>(client: Client, sql: string, params: unknown[] = []): Promise<T> {
  const { rows } = await client.query(sql, params);
  return rows[0] as T;
}

async function company(client: Client) {
  await client.query("RESET ROLE");
  const owner = await createUser(client, `owner-${Math.random().toString(36).slice(2)}@co.test`);
  const tenantId = (await one<{ t: string }>(client, "SELECT app.bootstrap_tenant('Co', $1, false) AS t", [owner.userId])).t;
  const as = (userId: string) => actAs(client, { sub: userId, tenant_id: tenantId, aal: "aal1", role: "authenticated" });
  async function member(roleKey: string) {
    await client.query("RESET ROLE");
    const u = await createUser(client, `${roleKey}-${Math.random().toString(36).slice(2)}@co.test`);
    await client.query(`INSERT INTO app.membership (tenant_id, user_id, status, created_by) VALUES ($1, $2, 'active', $2)`, [tenantId, u.userId]);
    await client.query(`INSERT INTO app.user_role (tenant_id, user_id, role_id, created_by)
                        SELECT $1, $2, id, $2 FROM app.role WHERE key = $3 AND tenant_id IS NULL`, [tenantId, u.userId, roleKey]);
    return { asMe: () => as(u.userId) };
  }
  return { tenantId, asOwner: () => as(owner.userId), member };
}

/** A batch with two lines for one source company/driver, staged as the loader does (migration owner). */
async function stage(client: Client, tenantId: string, companyId: string, weekStart: string) {
  await client.query("RESET ROLE");
  const b = await one<{ id: string }>(client,
    `INSERT INTO pay.import_batch (tenant_id, source_name, parser) VALUES ($1, 'sheet.pdf', 'test') RETURNING id`, [tenantId]);
  await client.query(`INSERT INTO pay.import_company_map (batch_id, tenant_id, source_company, company_id) VALUES ($1, $2, 'Old Co', $3)`,
    [b.id, tenantId, companyId]);
  await client.query(`INSERT INTO pay.import_driver_map (batch_id, tenant_id, source_company, source_name, new_name, new_truck)
                      VALUES ($1, $2, 'Old Co', 'Hmza Yahia', 'Hamza Yahya', '007')`, [b.id, tenantId]);
  for (const [seq, paid, ref] of [[1, 2000, "p1:10"], [2, 1500, "p1:20"]] as const) {
    await client.query(
      `INSERT INTO pay.import_row (tenant_id, batch_id, seq, kind, block, source_ref, week_basis, week_start, source_company, source_name, source_truck, v, target_pct, target_status)
       VALUES ($1, $2, $3, 'line', $3, $4, 'label', $5::date + ($3 - 1) * 7, 'Old Co', 'Hmza Yahia', '007', $6, 10, 'paid')`,
      [tenantId, b.id, seq, ref, weekStart, JSON.stringify({ load_pay: 4000, pct_amount: 400, fuel: 900, deduction: 55, driver_payed: paid, paid, status: "Paid", total: 645, net: 2645 })]);
  }
  return b.id;
}

describe("historical import", () => {
  it("writes nothing until every row is decided and mapped, then creates archived history with its source", async () => {
    await inRollbackTx(async (client) => {
      const co = await company(client);
      const c = await one<{ id: string }>(client, "SELECT id FROM pay.company WHERE tenant_id = $1", [co.tenantId]);
      const batch = await stage(client, co.tenantId, c.id, "2026-01-18");
      await co.asOwner();
      const rows = (await client.query<{ id: string }>("SELECT id FROM pay.import_row WHERE batch_id = $1 ORDER BY seq", [batch])).rows.map(r => r.id);

      expect(await errorCodeOf(client, "SELECT pay.import_finalize($1)", [batch])).toBe("22023"); // pending + unconfirmed
      expect(await errorCodeOf(client, "SELECT pay.import_decide($1, $2, 'excluded', '')", [batch, rows])).toBe("22023"); // needs a reason
      await client.query("SELECT pay.import_decide($1, $2, 'approved')", [batch, rows]);
      expect(await errorCodeOf(client, "SELECT pay.import_finalize($1)", [batch])).toBe("22023"); // mappings not confirmed
      await client.query("SELECT pay.import_map_company($1, 'Old Co', $2, null)", [batch, c.id]);
      await client.query("SELECT pay.import_map_driver($1, 'Old Co', 'Hmza Yahia', null, 'Hamza Yahya', '007')", [batch]);
      const res = await one<{ r: Record<string, number> }>(client, "SELECT pay.import_finalize($1) AS r", [batch]);
      expect(res.r).toMatchObject({ weeks_created: 2, lines_created: 2, drivers_created: 1 });

      const lines = (await client.query(
        `SELECT w.week_start::text, w.source, l.driver_name, l.truck_number, l.load_pay, l.paid_amount, l.pct, l.status, l.source_values->>'net' AS sheet_net
           FROM pay.line l JOIN pay.week w ON w.id = l.week_id ORDER BY w.week_start`)).rows;
      expect(lines).toEqual([
        { week_start: "2026-01-18", source: "import", driver_name: "Hamza Yahya", truck_number: "007", load_pay: "4000.00", paid_amount: "2000.00", pct: "10.000", status: "paid", sheet_net: "2645" },
        { week_start: "2026-01-25", source: "import", driver_name: "Hamza Yahya", truck_number: "007", load_pay: "4000.00", paid_amount: "1500.00", pct: "10.000", status: "paid", sheet_net: "2645" },
      ]);
      const d = await one<{ active: boolean }>(client, "SELECT active FROM pay.driver WHERE name = 'Hamza Yahya'");
      expect(d.active).toBe(false); // history only; doesn't join new weeks

      // Finalized: frozen, and the provenance of a line can't be edited.
      expect(await errorCodeOf(client, "SELECT pay.import_decide($1, $2, 'pending')", [batch, rows])).toBe("22023");
      expect(await errorCodeOf(client, "UPDATE pay.line SET source_values = '{}' WHERE import_row_id IS NOT NULL")).toBe("42501");
      const rec = await one<{ r: Array<Record<string, unknown>> }>(client, "SELECT pay.import_reconciliation($1) AS r", [batch]);
      expect(rec.r[0]).toMatchObject({ source_rows: 2, imported_rows: 2, source_paid: 3500, imported_paid: 3500 });
    });
  });

  it("refuses to overwrite a payment already entered on the website", async () => {
    await inRollbackTx(async (client) => {
      const co = await company(client);
      const c = await one<{ id: string }>(client, "SELECT id FROM pay.company WHERE tenant_id = $1", [co.tenantId]);
      await co.asOwner();
      const drv = await one<{ id: string }>(client, "INSERT INTO pay.driver (company_id, name, truck_number) VALUES ($1, 'Hamza Yahya', '007') RETURNING id", [c.id]);
      const w = await one<{ w: string }>(client, "SELECT pay.open_week('2026-01-18') AS w");
      await client.query("UPDATE pay.line SET load_pay = 1 WHERE week_id = $1", [w.w]);
      const batch = await stage(client, co.tenantId, c.id, "2026-01-18");
      await co.asOwner();
      const rows = (await client.query<{ id: string }>("SELECT id FROM pay.import_row WHERE batch_id = $1", [batch])).rows.map(r => r.id);
      await client.query("SELECT pay.import_decide($1, $2, 'approved')", [batch, rows]);
      await client.query("SELECT pay.import_map_company($1, 'Old Co', $2, null)", [batch, c.id]);
      await client.query("SELECT pay.import_map_driver($1, 'Old Co', 'Hmza Yahia', $2, null, null)", [batch, drv.id]);
      expect(await errorCodeOf(client, "SELECT pay.import_finalize($1)", [batch])).toBe("23505");
    });
  });

  it("never adds two source rows for one person in one week together", async () => {
    await inRollbackTx(async (client) => {
      const co = await company(client);
      const c = await one<{ id: string }>(client, "SELECT id FROM pay.company WHERE tenant_id = $1", [co.tenantId]);
      const batch = await stage(client, co.tenantId, c.id, "2026-01-18");
      await client.query("UPDATE pay.import_row SET week_start = '2026-01-18' WHERE batch_id = $1", [batch]); // both rows, same week
      await co.asOwner();
      const rows = (await client.query<{ id: string }>("SELECT id FROM pay.import_row WHERE batch_id = $1", [batch])).rows.map(r => r.id);
      await client.query("SELECT pay.import_decide($1, $2, 'approved')", [batch, rows]);
      await client.query("SELECT pay.import_map_company($1, 'Old Co', $2, null)", [batch, c.id]);
      await client.query("SELECT pay.import_map_driver($1, 'Old Co', 'Hmza Yahia', null, 'Hamza Yahya', '007')", [batch]);
      expect(await errorCodeOf(client, "SELECT pay.import_finalize($1)", [batch])).toBe("23505");
    });
  });

  it("combines two rows of one person in one week only when chosen, and reconciles the line once", async () => {
    await inRollbackTx(async (client) => {
      const co = await company(client);
      const c = await one<{ id: string }>(client, "SELECT id FROM pay.company WHERE tenant_id = $1", [co.tenantId]);
      const batch = await stage(client, co.tenantId, c.id, "2026-01-18");
      await client.query("UPDATE pay.import_row SET week_start = '2026-01-18' WHERE batch_id = $1", [batch]);
      await co.asOwner();
      const rows = (await client.query<{ id: string }>("SELECT id FROM pay.import_row WHERE batch_id = $1", [batch])).rows.map(r => r.id);
      expect(await errorCodeOf(client, "SELECT pay.import_combine($1, $2, '')", [batch, rows])).toBe("22023"); // needs a reason
      await client.query("SELECT pay.import_combine($1, $2, 'same person')", [batch, rows]);
      await client.query("SELECT pay.import_decide($1, $2, 'approved')", [batch, rows]);
      await client.query("SELECT pay.import_map_company($1, 'Old Co', $2, null)", [batch, c.id]);
      await client.query("SELECT pay.import_map_driver($1, 'Old Co', 'Hmza Yahia', null, 'Hamza Yahya', '007')", [batch]);
      const res = await one<{ r: Record<string, number> }>(client, "SELECT pay.import_finalize($1) AS r", [batch]);
      expect(res.r).toMatchObject({ lines_created: 1, lines_combined: 1 });
      const l = await one<{ paid_amount: string; load_pay: string; n: number }>(client,
        "SELECT paid_amount, load_pay, jsonb_array_length(source_values->'combined') AS n FROM pay.line WHERE import_row_id IS NOT NULL");
      expect(l).toEqual({ paid_amount: "3500.00", load_pay: "8000.00", n: 2 });
      const rec = await one<{ r: Array<Record<string, unknown>> }>(client, "SELECT pay.import_reconciliation($1) AS r", [batch]);
      expect(rec.r[0]).toMatchObject({ source_rows: 2, imported_rows: 2, website_lines: 1, source_paid: 3500, imported_paid: 3500 });
    });
  });

  it("attaches the original file once, only from the batch's own folder", async () => {
    await inRollbackTx(async (client) => {
      const co = await company(client);
      const c = await one<{ id: string }>(client, "SELECT id FROM pay.company WHERE tenant_id = $1", [co.tenantId]);
      const batch = await stage(client, co.tenantId, c.id, "2026-01-18");
      const path = `${co.tenantId}/${batch}/sheet.pdf`;
      await client.query("INSERT INTO storage.objects (bucket_id, name) VALUES ('import-sources', $1)", [path]);
      await co.asOwner();
      expect(await errorCodeOf(client, "SELECT pay.import_set_source($1, $2)", [batch, `${co.tenantId}/other/sheet.pdf`])).toBe("22023");
      await client.query("SELECT pay.import_set_source($1, $2)", [batch, path]);
      expect((await one<{ p: string }>(client, "SELECT source_path AS p FROM pay.import_batch WHERE id = $1", [batch])).p).toBe(path);
      expect(await errorCodeOf(client, "SELECT pay.import_set_source($1, $2)", [batch, path])).toBe("23505");
    });
  });

  it("is hidden from people without the import permission", async () => {
    await inRollbackTx(async (client) => {
      const co = await company(client);
      const c = await one<{ id: string }>(client, "SELECT id FROM pay.company WHERE tenant_id = $1", [co.tenantId]);
      await stage(client, co.tenantId, c.id, "2026-01-18");
      const acct = await co.member("accountant");
      await acct.asMe();
      expect((await client.query("SELECT * FROM pay.import_row")).rowCount).toBe(0);
    });
  });
});

describe("tax center", () => {
  async function taxSetup(client: Client) {
    const co = await company(client);
    await co.asOwner();
    const c = await one<{ id: string }>(client, "SELECT id FROM pay.company WHERE tenant_id = $1", [co.tenantId]);
    const d = await one<{ id: string }>(client, "INSERT INTO pay.driver (company_id, name, truck_number) VALUES ($1, 'Sam', '101') RETURNING id", [c.id]);
    const w = (await one<{ w: string }>(client, "SELECT pay.open_week('2026-11-15') AS w")).w;
    await client.query("UPDATE pay.line SET paid_amount = 2500, status = 'paid', paid_date = '2026-11-20' WHERE week_id = $1", [w]);
    const payer = await one<{ id: string }>(client,
      "INSERT INTO pay.tax_payer (legal_name, address1, city, state, zip, is_default) VALUES ('Al-Taj Express LLC', '1 Main', 'Dearborn', 'MI', '48126', true) RETURNING id");
    const k = await one<{ id: string }>(client,
      "INSERT INTO pay.contractor (legal_name, tax_classification, address1, city, state, zip) VALUES ('Sam Driver', 'individual', '2 Elm', 'Detroit', 'MI', '48201') RETURNING id");
    await client.query("INSERT INTO pay.contractor_driver (driver_id, contractor_id) VALUES ($1, $2)", [d.id, k.id]);
    return { co, c, d, w, payer, k };
  }

  it("seeds the 2026 threshold as data and keeps TINs encrypted and masked", async () => {
    await inRollbackTx(async (client) => {
      const { k } = await taxSetup(client);
      const rule = await one<{ threshold: string }>(client, "SELECT threshold FROM pay.tax_rule WHERE tax_year = 2026");
      expect(rule.threshold).toBe("2000.00");

      expect(await errorCodeOf(client, "SELECT pay.set_tin('contractor', $1, '12-345', 'SSN')", [k.id])).toBe("22023");
      expect((await one<{ l: string }>(client, "SELECT pay.set_tin('contractor', $1, '123-45-6789', 'SSN') AS l", [k.id])).l).toBe("6789");
      expect(await errorCodeOf(client, "SELECT * FROM pay.tax_secret")).toBe("42501");
      expect(await errorCodeOf(client, "UPDATE pay.contractor SET tin_last4 = '0000' WHERE id = $1", [k.id])).toBe("42501");
      expect(await errorCodeOf(client, "SELECT pay.reveal_tin('contractor', $1, '')", [k.id])).toBe("22023");
      expect((await one<{ t: string }>(client, "SELECT pay.reveal_tin('contractor', $1, 'accountant review') AS t", [k.id])).t).toBe("123456789");
      await client.query("RESET ROLE");
      const raw = await one<{ enc: Buffer }>(client, "SELECT enc FROM pay.tax_secret WHERE owner_id = $1", [k.id]);
      expect(raw.enc.toString("latin1")).not.toContain("123456789");
      const ev = await one<{ n: string }>(client, "SELECT count(*) n FROM app.domain_event WHERE event_type = 'PayrollTaxTinRevealed' AND stream_id = $1", [k.id]);
      expect(Number(ev.n)).toBe(1);
    });
  });

  it("counts reportable payments by the rules and walks a 1099 to finalized and filed", async () => {
    await inRollbackTx(async (client) => {
      const { co, k, payer, c } = await taxSetup(client);
      await client.query("INSERT INTO pay.tax_adjustment (contractor_id, company_id, tax_year, adj_date, amount, kind, method, reason) VALUES ($1, $2, 2026, '2026-12-01', 300, 'other_payment', 'card', 'paid by card')", [k.id, c.id]);
      const pm = (await client.query("SELECT source, amount, reportable FROM pay.tax_payments(2026) ORDER BY source DESC")).rows;
      expect(pm).toEqual([{ source: "line", amount: "2500.00", reportable: true }, { source: "adjustment", amount: "300.00", reportable: false }]);

      const fid = (await one<{ f: string }>(client, "SELECT pay.tax_prepare(2026, $1) AS f", [k.id])).f;
      const f = await one<{ box1: string; calc: { reportable_total: number; threshold: number } }>(client, "SELECT box1, calc FROM pay.tax_form WHERE id = $1", [fid]);
      expect(f.box1).toBe("2500.00");
      expect(Number(f.calc.threshold)).toBe(2000);

      await client.query("SELECT pay.tax_set_status($1, 'reviewed')", [fid]);
      const blocked = await errorCodeOf(client, "SELECT pay.tax_set_status($1, 'finalized')", [fid]);
      expect(blocked).toBe("22023"); // no TINs, no W-9

      await client.query("SELECT pay.set_tin('contractor', $1, '123456789', 'SSN')", [k.id]);
      await client.query("SELECT pay.set_tin('payer', $1, '987654321')", [payer.id]);
      await client.query("UPDATE pay.contractor SET w9_status = 'received', w9_received_on = '2026-01-05' WHERE id = $1", [k.id]);
      await client.query("SELECT pay.tax_set_status($1, 'draft')", [fid]);
      await client.query("SELECT pay.tax_prepare(2026, $1)", [k.id]); // refresh snapshots after the fixes
      await client.query("SELECT pay.tax_set_status($1, 'reviewed')", [fid]);
      await client.query("SELECT pay.tax_set_status($1, 'finalized')", [fid]);

      expect(await errorCodeOf(client, "UPDATE pay.tax_form SET box1 = 1 WHERE id = $1", [fid])).toBe("42501"); // no client writes
      await client.query("RESET ROLE");
      expect(await errorCodeOf(client, "UPDATE pay.tax_form SET box1 = 1 WHERE id = $1", [fid])).toBe("23001"); // frozen even for the owner role
      await co.asOwner();
      expect(await errorCodeOf(client, "SELECT pay.tax_record_filing($1, 'accepted', 'IRIS', '', '2027-01-20')", [fid])).toBe("22023");
      await client.query("SELECT pay.tax_record_filing($1, 'accepted', 'IRIS', 'Receipt 1099-ABC', '2027-01-20')", [fid]);
      const done = await one<{ status: string; filing_status: string }>(client, "SELECT status, filing_status FROM pay.tax_form WHERE id = $1", [fid]);
      expect(done).toEqual({ status: "finalized", filing_status: "accepted" });

      // A new preparation after finalizing is a corrected form that points at the original.
      const corr = (await one<{ f: string }>(client, "SELECT pay.tax_prepare(2026, $1) AS f", [k.id])).f;
      expect((await one<{ c: string }>(client, "SELECT corrected_of c FROM pay.tax_form WHERE id = $1", [corr])).c).toBe(fid);
    });
  });

  it("is closed to people without the tax permission", async () => {
    await inRollbackTx(async (client) => {
      const { co } = await taxSetup(client);
      const acct = await co.member("accountant");
      await acct.asMe();
      expect((await client.query("SELECT * FROM pay.contractor")).rowCount).toBe(0);
      expect(await errorCodeOf(client, "SELECT * FROM pay.tax_payments(2026)")).toBe("42501");
    });
  });
});
