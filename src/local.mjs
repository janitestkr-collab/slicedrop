// Run the same Worker on loopback. No secrets, scheduler or remote bindings.
import { createServer } from 'node:http';
import { readFile, readdir } from 'node:fs/promises';
import { extname } from 'node:path';
import { pathToFileURL } from 'node:url';
import worker from './worker.mjs';

const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.png': 'image/png' };
async function assets() {
  const files = new Map();
  async function load(dir, prefix) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue;
      const path = prefix + entry.name;
      const type = types[extname(path)];
      if (entry.isDirectory()) await load(new URL(entry.name + '/', dir), path + '/');
      if (entry.isFile() && type) files.set(path, { type, file: new URL(entry.name, dir) });
    }
  }
  await load(new URL('../public/', import.meta.url), '/');
  return { async fetch(request) {
    const path = new URL(request.url).pathname;
    const asset = files.get(path === '/' ? '/index.html' : path);
    if (!asset) return new Response('Missing asset', { status: 404 });
    return new Response(await readFile(asset.file), { headers: { 'Content-Type': asset.type } });
  } };
}

export async function startPreview(port = 3851) {
  const env = { ASSETS: await assets() };
  let origin;
  const server = createServer(async (req, res) => {
    const reject = code => res.writeHead(code, { 'Cache-Control': 'no-store' }).end();
    try {
      if ('http://' + req.headers.host !== origin || (req.headers.origin && req.headers.origin !== origin)) return reject(403);
      if (!req.url.startsWith('/') || new URL(req.url, origin).origin !== origin) return reject(400);
      const chunks = [];
      let length = 0;
      for await (const chunk of req) {
        length += chunk.length;
        if (length > 4 * 1024 * 1024) return reject(413);
        chunks.push(chunk);
      }
      const request = new Request(origin + req.url, {
        method: req.method, headers: req.headers, body: length ? Buffer.concat(chunks) : undefined,
      });
      const response = await worker.fetch(request, env, { waitUntil: task => Promise.resolve(task).catch(() => console.warn('Background preview task failed.')) });
      const bytes = Buffer.from(await response.arrayBuffer());
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(bytes);
    } catch {
      reject(500);
    }
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(port, '127.0.0.1', resolve));
  origin = 'http://127.0.0.1:' + server.address().port;
  return { origin, server };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { origin } = await startPreview(Number(process.env.PORT || 3851));
  console.log('SliceDrop local preview at ' + origin);
}
