import http from 'node:http';
import net from 'node:net';
import { createPublicLookup } from './serverFetch.ts';
import { validatePublicTargetUrl } from './serverShared.ts';

// Chrome must use the same public-address policy for pages, workers and Lighthouse
// subresources. Pin the checked address when opening each upstream socket.
export async function startBrowserProxy() {
  const sockets = new Set<net.Socket>();
  const track = (socket: net.Socket) => { sockets.add(socket); socket.once('close', () => sockets.delete(socket)); socket.setTimeout(25000, () => socket.destroy()); return socket; };
  const server = http.createServer((request, response) => {
    void (async () => {
      const target = await validatePublicTargetUrl(request.url || '');
      if (target.protocol !== 'http:') throw new Error('HTTPS must use CONNECT.');
      const headers = { ...request.headers };
      delete headers['proxy-authorization']; delete headers['proxy-connection'];
      const upstream = http.request(target, { method: request.method, headers, lookup: createPublicLookup() }, incoming => {
        response.writeHead(incoming.statusCode || 502, incoming.headers);
        incoming.on('error', () => response.destroy()); incoming.pipe(response);
      });
      upstream.on('socket', track);
      upstream.on('error', () => { if (!response.headersSent) response.writeHead(502); response.end(); });
      request.on('aborted', () => upstream.destroy());
      request.pipe(upstream);
    })().catch(() => { response.writeHead(403); response.end('Target blocked by audit network policy.'); });
  });
  server.on('connection', track);
  server.on('connect', (request, downstream, head) => {
    void (async () => {
      const target = await validatePublicTargetUrl(`https://${request.url || ''}`);
      const upstream = track(net.connect({ host: target.hostname.replace(/^\[|\]$/g, ''), port: Number(target.port) || 443, lookup: createPublicLookup() }));
      upstream.once('connect', () => {
        downstream.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head.length) upstream.write(head);
        downstream.pipe(upstream); upstream.pipe(downstream);
      });
      upstream.on('error', () => downstream.destroy());
      downstream.on('error', () => upstream.destroy());
      downstream.once('close', () => upstream.destroy());
    })().catch(() => { downstream.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'); });
  });
  server.on('clientError', (_error, socket) => socket.destroy());
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const port = (server.address() as net.AddressInfo).port;
  return { flags: [`--proxy-server=http://127.0.0.1:${port}`, '--proxy-bypass-list=<-loopback>', '--force-webrtc-ip-handling-policy=disable_non_proxied_udp'],
    close: async () => { for (const socket of sockets) socket.destroy(); await new Promise<void>(resolve => server.close(() => resolve())); } };
}
