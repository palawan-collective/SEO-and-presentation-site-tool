import { createCipheriv, createDecipheriv, randomBytes, scrypt, timingSafeEqual, createHash } from 'node:crypto';
import { promisify } from 'node:util';
import type { Request, Response, NextFunction } from 'express';
import type { WorkstationStore } from './store.ts';
import type { Actor } from './model.ts';
declare global { namespace Express { interface Request { workstationActor?: Actor } } }
const derive = promisify(scrypt);
export const tokenHash = (token: string) => createHash('sha256').update(token).digest('hex');
export async function hashPassword(password: string) { const salt = randomBytes(16).toString('hex'); return `${salt}:${(await derive(password,salt,64) as Buffer).toString('hex')}`; }
export async function verifyPassword(password: string, encoded: string) {
  const [salt, hash] = encoded.split(':');
  if (!salt || !hash || hash.length !== 128) { await derive(password,'invalid-user-salt',64); return false; }
  return timingSafeEqual(await derive(password,salt,64) as Buffer,Buffer.from(hash,'hex'));
}
export function createVault(masterKey: string) {
  const key = Buffer.from(masterKey,'hex'); if (key.length !== 32) throw new Error('A 32-byte workstation vault key is required.');
  return {
    seal(value: string) { const iv=randomBytes(12); const cipher=createCipheriv('aes-256-gcm',key,iv);const body=Buffer.concat([cipher.update(value,'utf8'),cipher.final()]);return [iv,cipher.getAuthTag(),body].map(b=>b.toString('base64')).join('.'); },
    open(value: string) { const [iv,tag,body]=value.split('.').map(b=>Buffer.from(b,'base64'));const cipher=createDecipheriv('aes-256-gcm',key,iv);cipher.setAuthTag(tag);return Buffer.concat([cipher.update(body),cipher.final()]).toString('utf8'); },
  };
}
export function authentication(store: WorkstationStore) {
  return async (req: Request, res: Response, next: NextFunction) => {
    try {
      const bearer=req.headers.authorization?.match(/^Bearer (.+)$/)?.[1];
      const cookie=req.headers.cookie?.split(';').map(v=>v.trim()).find(v=>v.startsWith('bo_session='))?.slice(11);
      const token=bearer||cookie;
      if(!token){res.status(401).json({error:'Sign in to the backoffice.'});return;}
      const result=bearer
        ? await store.pool.query("SELECT u.id,u.email,u.role FROM bo_keys k JOIN bo_users u ON u.id=k.user_id WHERE k.token_hash=$1 AND NOT k.revoked AND k.expires_at>now() AND NOT u.disabled",[tokenHash(token)])
        : await store.pool.query('SELECT u.id,u.email,u.role FROM bo_sessions s JOIN bo_users u ON u.id=s.user_id WHERE s.token_hash=$1 AND s.expires_at>now() AND NOT u.disabled',[tokenHash(token)]);
      if(!result.rows.length){res.status(401).json({error:'Session or agent key expired or invalid.'});return;}
      if(!bearer && !['GET','HEAD','OPTIONS'].includes(req.method)) {
        const origin=req.headers.origin;
        const expected=process.env.BACKOFFICE_ORIGIN;
        if(!origin||origin!==(expected||`${req.protocol}://${req.get('host')}`)||req.headers['x-workstation-request']!=='1'){res.status(403).json({error:'Cross-origin request blocked.'});return;}
      }
      req.workstationActor={...result.rows[0],viaKey:!!bearer};next();
    } catch {res.status(503).json({error:'Backoffice authentication is temporarily unavailable.'});}
  };
}
