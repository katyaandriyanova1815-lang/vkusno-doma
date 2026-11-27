// Проверка серверной логики: заказы, права доступа, статистика. Запуск: npm test
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

process.env.LOCAL_DB_DIR = mkdtempSync(path.join(tmpdir(), 'vd-db-'));
process.env.SESSION_SECRET = 'test-secret';
process.env.ADMIN_IDS = 'g-admin';
const require = createRequire(import.meta.url);
const session = require('../netlify/lib/session.js');
const orders = (await import('../netlify/functions/orders.mjs')).default;
const stats = (await import('../netlify/functions/stats.mjs')).default;
const me = (await import('../netlify/functions/me.mjs')).default;
const guest = (await import('../netlify/functions/auth-guest.mjs')).default;
const { computeStats, parsePeriod } = await import('../netlify/lib/logic.mjs');

const tok = u => session.sign(u);
const A = { id: 't-anna', name: 'Анна', provider: 'Telegram' };
const B = { id: 'g-boris', name: 'Борис', provider: 'Google', email: 'b@example.com' };
const ADMIN = { id: 'g-admin', name: 'Админ', provider: 'Google', email: 'admin@example.com' };
const call = (fn, method, url, user, body, rawToken) => fn(new Request('http://x/.netlify/functions/' + url, {
  method, headers: { 'Content-Type': 'application/json', ...(user || rawToken ? { Authorization: 'Bearer ' + (rawToken || tok(user)) } : {}) },
  body: body === undefined ? undefined : JSON.stringify(body) }));
const order = (items, extra = {}) => ({ address: 'Казань, ул. Баумана, 1', when: 'Как можно скорее', service: 'kuper', items, ...extra });

test('без входа заказы и статистика недоступны (401)', async () => {
  assert.equal((await call(orders, 'GET', 'orders')).status, 401);
  assert.equal((await call(stats, 'GET', 'stats?scope=me')).status, 401);
  assert.equal((await call(orders, 'POST', 'orders', null, order([{ name: 'молоко', qty: 1000, unit: 'мл' }]))).status, 401);
});

test('поддельная подпись сессии отклоняется', async () => {
  const forged = tok(A).replace(/.$/, c => (c === 'A' ? 'B' : 'A'));
  assert.equal((await call(orders, 'GET', 'orders', null, undefined, forged)).status, 401);
  const other = createRequire(import.meta.url)('../netlify/lib/session.js');
  process.env.SESSION_SECRET = 'другой-секрет'; const t = other.sign(ADMIN); process.env.SESSION_SECRET = 'test-secret';
  assert.equal((await call(stats, 'GET', 'stats?scope=admin', null, undefined, t)).status, 401);
});

test('роль определяется сервером', async () => {
  assert.equal((await (await call(me, 'GET', 'me', A)).json()).role, 'user');
  assert.equal((await (await call(me, 'GET', 'me', ADMIN)).json()).role, 'admin');
  const sneaky = { ...A, role: 'admin' };
  assert.equal((await (await call(me, 'GET', 'me', sneaky)).json()).role, 'user');
});

test('валидация заказа', async () => {
  const bad = [
    order([]),
    order([{ name: 'молоко', qty: -1, unit: 'мл' }]),
    order([{ name: 'молоко', qty: 1, unit: 'шт' }]),
    order([{ name: 'яйцо', qty: 1.5, unit: 'шт' }]),
    order([{ name: 'молоко', qty: 1, unit: 'мл' }], { address: 'Кз' }),
    order([{ name: 'молоко', qty: 1, unit: 'мл' }], { when: 'Вчера' })
  ];
  for (const b of bad) assert.equal((await call(orders, 'POST', 'orders', A, b)).status, 422, JSON.stringify(b));
});

test('заказ сохраняется, цена считается на сервере по каталогу', async () => {
  const r = await call(orders, 'POST', 'orders', A, order([
    { name: 'молоко', qty: 2000, unit: 'мл', pricePerKg: 1 },
    { name: 'яйцо', qty: 10, unit: 'шт' },
    { name: 'картофель', qty: 1500, unit: 'г' },
    { name: 'Сырок глазированный', qty: 2, unit: 'шт', code: '4600000000017' }
  ]));
  assert.equal(r.status, 201);
  const { order: o } = await r.json();
  assert.equal(o.userId, 't-anna');
  const milk = o.items.find(i => i.name === 'молоко');
  assert.equal(milk.cost, Math.round(98.99 * 2 * 100) / 100);
  const eggs = o.items.find(i => i.name === 'яйцо');
  assert.equal(eggs.grams, 550);
  assert.equal(o.items.find(i => i.name === 'Сырок глазированный').cost, null);
  assert.equal(o.pricedItems, 3);
  assert.equal(o.totalCost, Math.round((milk.cost + eggs.cost + o.items.find(i => i.name === 'картофель').cost) * 100) / 100);
});

test('каждый видит только свои заказы и свою статистику', async () => {
  await call(orders, 'POST', 'orders', B, order([{ name: 'молоко', qty: 1000, unit: 'мл' }, { name: 'хлеб белый', qty: 400, unit: 'г' }]));
  await call(orders, 'POST', 'orders', B, order([{ name: 'молоко', qty: 900, unit: 'мл' }]));
  const a = await (await call(orders, 'GET', 'orders', A)).json();
  const b = await (await call(orders, 'GET', 'orders', B)).json();
  assert.equal(a.orders.length, 1); assert.equal(b.orders.length, 2);
  assert.ok(a.orders.every(o => o.userId === A.id)); assert.ok(b.orders.every(o => o.userId === B.id));
  const sb = await (await call(stats, 'GET', 'stats?scope=me', B)).json();
  assert.equal(sb.totals.ordersAll, 2);
  assert.equal(sb.topProducts[0].name, 'молоко');
  assert.equal(sb.topProducts[0].orders, 2);
  assert.equal(sb.topProducts[0].qty['мл'], 1900);
});

test('общая статистика и список всех заказов — только администратору (403)', async () => {
  assert.equal((await call(stats, 'GET', 'stats?scope=admin', A)).status, 403);
  assert.equal((await call(orders, 'GET', 'orders?all=1', B)).status, 403);
  assert.equal((await call(orders, 'PATCH', 'orders?id=x', A, { status: 'delivered' })).status, 403);
  const s = await (await call(stats, 'GET', 'stats?scope=admin', ADMIN)).json();
  assert.equal(s.totals.ordersAll, 3);
  assert.equal(s.totals.users, 3); // Анна, Борис и администратор (вызывал /me)
  assert.equal(s.rating[0].name, 'молоко');
  assert.equal(s.rating[0].orders, 3);
  assert.ok(s.categories.some(c => c.category === 'Молочное и яйца'));
  const sum = s.series.reduce((a, x) => a + x.orders, 0);
  assert.equal(sum, 3);
});

test('статус заказа меняет администратор; отменённые не входят в статистику', async () => {
  const { orders: list } = await (await call(orders, 'GET', 'orders?all=1', ADMIN)).json();
  const target = list.find(o => o.userId === A.id);
  assert.equal((await call(orders, 'PATCH', 'orders?id=' + target.id, ADMIN, { status: 'unknown' })).status, 422);
  const r = await call(orders, 'PATCH', 'orders?id=' + target.id, ADMIN, { status: 'cancelled' });
  assert.equal(r.status, 200);
  const s = await (await call(stats, 'GET', 'stats?scope=admin', ADMIN)).json();
  assert.equal(s.totals.ordersAll, 2);
  assert.equal(s.totals.cancelledPeriod, 1);
});

test('гостевой вход выдаёт рабочую сессию', async () => {
  const r = await guest(new Request('http://x/', { method: 'POST', body: JSON.stringify({ name: 'Катя' }) }));
  const { user, token } = await r.json();
  assert.match(user.id, /^guest-/);
  assert.equal((await call(orders, 'GET', 'orders', null, undefined, token)).status, 200);
  assert.equal((await guest(new Request('http://x/', { method: 'POST', body: JSON.stringify({ name: '' }) }))).status, 400);
});

test('группировка по дням, неделям и месяцам с пустыми периодами', () => {
  const mk = (iso, cost) => ({ createdAt: iso, status: 'new', totalCost: cost, items: [{ name: 'молоко', category: 'Молочное и яйца', unit: 'мл', qty: 1000, grams: 1000, cost }] });
  const list = [mk('2026-11-02T10:00:00Z', 100), mk('2026-11-02T21:30:00Z', 50), mk('2026-11-05T09:00:00Z', 10), mk('2026-12-01T09:00:00Z', 5)];
  const d = computeStats(list, parsePeriod({ from: '2026-11-01', to: '2026-11-06', group: 'day' }));
  assert.deepEqual(d.series.map(x => x.orders), [0, 1, 1, 0, 1, 0]); // 21:30 UTC 2 ноября = 00:30 3 ноября по Москве
  const w = computeStats(list, parsePeriod({ from: '2026-11-01', to: '2026-12-01', group: 'week' }));
  assert.equal(w.series[0].period, '2026-10-26');
  assert.equal(w.series.reduce((a, x) => a + x.orders, 0), 4);
  const m = computeStats(list, parsePeriod({ from: '2026-11-01', to: '2026-12-31', group: 'month' }));
  assert.deepEqual(m.series.map(x => [x.period, x.orders, x.cost]), [['2026-11', 3, 160], ['2026-12', 1, 5]]);
  assert.equal(m.totals.ordersPeriod, 4);
});
