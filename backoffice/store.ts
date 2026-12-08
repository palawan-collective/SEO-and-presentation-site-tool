import { Pool, PoolClient } from 'pg';
import { randomUUID } from 'node:crypto';
import type { Actor } from './model.ts';

export class WorkstationStore {
  pool: Pool;
  constructor(connectionString: string) { this.pool = new Pool({ connectionString, max: 5, connectionTimeoutMillis: 5000, idleTimeoutMillis: 10000 }); }
  async initialize() {
    await this.transaction(async client=>{
      await client.query("SELECT pg_advisory_xact_lock(hashtext('tourforge-backoffice-migrations'))");
      await client.query('CREATE TABLE IF NOT EXISTS bo_schema_versions(version integer PRIMARY KEY,applied_at timestamptz DEFAULT now())');
      const current=(await client.query('SELECT coalesce(max(version),0)::integer AS version FROM bo_schema_versions')).rows[0].version;
      if(current>1)throw new Error('This source version is older than the backoffice data schema. Restore compatible code; data was not changed.');
      await client.query(`
      CREATE TABLE IF NOT EXISTS bo_users(id uuid PRIMARY KEY,email text UNIQUE NOT NULL,password_hash text NOT NULL,role text NOT NULL CHECK(role IN ('human','agent','viewer')),disabled boolean NOT NULL DEFAULT false,created_at timestamptz DEFAULT now());
      CREATE TABLE IF NOT EXISTS bo_sessions(token_hash text PRIMARY KEY,user_id uuid REFERENCES bo_users(id),expires_at timestamptz NOT NULL);
      CREATE TABLE IF NOT EXISTS bo_keys(id uuid PRIMARY KEY,token_hash text UNIQUE NOT NULL,user_id uuid REFERENCES bo_users(id),name text NOT NULL,expires_at timestamptz NOT NULL,revoked boolean DEFAULT false);
      CREATE TABLE IF NOT EXISTS bo_projects(id uuid PRIMARY KEY,config jsonb NOT NULL,revision integer NOT NULL DEFAULT 1,updated_at timestamptz DEFAULT now());
      CREATE TABLE IF NOT EXISTS bo_snapshots(id uuid PRIMARY KEY,project_id uuid REFERENCES bo_projects(id),revision integer NOT NULL,bundle jsonb NOT NULL,author_id uuid REFERENCES bo_users(id),created_at timestamptz DEFAULT now(),UNIQUE(project_id,revision));
      CREATE TABLE IF NOT EXISTS bo_tasks(id uuid PRIMARY KEY,project_id uuid REFERENCES bo_projects(id),owner_id uuid REFERENCES bo_users(id),title text NOT NULL,paths jsonb NOT NULL,status text NOT NULL DEFAULT 'working',created_at timestamptz DEFAULT now(),updated_at timestamptz DEFAULT now());
      CREATE TABLE IF NOT EXISTS bo_releases(id uuid PRIMARY KEY,project_id uuid REFERENCES bo_projects(id),task_id uuid REFERENCES bo_tasks(id),pr integer NOT NULL,status text NOT NULL DEFAULT 'draft',preview_url text NOT NULL,evidence jsonb,review jsonb,approved_by uuid REFERENCES bo_users(id),merge_sha text,created_by uuid REFERENCES bo_users(id),created_at timestamptz DEFAULT now(),updated_at timestamptz DEFAULT now());
      CREATE TABLE IF NOT EXISTS bo_jobs(id uuid PRIMARY KEY,release_id uuid REFERENCES bo_releases(id),kind text NOT NULL,state text NOT NULL DEFAULT 'queued',attempts integer NOT NULL DEFAULT 0,available_at timestamptz DEFAULT now(),created_at timestamptz DEFAULT now());
      CREATE UNIQUE INDEX IF NOT EXISTS bo_jobs_unique_pending ON bo_jobs(release_id,kind) WHERE state IN ('queued','running');
      CREATE TABLE IF NOT EXISTS bo_secrets(provider text PRIMARY KEY,ciphertext text NOT NULL,updated_at timestamptz DEFAULT now());
      CREATE TABLE IF NOT EXISTS bo_events(id bigserial PRIMARY KEY,actor_id uuid,event text NOT NULL,subject text NOT NULL,details jsonb NOT NULL DEFAULT '{}',created_at timestamptz DEFAULT now());
      CREATE INDEX IF NOT EXISTS bo_events_recent ON bo_events(created_at DESC);
      CREATE INDEX IF NOT EXISTS bo_snapshots_project ON bo_snapshots(project_id,revision DESC);
      CREATE INDEX IF NOT EXISTS bo_tasks_active ON bo_tasks(project_id) WHERE status='working';
    `);
      await client.query('INSERT INTO bo_schema_versions(version) VALUES(1) ON CONFLICT DO NOTHING');
    });
    await this.pool.query('DELETE FROM bo_sessions WHERE expires_at < now()');
  }
  async transaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try { await client.query('BEGIN'); const result = await fn(client); await client.query('COMMIT'); return result; }
    catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
  }
  async event(actor: Actor | null, event: string, subject: string, details: unknown = {}, client?: PoolClient) {
    await (client || this.pool).query('INSERT INTO bo_events(actor_id,event,subject,details) VALUES($1,$2,$3,$4)', [actor?.id || null,event,subject,JSON.stringify(details)]);
  }
  async seedHuman(email: string, passwordHash: string) {
    await this.pool.query('INSERT INTO bo_users(id,email,password_hash,role) VALUES($1,$2,$3,$4) ON CONFLICT(email) DO NOTHING',[randomUUID(),email.toLowerCase(),passwordHash,'human']);
  }
}
