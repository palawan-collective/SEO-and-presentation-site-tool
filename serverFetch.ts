import http from 'node:http';
import https from 'node:https';
import { lookup } from 'node:dns/promises';
import { Readable } from 'node:stream';
import { isPrivateOrBlockedIp, SsrfBlockedError, validatePublicTargetUrl } from './serverShared.ts';

// Resolve at socket connection time, and connect to exactly the checked address.
// A separate DNS preflight alone leaves a DNS rebinding window.
export function createPublicLookup(resolve = (host: string) => lookup(host, { all: true, verbatim: true })) {
  return ((hostname: string, options: { family?: number; all?: boolean }, callback: (...args: any[]) => void) => {
    resolve(hostname).then(addresses => {
      if (!addresses.length || addresses.some(a => isPrivateOrBlockedIp(a.address))) {
        callback(new SsrfBlockedError('DNS resolved to a private or disallowed address.', 403)); return;
      }
      const candidates = options?.family ? addresses.filter(a => a.family === options.family) : addresses;
      if (!candidates.length) { callback(new Error('No usable public address.')); return; }
      if (options?.all) callback(null, candidates);
      else callback(null, candidates[0].address, candidates[0].family);
    }, error => callback(error));
  }) as NonNullable<https.RequestOptions['lookup']>;
}

export async function fetchPublic(url: string, init: RequestInit = {}): Promise<Response> {
  const target = await validatePublicTargetUrl(url);
  return new Promise((resolve, reject) => {
    const transport = target.protocol === 'https:' ? https : http;
    const headers = Object.fromEntries(new Headers(init.headers).entries());
    const request = transport.request(target, { method: init.method || 'GET', headers,
      signal: init.signal || undefined, lookup: createPublicLookup() }, incoming => {
      const responseHeaders = new Headers();
      for (let i = 0; i < incoming.rawHeaders.length; i += 2) responseHeaders.append(incoming.rawHeaders[i], incoming.rawHeaders[i + 1]);
      const status = incoming.statusCode || 502;
      if ([204, 205, 304].includes(status)) { incoming.resume(); resolve(new Response(null, { status, headers: responseHeaders })); return; }
      resolve(new Response(Readable.toWeb(incoming) as ReadableStream<Uint8Array>, { status, headers: responseHeaders }));
    });
    request.on('error', reject);
    if (typeof init.body === 'string') request.write(init.body);
    request.end();
  });
}
