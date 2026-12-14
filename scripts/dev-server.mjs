// Serveur local de test : sert le site construit (dist/) et la fonction API.
// Usage : npm run build && DATABASE_URL=... npm run dev   (puis http://localhost:8888)
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import api from '../netlify/functions/api.mjs';

const RACINE = new URL('../dist/', import.meta.url).pathname;
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
const PORT = Number(process.env.PORT || 8888);

createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  if (url.pathname.startsWith('/api/')) {
    const rep = await api(new Request(url));
    res.writeHead(rep.status, Object.fromEntries(rep.headers));
    res.end(await rep.text());
    return;
  }
  const chemin = normalize(join(RACINE, url.pathname === '/' ? 'index.html' : url.pathname));
  if (!chemin.startsWith(RACINE)) { res.writeHead(403); res.end(); return; }
  try {
    const contenu = await readFile(chemin);
    res.writeHead(200, { 'content-type': TYPES[extname(chemin)] || 'application/octet-stream' });
    res.end(contenu);
  } catch {
    res.writeHead(404); res.end('Introuvable');
  }
}).listen(PORT, () => console.log(`Site local : http://localhost:${PORT}`));
