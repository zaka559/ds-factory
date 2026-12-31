import fs from 'node:fs';
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { imageExt } from './contracts.js';

const MIME: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp' };

export interface PictureServer {
  /** Followed by "/" and the name of the picture, or by "/icons/" and the names of icons with commas between. */
  url: string;
  close(): Promise<void>;
}

/**
 * Gives the design tool the pictures of a job. Penpot runs in a browser and cannot open local files, and its plugin
 * can only read text, so a picture is sent as "<type>,<base64>". Only this computer can reach the server, only with the
 * random part of the address, and it only knows the names it was started with. Icons go the same way, as a JSON object
 * with one SVG for each name, because the icon service does not accept the header that Penpot adds.
 */
export async function startPictureServer(find: (name: string) => string | undefined, icons?: (names: string[]) => Promise<Record<string, string>>): Promise<PictureServer> {
  const secret = randomBytes(12).toString('hex');
  const server = http.createServer(async (req, res) => {
    const cors = {
      'access-control-allow-origin': '*',
      // Penpot sends an "authorization" header, which "*" does not cover.
      'access-control-allow-headers': req.headers['access-control-request-headers'] ?? '*',
      'access-control-allow-private-network': 'true',
      'cache-control': 'no-store',
    };
    if (req.method === 'OPTIONS') return void res.writeHead(204, cors).end();
    const answer = (status: number, text: string): void => void res.writeHead(status, { ...cors, 'content-type': 'text/plain; charset=utf-8' }).end(text);
    const [, key, name = '', list] = (req.url ?? '').split('?')[0].split('/');
    if (req.method !== 'GET' || key !== secret) return answer(404, 'missing');
    if (icons && name === 'icons' && list) {
      try {
        return answer(200, JSON.stringify(await icons(decodeURIComponent(list).split(','))));
      } catch (err) {
        return answer(502, (err as Error).message);
      }
    }
    try {
      const file = find(decodeURIComponent(name));
      const ext = file && imageExt(file);
      if (file && ext) return answer(200, `${MIME[ext]},${fs.readFileSync(file).toString('base64')}`);
    } catch {
      /* not readable right now: the same answer as a missing picture */
    }
    answer(404, 'missing');
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/${secret}`,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
