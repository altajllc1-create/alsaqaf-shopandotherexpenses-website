/** ADR 0020: a password-only (aal1) session works on every website; membership and revocation still apply. */
import type pg from "pg";
import { describe, expect, it } from "vitest";
import { actAs, inRollbackTx } from "./db.js";
import { createUser } from "./fixtures.js";

async function setup(client: pg.Client) {
  const owner = await createUser(client, `o-${crypto.randomUUID()}@co.test`);
  const t = (await client.query("SELECT app.bootstrap_tenant('Co', $1, false) AS t", [owner.userId])).rows[0].t as string;
  const as = (aal: string | undefined) =>
    actAs(client, { sub: owner.userId, tenant_id: t, aal, role: "authenticated", iat: Math.floor(Date.now() / 1000) - 5 } as never);
  const tenant = async () => (await client.query("SELECT app.current_tenant_id() AS t")).rows[0].t as string | null;
  return { t, owner, as, tenant };
}

describe("password only on every website", () => {
  it("accepts aal1 and aal2, and nothing else", async () => {
    await inRollbackTx(async (client) => {
      const co = await setup(client);
      for (const [aal, ok] of [["aal1", true], ["aal2", true], ["", false], [undefined, false], ["aal3", false]] as const) {
        await co.as(aal);
        expect([aal, await co.tenant()]).toEqual([aal, ok ? co.t : null]);
      }
    });
  });

  it("gives aal1 the expenses api and payments context", async () => {
    await inRollbackTx(async (client) => {
      const co = await setup(client);
      await co.as("aal1");
      expect((await client.query("SELECT api.my_context() -> 'tenant' ->> 'id' AS t")).rows[0].t).toBe(co.t);
      const ctx = (await client.query("SELECT pay.my_context() AS c")).rows[0].c;
      expect(ctx.permissions).toContain("payroll.read");
      await client.query("SELECT count(*) FROM pay.fleet_driver");
    });
  });

  it("still honours revocation and membership for aal1", async () => {
    await inRollbackTx(async (client) => {
      const co = await setup(client);
      await client.query("RESET ROLE");
      await client.query("SELECT app.revoke_access($1)", [co.owner.userId]);
      await co.as("aal1");
      expect(await co.tenant()).toBeNull();
      await client.query("RESET ROLE");
      await client.query("DELETE FROM app.access_cutoff WHERE user_id = $1", [co.owner.userId]);
      await client.query("UPDATE app.membership SET status = 'disabled' WHERE user_id = $1", [co.owner.userId]);
      await co.as("aal1");
      expect(await co.tenant()).toBeNull();
    });
  });
});
