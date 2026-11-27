// Локальный сервер для проверки: отдаёт public/index.html и вызывает функции из netlify/functions,
// как это делает Netlify. Данные пишутся в LOCAL_DB_DIR (по умолчанию .local-db).
// Запуск: SESSION_SECRET=dev ADMIN_IDS=<id> node tools/dev-server.mjs  →  http://localhost:8888
import http from 'node:http';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
process.env.LOCAL_DB_DIR ||= path.join(root, '.local-db');
process.env.SESSION_SECRET ||= 'dev-secret';
const require = createRequire(import.meta.url);
const port = Number(process.env.PORT || 8888);

http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://localhost:${port}`);
    const m = url.pathname.match(/^\/\.netlify\/functions\/([\w-]+)$/);
    if (m) {
      const base = path.join(root, 'netlify', 'functions', m[1]);
      const chunks = []; for await (const c of req) chunks.push(c);
      const body = Buffer.concat(chunks);
      if (await exists(base + '.mjs')) {
        const fn = (await import(pathToFileURL(base + '.mjs'))).default;
        const r = await fn(new Request(url, { method: req.method, headers: req.headers, body: ['GET', 'HEAD'].includes(req.method) ? undefined : body }));
        res.writeHead(r.status, Object.fromEntries(r.headers)); res.end(Buffer.from(await r.arrayBuffer())); return;
      }
      if (await exists(base + '.js')) {
        const r = await require(base + '.js').handler({ httpMethod: req.method, headers: req.headers, body: body.toString(), queryStringParameters: Object.fromEntries(url.searchParams) });
        res.writeHead(r.statusCode, r.headers || {}); res.end(r.body); return;
      }
      res.writeHead(404); res.end('no function'); return;
    }
    const html = await fs.readFile(path.join(root, 'public', 'index.html'));
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(html);
  } catch (e) { console.error(e); res.writeHead(500, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Внутренняя ошибка сервера' })); }
}).listen(port, () => console.log(`Вкусно дома: http://localhost:${port}`));

async function exists(p) { try { await fs.access(p); return true; } catch { return false; } }
