/**
 * Driver hiring & truck information (schema fleet): assignments, SSN restriction, tenancy.
 */
import type pg from "pg";
import { describe, expect, it } from "vitest";
import { actAs, errorCodeOf, inRollbackTx } from "./db.js";
import { createUser } from "./fixtures.js";

type Client = pg.Client;

async function company(client: Client) {
  const owner = await createUser(client, `owner-${Math.random().toString(36).slice(2)}@co.test`);
  const { rows } = await client.query<{ t: string }>("SELECT app.bootstrap_tenant('Co', $1, false) AS t", [owner.userId]);
  const tenantId = rows[0]!.t;
  const as = (userId: string) => actAs(client, { sub: userId, tenant_id: tenantId, aal: "aal2", role: "authenticated" });
  async function member(roleKey: string) {
    const u = await createUser(client, `${roleKey}-${Math.random().toString(36).slice(2)}@co.test`);
    await client.query("RESET ROLE");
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

async function truck(client: Client, unit: string, vin = `VIN${unit}`) {
  return one<{ id: string }>(client,
    "INSERT INTO fleet.truck (unit_number, vin, year, make, model) VALUES ($1, $2, 2022, 'Freightliner', 'Cascadia') RETURNING id",
    [unit, vin]);
}
async function driver(client: Client, name: string, truckId: string | null = null, shared = false) {
  return one<{ id: string }>(client,
    "INSERT INTO fleet.driver (name, truck_id, truck_shared) VALUES ($1, $2, $3) RETURNING id", [name, truckId, shared]);
}

describe("fleet: trucks, drivers and assignments", () => {
  it("assigns a truck, shows its details on the driver and the driver on the truck, and follows truck edits", async () => {
    await inRollbackTx(async (client) => {
      const co = await company(client);
      await co.asOwner();
      const t = await truck(client, "101");
      const d = await driver(client, "Sam Driver", t.id);

      const dl = await one<{ unit_number: string; vin: string; year: number; make: string }>(client,
        "SELECT unit_number, vin, year, make FROM fleet.driver_list WHERE id = $1", [d.id]);
      expect(dl).toMatchObject({ unit_number: "101", vin: "VIN101", year: 2022, make: "Freightliner" });

      const tl = await one<{ driver_names: string; active_drivers: number }>(client,
        "SELECT driver_names, active_drivers FROM fleet.truck_list WHERE id = $1", [t.id]);
      expect(tl.driver_names).toBe("Sam Driver");

      await client.query("UPDATE fleet.truck SET vin = 'NEWVIN', year = 2024 WHERE id = $1", [t.id]);
      const dl2 = await one<{ vin: string; year: number }>(client, "SELECT vin, year FROM fleet.driver_list WHERE id = $1", [d.id]);
      expect(dl2).toEqual({ vin: "NEWVIN", year: 2024 });
    });
  });

  it("blocks assigning a truck to a second active driver unless overridden by an authorised user", async () => {
    await inRollbackTx(async (client) => {
      const co = await company(client);
      await co.asOwner();
      const t = await truck(client, "102");
      await driver(client, "First", t.id);
      expect(await errorCodeOf(client, "INSERT INTO fleet.driver (name, truck_id) VALUES ('Second', $1)", [t.id])).toBe("23505");

      const second = await driver(client, "Second", t.id, true); // owner has fleet.override
      const tl = await one<{ active_drivers: number }>(client, "SELECT active_drivers FROM fleet.truck_list WHERE id = $1", [t.id]);
      expect(Number(tl.active_drivers)).toBe(2);

      // changing the assignment to a free truck clears the shared flag
      const t2 = await truck(client, "103");
      const moved = await one<{ truck_id: string; truck_shared: boolean }>(client,
        "UPDATE fleet.driver SET truck_id = $2 WHERE id = $1 RETURNING truck_id, truck_shared", [second.id, t2.id]);
      expect(moved).toEqual({ truck_id: t2.id, truck_shared: false });
    });
  });

  it("frees the truck when a driver becomes inactive, and allows removing an assignment", async () => {
    await inRollbackTx(async (client) => {
      const co = await company(client);
      await co.asOwner();
      const t = await truck(client, "104");
      const d = await driver(client, "Leaving", t.id);
      let dash = await one<{ r: Record<string, number> }>(client, "SELECT fleet.dashboard() r");
      expect(dash.r.available_trucks).toBe(0);

      const off = await one<{ truck_id: string | null }>(client,
        "UPDATE fleet.driver SET active = false WHERE id = $1 RETURNING truck_id", [d.id]);
      expect(off.truck_id).toBeNull();
      dash = await one(client, "SELECT fleet.dashboard() r");
      expect(dash.r).toMatchObject({ drivers: 1, active_drivers: 0, trucks: 1, available_trucks: 1 });

      const d2 = await driver(client, "Next", t.id); // now free
      const cleared = await one<{ truck_id: string | null }>(client,
        "UPDATE fleet.driver SET truck_id = null WHERE id = $1 RETURNING truck_id", [d2.id]);
      expect(cleared.truck_id).toBeNull();
    });
  });

  it("counts pending hiring requirements for active drivers", async () => {
    await inRollbackTx(async (client) => {
      const co = await company(client);
      await co.asOwner();
      const d = await driver(client, "New hire"); // 5 × pending by default
      await client.query("UPDATE fleet.driver SET application = 'complete', psp = 'not_required', mvr = 'incomplete' WHERE id = $1", [d.id]);
      const dash = await one<{ r: Record<string, number> }>(client, "SELECT fleet.dashboard() r");
      expect(dash.r.pending_requirements).toBe(3); // drug_test, clearinghouse pending + mvr incomplete
      expect(dash.r.drivers_with_pending).toBe(1);
    });
  });
});

describe("fleet: access control", () => {
  it("keeps the full SSN to driver.ssn holders; others see only the last four", async () => {
    await inRollbackTx(async (client) => {
      const co = await company(client);
      const manager = await co.member("manager");
      await co.asOwner();
      const d = await driver(client, "Private Person");
      await client.query("INSERT INTO fleet.driver_ssn (driver_id, ssn) VALUES ($1, '123-45-6789')", [d.id]);
      expect((await one<{ ssn_last4: string }>(client, "SELECT ssn_last4 FROM fleet.driver WHERE id = $1", [d.id])).ssn_last4).toBe("6789");

      await manager.asMe();
      const { rows } = await client.query("SELECT ssn FROM fleet.driver_ssn");
      expect(rows).toHaveLength(0);
      expect((await one<{ ssn_last4: string }>(client, "SELECT ssn_last4 FROM fleet.driver_list WHERE id = $1", [d.id])).ssn_last4).toBe("6789");
      // the masked digits cannot be forged directly
      await client.query("UPDATE fleet.driver SET ssn_last4 = '0000' WHERE id = $1", [d.id]);
      expect((await one<{ ssn_last4: string }>(client, "SELECT ssn_last4 FROM fleet.driver WHERE id = $1", [d.id])).ssn_last4).toBe("6789");
      expect(await errorCodeOf(client, "INSERT INTO fleet.driver_ssn (driver_id, ssn) VALUES ($1, '111-11-1111')", [d.id])).toBe("42501");
    });
  });

  it("lets read-only roles view but not change, and isolates companies", async () => {
    await inRollbackTx(async (client) => {
      const a = await company(client);
      const clerk = await a.member("shop_clerk");
      await a.asOwner();
      await truck(client, "201");
      await clerk.asMe();
      expect((await client.query("SELECT 1 FROM fleet.truck")).rows).toHaveLength(1);
      expect(await errorCodeOf(client, "INSERT INTO fleet.truck (unit_number) VALUES ('202')")).toBe("42501");

      await client.query("RESET ROLE");
      const b = await company(client);
      await b.asOwner();
      expect((await client.query("SELECT 1 FROM fleet.truck")).rows).toHaveLength(0);
      const links = await client.query<{ label: string; url: string | null }>("SELECT label, url FROM fleet.hiring_link ORDER BY section, sort");
      expect(links.rows.map((l) => l.label)).toContain("FMCSA Clearinghouse");
      expect(links.rows.find((l) => l.label === "PSP Report")?.url).toBe("https://www.psp.fmcsa.dot.gov/");
    });
  });
});
