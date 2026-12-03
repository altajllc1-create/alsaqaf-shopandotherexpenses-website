/**
 * Task 1.1 — Tenant isolation is enforced by the database.
 * Acceptance criteria: docs/tasks/slice-1-skeleton.md (AC-1.1.a … AC-1.1.e). ADR 0006.
 */
import { describe, expect, it } from "vitest";
import { actAs, actAsOwner, errorCodeOf, inRollbackTx } from "./db.js";
import { addMembership, createTenant, createUser } from "./fixtures.js";

const PERMISSION_DENIED = "42501";

async function twoTenantsWithAlice(client: Parameters<Parameters<typeof inRollbackTx>[0]>[0]) {
  const a = await createTenant(client, "Tenant A", "A-Yard");
  const b = await createTenant(client, "Tenant B", "B-Yard");
  const alice = await createUser(client, "alice@a.test");
  await addMembership(client, alice, a);
  return { a, b, alice };
}

describe("tenant isolation (RLS)", () => {
  it("AC-1.1.a: a member of tenant A sees only tenant A's branches", async () => {
    await inRollbackTx(async (client) => {
      const { a, alice } = await twoTenantsWithAlice(client);

      await actAs(client, { sub: alice.userId, tenant_id: a.tenantId, aal: "aal2", role: "authenticated" });
      const { rows } = await client.query<{ name_en: string }>("SELECT name_en FROM app.branch ORDER BY name_en");

      expect(rows.map((r) => r.name_en)).toEqual(["A-Yard"]);
    });
  });

  it("AC-1.1.b: direct INSERT/UPDATE/DELETE on app.branch is denied, even for her own tenant", async () => {
    await inRollbackTx(async (client) => {
      const { a, b, alice } = await twoTenantsWithAlice(client);
      await actAs(client, { sub: alice.userId, tenant_id: a.tenantId, aal: "aal2", role: "authenticated" });

      for (const target of [a, b]) {
        expect(
          await errorCodeOf(
            client,
            `INSERT INTO app.branch (tenant_id, code, name_en, name_ar, created_by) VALUES ($1, 'X', 'X', 'X', $2)`,
            [target.tenantId, alice.userId],
          ),
        ).toBe(PERMISSION_DENIED);
        expect(
          await errorCodeOf(client, `UPDATE app.branch SET name_en = 'hacked' WHERE id = $1`, [target.branchId]),
        ).toBe(PERMISSION_DENIED);
        expect(await errorCodeOf(client, `DELETE FROM app.branch WHERE id = $1`, [target.branchId])).toBe(
          PERMISSION_DENIED,
        );
      }

      await actAsOwner(client);
      const { rows } = await client.query<{ n: string }>(
        "SELECT count(*)::text AS n FROM app.branch WHERE name_en IN ('A-Yard', 'B-Yard')",
      );
      expect(rows[0]?.n).toBe("2");
    });
  });

  it("AC-1.1.c: password only (ADR 0020) sees its own company; a token without an assurance level sees nothing", async () => {
    await inRollbackTx(async (client) => {
      const { a, alice } = await twoTenantsWithAlice(client);

      await actAs(client, { sub: alice.userId, tenant_id: a.tenantId, aal: "aal1", role: "authenticated" });
      const own = await client.query("SELECT tenant_id FROM app.branch");
      expect(own.rows.length).toBeGreaterThan(0);
      expect(new Set(own.rows.map(r => r.tenant_id))).toEqual(new Set([a.tenantId]));

      await actAs(client, { sub: alice.userId, tenant_id: a.tenantId, role: "authenticated" } as never);
      expect((await client.query("SELECT 1 FROM app.branch")).rows).toHaveLength(0);
    });
  });

  it("AC-1.1.d: a forged tenant_id claim without membership sees nothing", async () => {
    await inRollbackTx(async (client) => {
      const { b, alice } = await twoTenantsWithAlice(client);

      await actAs(client, { sub: alice.userId, tenant_id: b.tenantId, aal: "aal2", role: "authenticated" });
      const { rows } = await client.query("SELECT 1 FROM app.branch");

      expect(rows).toHaveLength(0);
    });
  });

  it("AC-1.1.e: every table in schema app has RLS enabled and forced", async () => {
    await inRollbackTx(async (client) => {
      const { rows } = await client.query<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>(
        `SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity
           FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'app' AND c.relkind IN ('r', 'p')
          ORDER BY c.relname`,
      );

      expect(rows.length).toBeGreaterThan(0);
      const unprotected = rows.filter((r) => !r.relrowsecurity || !r.relforcerowsecurity).map((r) => r.relname);
      expect(unprotected).toEqual([]);
    });
  });
});
