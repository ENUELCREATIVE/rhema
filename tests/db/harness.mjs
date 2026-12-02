// Local database test bed: a real Postgres (PGlite, in-process, no Docker)
// with a minimal stand-in for the parts of Supabase our migrations rely on:
// the anon / authenticated / service_role roles, the auth.users table, and
// auth.uid() / auth.jwt() reading the request's JWT claims the way Supabase does.
// Then every file in supabase/migrations/ is applied in order.
import { PGlite } from '@electric-sql/pglite';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const root = path.resolve(import.meta.dirname, '..', '..');
const migrationsDir = path.join(root, 'supabase', 'migrations');

const SUPABASE_STUB = `
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;

create schema auth;
create table auth.users (
  id uuid primary key default gen_random_uuid(),
  email varchar(255),
  is_anonymous boolean not null default false,
  encrypted_password varchar(255),
  email_confirmed_at timestamptz,
  raw_user_meta_data jsonb default '{}'::jsonb,
  created_at timestamptz default now()
);
create table auth.sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  user_agent text,
  aal text,
  created_at timestamptz default now(),
  updated_at timestamptz default now(),
  refreshed_at timestamp
);
-- Same definitions as Supabase: read the request's JWT claims.
create function auth.jwt() returns jsonb language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb
$$;
create function auth.uid() returns uuid language sql stable as $$
  select nullif(auth.jwt() ->> 'sub', '')::uuid
$$;
grant usage on schema auth to anon, authenticated, service_role;
grant execute on all functions in schema auth to anon, authenticated, service_role;
`;

// `beforeMigrations` lets a test add data that existed before RHEMA's
// migrations (an existing project's users).
export async function createDb({ beforeMigrations } = {}) {
  const db = new PGlite();
  await db.exec(SUPABASE_STUB);
  if (beforeMigrations) await beforeMigrations(db);
  const files = fs.readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort();
  for (const f of files) {
    const sql = fs.readFileSync(path.join(migrationsDir, f), 'utf8')
      // PostgREST isn't present locally; its reload notification is harmless to skip.
      .replace(/notify\s+pgrst\s*,\s*'reload schema'\s*;/gi, '');
    try {
      await db.exec(sql);
    } catch (e) {
      throw new Error(`Migration ${f} failed: ${e.message}`);
    }
  }
  return { db, migrations: files };
}

// Create an auth user the way Supabase Auth would (as the system).
export async function createUser(db, { email = null, anonymous = !email, name = null } = {}) {
  const id = randomUUID();
  await db.query(
    'insert into auth.users (id, email, is_anonymous, raw_user_meta_data) values ($1, $2, $3, $4)',
    [id, email, anonymous, JSON.stringify(name ? { display_name: name } : {})],
  );
  return id;
}

// Run `fn` as one API request from a user: role authenticated (or anon) with
// that user's JWT claims, in its own transaction (commits on success, rolls
// back on error), like a request through Supabase's Data API.
export async function as(db, who, fn) {
  const role = who === 'anon' ? 'anon' : 'authenticated';
  const claims = who === 'anon'
    ? { role: 'anon' }
    : { sub: who.id, role: 'authenticated', aal: who.aal || 'aal1', is_anonymous: !!who.anonymous };
  return db.transaction(async (tx) => {
    await tx.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify(claims)]);
    await tx.exec(`set local role ${role}`);
    return fn(tx);
  });
}

// Expect a statement to be refused (permission / RLS / custom errors).
export async function refused(promise) {
  try {
    await promise;
    return false;
  } catch {
    return true;
  }
}
