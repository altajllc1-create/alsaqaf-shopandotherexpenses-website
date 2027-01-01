/** Inactive trucks: frees the driver, refuses assignment, and only people who manage the fleet can change it. */
import { describe, expect, it } from "vitest";
import { actAs, errorCodeOf, inRollbackTx } from "./db.js";
import { createUser } from "./fixtures.js";

describe("inactive trucks", () => {
  it("frees the driver, blocks assignment, comes back clean, and is read-only for an auditor", async () => {
    await inRollbackTx(async (client) => {
      const owner = await createUser(client, "owner-truck-active@co.test");
      const t = (await client.query("SELECT app.bootstrap_tenant('Co', $1, false) AS t", [owner.userId])).rows[0].t;
      const auditor = await createUser(client, "auditor-truck-active@co.test");
      await client.query("RESET ROLE");
      await client.query("INSERT INTO app.membership (tenant_id, user_id, status, created_by) VALUES ($1, $2, 'active', $2)", [t, auditor.userId]);
      await client.query("INSERT INTO app.user_role (tenant_id, user_id, role_id, created_by) SELECT $1, $2, id, $2 FROM app.role WHERE key = 'auditor' AND tenant_id IS NULL", [t, auditor.userId]);
      const as = (sub: string) => actAs(client, { sub, tenant_id: t, aal: "aal2", role: "authenticated" });

      await as(owner.userId);
      const truck = (await client.query("INSERT INTO fleet.truck (unit_number) VALUES ('T1') RETURNING id")).rows[0].id;
      const driver = (await client.query("INSERT INTO fleet.driver (name, truck_id) VALUES ('D', $1) RETURNING id", [truck])).rows[0].id;
      await client.query("UPDATE fleet.truck SET active = false, inactive_reason = 'Sold' WHERE id = $1", [truck]);
      expect((await client.query("SELECT truck_id FROM fleet.driver WHERE id = $1", [driver])).rows[0].truck_id).toBeNull();
      expect((await client.query("SELECT active, inactive_reason FROM fleet.truck_list WHERE id = $1", [truck])).rows[0]).toEqual({ active: false, inactive_reason: "Sold" });
      expect((await client.query("SELECT fleet.dashboard() r")).rows[0].r.available_trucks).toBe(0);
      await client.query("SAVEPOINT s");
      await expect(client.query("UPDATE fleet.driver SET truck_id = $1 WHERE id = $2", [truck, driver])).rejects.toThrow(/inactive/);
      await client.query("ROLLBACK TO s");

      await client.query("UPDATE fleet.truck SET active = true WHERE id = $1", [truck]);
      expect((await client.query("SELECT inactive_reason, inactive_since FROM fleet.truck WHERE id = $1", [truck])).rows[0]).toEqual({ inactive_reason: null, inactive_since: null });

      await as(auditor.userId);
      expect((await client.query("UPDATE fleet.truck SET active = false WHERE id = $1", [truck])).rowCount).toBe(0);
      expect(await errorCodeOf(client, `SELECT fleet.assign_truck('${truck}', '${driver}')`)).toBe("42501");
    });
  });
});
