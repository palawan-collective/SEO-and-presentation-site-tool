import { createHash } from 'node:crypto';
import { z } from 'zod';

export const RoleSchema = z.enum(['human', 'agent', 'viewer']);
export type Actor = { id: string; email: string; role: z.infer<typeof RoleSchema>; viaKey?: boolean };
export const ProviderSchema = z.enum(['github', 'coolify', 'cloudflare', 'vercel', 'supabase', 'neon']);
export type Provider = z.infer<typeof ProviderSchema>;
const identifier = z.string().min(1).max(160).regex(/^[a-zA-Z0-9._-]+$/);
const sha = z.string().regex(/^[a-f0-9]{40}$/);
export const ProjectSchema = z.object({
  name: z.string().min(1).max(120), repo: z.string().regex(/^[\w.-]+\/[\w.-]+$/), defaultBranch: z.string().regex(/^[\w./-]+$/).default('main'),
  approvedCommit: sha.optional(),
  productionUrl: z.string().url().refine(v => new URL(v).protocol === 'https:'),
  profile: z.enum(['business', 'internal-tool', 'api']).default('business'),
  hosting: z.object({ provider: z.enum(['coolify', 'vercel']), projectId: identifier }),
  dns: z.object({ zoneId: identifier, name: z.string().max(253) }).optional(),
  database: z.object({ provider: z.enum(['none', 'supabase', 'neon']), projectId: identifier.optional(), branchId: identifier.optional(), environment: identifier.default('production'), expectedHost: z.string().max(253).optional(), migrationVersion: z.string().max(100).optional() }).default({ provider: 'none', environment: 'production' }),
});
export type ProjectConfig = z.infer<typeof ProjectSchema>;
export const TaskSchema = z.object({ title: z.string().min(3).max(200), paths: z.array(z.string().min(1).max(200).refine(v => !v.includes('..') && !v.startsWith('/') && !v.includes('\\'))).min(1).max(30) });
export const ReleaseSchema = z.object({ pr: z.number().int().positive(), taskId: z.string().uuid(), previewUrl: z.string().url().refine(v => { const u=new URL(v);return u.protocol==='https:'&&!u.username&&!u.password; }) });
export const ReviewSchema = z.object({ visual: z.literal(true), journeys: z.literal(true), dataEnvironment: z.literal(true), note: z.string().min(10).max(2000), evidenceDigest: z.string().regex(/^[a-f0-9]{64}$/) });
export const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export function pathsConflict(a: string[], b: string[]) {
  return a.some(left => b.some(right => left === '*' || right === '*' || left === right || left.startsWith(right.replace(/\/$/, '') + '/') || right.startsWith(left.replace(/\/$/, '') + '/')));
}
export function assertHuman(actor: Actor) { if (actor.role !== 'human' || actor.viaKey) throw Object.assign(new Error('A signed-in human approver is required.'), { status: 403 }); }
export function stripCredentials(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripCredentials);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).filter(([key]) => !/^(?:apiKey|captureToken|password|authorization|credentials|aiSettings|settings|access_token|refresh_token|token|secret|privateKey)$/i.test(key)).map(([key, v]) => [key, stripCredentials(v)]));
}
