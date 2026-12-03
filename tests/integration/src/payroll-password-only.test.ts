/** ADR 0019: a password-only (aal1) session reaches schema `pay` and nothing else. */
import type pg from "pg";
import { describe, expect, it } from "vitest";
import { actAs, inRollbackTx } from "./db.js";
import { createUser } from "./fixtures.js";

async function setup(client: pg.Client) {
  const owner = await createUser(client, `o-${crypto.randomUUID()}@co.test`);
  const t = (await client.query("SELECT app.bootstrap_tenant('Co', $1, false) AS t", [owner.userId])).rows[0].t as string;
  const as = async (aal: string, headers: object | null) => {
    await actAs(client, { sub: owner.userId, tenant_id: t, aal, role: "authenticated", iat: Math.floor(Date.now() / 1000) - 5 } as never);
    await client.query("SELECT set_config('request.headers', $1, true)", [headers ? JSON.stringify(headers) : ""]);
  };
  const tenant = async () => (await client.query("SELECT app.current_tenant_id() AS t")).rows[0].t as string | null;
  return { t, owner, as, tenant };
}

describe("payments without the authenticator", () => {
  it("accepts aal1 only for requests that target schema pay alone", async () => {
    await inRollbackTx(async (client) => {
      const co = await setup(client);
      const cases: [string, object | null, boolean][] = [
        ["aal2", null, true],
        ["aal2", { "accept-profile": "fleet" }, true],
        ["aal1", { "accept-profile": "pay" }, true],
        ["aal1", { "content-profile": "pay" }, true],
        ["aal1", { "accept-profile": "pay", "content-profile": "pay" }, true],
        ["aal1", null, false],
        ["aal1", {}, false],
        ["aal1", { "accept-profile": "fleet" }, false],
        ["aal1", { "content-profile": "api" }, false],
        ["aal1", { "accept-profile": "pay", "content-profile": "fleet" }, false],
        ["aal1", { "accept-profile": "app" }, false],
        ["", { "accept-profile": "pay" }, false],
      ];
      for (const [aal, h, ok] of cases) {
        await co.as(aal, h);
        expect([aal, h, await co.tenant()]).toEqual([aal, h, ok ? co.t : null]);
      }
    });
  });

  it("gives aal1 payments data and context, but the expenses api sees no company", async () => {
    await inRollbackTx(async (client) => {
      const co = await setup(client);
      await co.as("aal1", { "content-profile": "pay" });
      const ctx = (await client.query("SELECT pay.my_context() AS c")).rows[0].c;
      expect(ctx.tenant.id).toBe(co.t);
      expect(ctx.permissions).toContain("payroll.read");
      expect(ctx).not.toHaveProperty("branches");
      await client.query("SELECT count(*) FROM pay.fleet_driver");
      await co.as("aal1", { "content-profile": "api" });
      expect((await client.query("SELECT api.my_context() -> 'tenant' AS t")).rows[0].t).toBeNull();
      expect((await client.query("SELECT count(*)::int n FROM app.vendor")).rows[0].n).toBe(0);
    });
  });

  it("still honours revocation for aal1", async () => {
    await inRollbackTx(async (client) => {
      const co = await setup(client);
      await client.query("RESET ROLE");
      await client.query("SELECT app.revoke_access($1)", [co.owner.userId]);
      await co.as("aal1", { "accept-profile": "pay" });
      expect(await co.tenant()).toBeNull();
    });
  });
});
