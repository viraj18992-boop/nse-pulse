// Serves ./site exactly as GitHub Pages would (static files only), to test a build locally.
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SITE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'site');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.json': 'application/json' };
const PORT = Number(process.env.PORT) || 4318;

http.createServer(async (req, res) => {
  const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  const file = path.join(SITE, p.endsWith('/') ? p + 'index.html' : p);
  if (!file.startsWith(SITE)) { res.writeHead(403); return res.end(); }
  try { const b = await fs.readFile(file); res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' }); res.end(b); }
  catch { res.writeHead(404); res.end('Not found'); }
}).listen(PORT, () => console.log(`Static site at http://localhost:${PORT}`));
