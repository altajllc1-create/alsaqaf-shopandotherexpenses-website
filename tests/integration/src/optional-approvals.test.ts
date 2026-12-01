/** Optional approvals (ADR 0017): off by default and unchanged; when on, saving needs the right to approve. */
import type pg from "pg";
import { describe, expect, it } from "vitest";
import { actAs, errorCodeOf, inRollbackTx } from "./db.js";
import { createUser } from "./fixtures.js";

async function setup(client: pg.Client) {
  const owner = await createUser(client, `o-${crypto.randomUUID()}@co.test`);
  const t = (await client.query("SELECT app.bootstrap_tenant('Co', $1, false) AS t", [owner.userId])).rows[0].t as string;
  const cat = (await client.query("SELECT id FROM app.expense_category WHERE tenant_id = $1 AND key = 'repairs'", [t])).rows[0].id as string;
  const acc = await createUser(client, `a-${crypto.randomUUID()}@co.test`);
  await client.query("INSERT INTO app.membership (tenant_id, user_id, status, created_by) VALUES ($1, $2, 'active', $2)", [t, acc.userId]);
  await client.query("INSERT INTO app.user_role (tenant_id, user_id, role_id, created_by) SELECT $1, $2, id, $2 FROM app.role WHERE key = 'accountant' AND tenant_id IS NULL", [t, acc.userId]);
  const as = (userId: string) => actAs(client, { sub: userId, tenant_id: t, aal: "aal2", role: "authenticated" });
  const body = () => ({ expense_date: "2026-11-20", description: "Brakes", lines: [{ category_id: cat, unit_price_minor: "10000" }], idempotency_key: crypto.randomUUID() });
  return { asOwner: () => as(owner.userId), asAccountant: () => as(acc.userId), body };
}
const SAVE = "SELECT api.save_expense(null, null, $1, true) ->> 'status' AS s";
const SET = "SELECT api.update_tenant_settings($1)";

describe("optional approvals", () => {
  it("is off by default: saving works as before and the event says it was self-approved", async () => {
    await inRollbackTx(async (client) => {
      const co = await setup(client);
      await co.asAccountant();
      expect((await client.query(SAVE, [co.body()])).rows[0].s).toBe("paid");
      await co.asOwner();
      const ev = await client.query("SELECT payload ->> 'self_approved' AS x FROM app.domain_event WHERE event_type = 'ExpenseSaved'");
      expect(ev.rows).toEqual([{ x: "true" }]);
    });
  });

  it("when on, needs expense.approve, honours forbid_self_approval, and only settings.manage can switch it", async () => {
    await inRollbackTx(async (client) => {
      const co = await setup(client);
      await co.asAccountant();
      expect(await errorCodeOf(client, SET, [{ enforce_approvals: true }])).toBe("42501");
      await co.asOwner();
      await client.query(SET, [{ enforce_approvals: true }]);
      const ev = await client.query("SELECT payload -> 'after' ->> 'enforce_approvals' AS x FROM app.domain_event WHERE event_type = 'TenantSettingChanged'");
      expect(ev.rows).toEqual([{ x: "true" }]);
      expect((await client.query(SAVE, [co.body()])).rows[0].s).toBe("paid");
      await co.asAccountant();
      expect(await errorCodeOf(client, SAVE, [co.body()])).toBe("42501");
      await co.asOwner();
      await client.query(SET, [{ forbid_self_approval: true }]);
      expect(await errorCodeOf(client, SAVE, [co.body()])).toBe("42501");
      await client.query(SET, [{ enforce_approvals: false }]);
      expect((await client.query(SAVE, [co.body()])).rows[0].s).toBe("paid");
    });
  });
});
