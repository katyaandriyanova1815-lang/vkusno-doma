// Хранилище данных сайта: Netlify Blobs (встроенное хранилище ключ-значение Netlify).
// «Таблицы» — отдельные хранилища:
//   users  : ключ = id пользователя → профиль { id, name, email, username, provider, createdAt, lastSeenAt }
//   orders : ключ = id заказа       → заказ { id, userId, createdAt, status, items[], totalItems, totalCost, ... }
//   recipes: ключ = id рецепта      → рецепт пользователя { id, userId, public, n, c, m, t, s, d, st, i[], nut, ... }
//   ai-usage: ключ = id:дата        → { n } — число обращений к ИИ за сутки
// Для локальных тестов задайте LOCAL_DB_DIR — данные будут храниться в JSON-файлах этой папки.
import { promises as fs } from 'node:fs';
import path from 'node:path';

function fileStore(name) {
  const dir = path.join(process.env.LOCAL_DB_DIR, name);
  const file = key => path.join(dir, encodeURIComponent(key) + '.json');
  return {
    async get(key) { try { return JSON.parse(await fs.readFile(file(key), 'utf8')); } catch { return null; } },
    async set(key, value) { await fs.mkdir(dir, { recursive: true }); await fs.writeFile(file(key), JSON.stringify(value)); },
    async delete(key) { try { await fs.unlink(file(key)); } catch {} },
    async keys() { try { return (await fs.readdir(dir)).filter(f => f.endsWith('.json')).map(f => decodeURIComponent(f.slice(0, -5))); } catch { return []; } }
  };
}

async function blobStore(name) {
  const { getStore } = await import('@netlify/blobs');
  const s = getStore({ name, consistency: 'strong' });
  return {
    get: key => s.get(key, { type: 'json' }),
    set: (key, value) => s.setJSON(key, value),
    delete: key => s.delete(key),
    async keys() {
      const out = [];
      for await (const page of s.list({ paginate: true })) out.push(...page.blobs.map(b => b.key));
      return out;
    }
  };
}

// Подключение к Netlify Blobs создаётся заново при каждом запросе: доступ к хранилищу Netlify выдаёт
// на каждый вызов функции, и подключение, сохранённое от прошлого вызова, может перестать работать.
export async function store(name) {
  return process.env.LOCAL_DB_DIR ? fileStore(name) : blobStore(name);
}

export async function all(name) {
  const s = await store(name);
  const keys = await s.keys();
  const rows = await Promise.all(keys.map(k => s.get(k)));
  return rows.filter(Boolean);
}
