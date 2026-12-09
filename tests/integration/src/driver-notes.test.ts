/**
 * Driver notes (fleet.driver_note): author stamping, permissions, tenancy, cascade on driver delete.
 */
import type pg from "pg";
import { describe, expect, it } from "vitest";
import { actAs, errorCodeOf, inRollbackTx } from "./db.js";
import { createUser } from "./fixtures.js";

type Client = pg.Client;

async function company(client: Client, email: string) {
  await client.query("RESET ROLE");
  const owner = await createUser(client, email);
  const { rows } = await client.query<{ t: string }>("SELECT app.bootstrap_tenant('Co', $1, false) AS t", [owner.userId]);
  const tenantId = rows[0]!.t;
  const as = (userId: string) => actAs(client, { sub: userId, tenant_id: tenantId, aal: "aal2", role: "authenticated" });
  async function member(roleKey: string) {
    await client.query("RESET ROLE");
    const u = await createUser(client, `${roleKey}-${Math.random().toString(36).slice(2)}@co.test`);
    await client.query("RESET ROLE");
    await client.query(`INSERT INTO app.membership (tenant_id, user_id, status, created_by) VALUES ($1, $2, 'active', $2)`, [tenantId, u.userId]);
    await client.query(
      `INSERT INTO app.user_role (tenant_id, user_id, role_id, created_by)
       SELECT $1, $2, id, $2 FROM app.role WHERE key = $3 AND tenant_id IS NULL`, [tenantId, u.userId, roleKey]);
    return { userId: u.userId, asMe: () => as(u.userId) };
  }
  return { tenantId, ownerId: owner.userId, asOwner: () => as(owner.userId), member };
}

const rnd = () => Math.random().toString(36).slice(2);

describe("fleet: driver notes", () => {
  it("adds, edits and deletes notes; stamps author and time; cascades with the driver", async () => {
    await inRollbackTx(async (client) => {
      const email = `owner-${rnd()}@co.test`;
      const co = await company(client, email);
      await co.asOwner();
      const { rows: [d] } = await client.query("INSERT INTO fleet.driver (name) VALUES ('Sam') RETURNING id");
      const fake = "11111111-1111-1111-1111-111111111111";
      const { rows: [n] } = await client.query(
        "INSERT INTO fleet.driver_note (driver_id, body, created_by, author_name) VALUES ($1, 'Late on Monday', $2, 'Someone else') RETURNING *",
        [d.id, fake]);
      expect(n.created_by).toBe(co.ownerId);
      expect(n.author_name).toBe(email);
      expect(n.updated_at).toBeNull();

      const { rows: [u] } = await client.query("UPDATE fleet.driver_note SET body = 'Late Monday, called ahead', author_name = 'x' WHERE id = $1 RETURNING *", [n.id]);
      expect(u.body).toBe("Late Monday, called ahead");
      expect(u.author_name).toBe(email);
      expect(u.updated_at).not.toBeNull();

      expect(await errorCodeOf(client, "INSERT INTO fleet.driver_note (driver_id, body) VALUES ($1, '   ')", [d.id])).toBe("23514");

      await client.query("INSERT INTO fleet.driver_note (driver_id, body) VALUES ($1, 'second')", [d.id]);
      await client.query("DELETE FROM fleet.driver WHERE id = $1", [d.id]);
      const { rows: left } = await client.query("SELECT 1 FROM fleet.driver_note WHERE driver_id = $1", [d.id]);
      expect(left).toHaveLength(0);
    });
  });

  it("read-only roles can read but not write; other companies can't see notes", async () => {
    await inRollbackTx(async (client) => {
      const co = await company(client, `owner-${rnd()}@co.test`);
      await co.asOwner();
      const { rows: [d] } = await client.query("INSERT INTO fleet.driver (name) VALUES ('Sam') RETURNING id");
      const { rows: [n] } = await client.query("INSERT INTO fleet.driver_note (driver_id, body) VALUES ($1, 'hello') RETURNING id", [d.id]);

      const clerk = await co.member("shop_clerk");
      await clerk.asMe();
      const { rows: seen } = await client.query("SELECT body FROM fleet.driver_note WHERE driver_id = $1", [d.id]);
      expect(seen.map(r => r.body)).toEqual(["hello"]);
      expect(await errorCodeOf(client, "INSERT INTO fleet.driver_note (driver_id, body) VALUES ($1, 'nope')", [d.id])).toBe("42501");
      const { rowCount: upd } = await client.query("UPDATE fleet.driver_note SET body = 'x' WHERE id = $1", [n.id]);
      expect(upd).toBe(0);
      const { rowCount: del } = await client.query("DELETE FROM fleet.driver_note WHERE id = $1", [n.id]);
      expect(del).toBe(0);

      const manager = await co.member("manager");
      await manager.asMe();
      const { rows: [m] } = await client.query("INSERT INTO fleet.driver_note (driver_id, body) VALUES ($1, 'from manager') RETURNING created_by", [d.id]);
      expect(m.created_by).toBe(manager.userId);

      await client.query("RESET ROLE");
      const other = await company(client, `other-${rnd()}@co.test`);
      await other.asOwner();
      const { rows: none } = await client.query("SELECT 1 FROM fleet.driver_note");
      expect(none).toHaveLength(0);
      expect(await errorCodeOf(client, "INSERT INTO fleet.driver_note (driver_id, body) VALUES ($1, 'cross')", [d.id])).toBe("42501");
    });
  });
});
