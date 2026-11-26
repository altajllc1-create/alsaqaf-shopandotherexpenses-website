import { randomUUID } from "node:crypto";
import type pg from "pg";

export interface TenantFixture {
  tenantId: string;
  branchId: string;
  branchName: string;
}

export interface UserFixture {
  userId: string;
  email: string;
}

/** Create a tenant with one branch, as the migration owner. */
export async function createTenant(client: pg.Client, name: string, branchName: string): Promise<TenantFixture> {
  const tenantId = randomUUID();
  const branchId = randomUUID();
  await client.query(
    `INSERT INTO app.tenant (id, name, legal_name, base_currency, default_locale, time_zone, fiscal_year_start_month)
     VALUES ($1, $2, $2, 'USD', 'en', 'America/Chicago', 1)`,
    [tenantId, name],
  );
  await client.query(
    `INSERT INTO app.branch (id, tenant_id, code, name_en, name_ar, created_by)
     VALUES ($1, $2, $3, $4, $4, $5)`,
    [branchId, tenantId, branchName.toUpperCase().replace(/\W/g, ""), branchName, SYSTEM_USER],
  );
  return { tenantId, branchId, branchName };
}

/** A fixed id used as `created_by` for rows written by fixtures. */
export const SYSTEM_USER = "00000000-0000-0000-0000-000000000000";

/** Create an auth user (minimal columns) as the migration owner. */
export async function createUser(client: pg.Client, email: string): Promise<UserFixture> {
  const userId = randomUUID();
  await client.query(
    `INSERT INTO auth.users (id, instance_id, aud, role, email, created_at, updated_at)
     VALUES ($1, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', $2, now(), now())`,
    [userId, email],
  );
  return { userId, email };
}

/** Make `user` an active member of `tenant`, working at its branch (ADR 0006: branch visibility). */
export async function addMembership(client: pg.Client, user: UserFixture, tenant: TenantFixture): Promise<void> {
  await client.query(
    `INSERT INTO app.membership (tenant_id, user_id, status, created_by) VALUES ($1, $2, 'active', $3)`,
    [tenant.tenantId, user.userId, SYSTEM_USER],
  );
  await client.query(
    `INSERT INTO app.user_branch (tenant_id, user_id, branch_id, created_by) VALUES ($1, $2, $3, $4)`,
    [tenant.tenantId, user.userId, tenant.branchId, SYSTEM_USER],
  );
}
