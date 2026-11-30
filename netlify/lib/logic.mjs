// Бизнес-логика без ввода-вывода: проверка заказа и расчёт статистики. Покрыта тестами tests/api.test.mjs.
import catalog from './catalog.mjs';

export const STATUSES = { new: 'Оформлен', processing: 'Собирается', delivered: 'Доставлен', cancelled: 'Отменён' };
export const WHEN = ['Как можно скорее', 'Сегодня вечером', 'Завтра утром', 'Завтра вечером'];
export const SERVICES = ['kuper', 'lavka', 'samokat', '5ka', 'magnit', 'perek', 'vv', ''];

export function unitsFor(name) {
  const p = catalog.products[name];
  if (!p) return ['г', 'мл', 'шт'];
  const base = catalog.liquids.includes(name) ? 'мл' : 'г';
  return p.w ? [base, 'шт'] : [base];
}

const round2 = n => Math.round(n * 100) / 100;

// Проверяет и нормализует заказ. Цена берётся только из серверного каталога (Росстат), клиенту не доверяем.
export function buildOrder(body, user, now = new Date()) {
  const errors = [];
  if (!body || typeof body !== 'object') return { errors: ['Пустой запрос'] };
  const address = typeof body.address === 'string' ? body.address.trim() : '';
  if (address.length < 5 || address.length > 200) errors.push('Адрес должен содержать от 5 до 200 символов');
  const when = WHEN.includes(body.when) ? body.when : null;
  if (!when) errors.push('Выберите время доставки из списка');
  const service = SERVICES.includes(body.service || '') ? (body.service || '') : null;
  if (service === null) errors.push('Неизвестный сервис доставки');
  const raw = Array.isArray(body.items) ? body.items : [];
  if (!raw.length) errors.push('Корзина пуста');
  if (raw.length > 200) errors.push('В заказе не может быть больше 200 позиций');
  const merged = new Map();
  for (const it of raw.slice(0, 200)) {
    const name = typeof it?.name === 'string' ? it.name.trim().slice(0, 120) : '';
    const qty = Number(it?.qty);
    const unit = it?.unit;
    if (!name) { errors.push('У позиции нет названия'); continue; }
    if (!Number.isFinite(qty) || qty <= 0 || qty > 100000) { errors.push(`Неверное количество: ${name}`); continue; }
    if (!unitsFor(name).includes(unit)) { errors.push(`Неверная единица измерения: ${name}`); continue; }
    if (unit === 'шт' && !Number.isInteger(qty)) { errors.push(`Штуки должны быть целым числом: ${name}`); continue; }
    const code = typeof it.code === 'string' && /^\d{8,14}$/.test(it.code) ? it.code : null;
    const key = name + '|' + unit;
    const prev = merged.get(key);
    if (prev) prev.qty += qty; else merged.set(key, { name, unit, qty, code });
  }
  if (errors.length) return { errors };
  const items = [...merged.values()].map(it => {
    const p = catalog.products[it.name] || null;
    const grams = it.unit === 'шт' ? (p && p.w ? it.qty * p.w : null) : it.qty;
    const pricePerKg = p && p.pr ? p.pr : null;
    const cost = pricePerKg && grams != null ? round2(pricePerKg * grams / 1000) : null;
    return { name: it.name, category: p ? p.g : (it.code ? 'Отсканированные товары' : 'Другое'), unit: it.unit, qty: it.qty, grams, pricePerKg, cost, code: it.code, inCatalog: !!p };
  });
  const totalCost = round2(items.reduce((a, x) => a + (x.cost || 0), 0));
  const id = now.getTime().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
  return {
    order: {
      id, userId: user.id, userName: user.name || '', createdAt: now.toISOString(), status: 'new',
      address, when, service, items, totalItems: items.length,
      totalCost, pricedItems: items.filter(x => x.cost != null).length,
      priceSource: 'Средние потребительские цены Росстата на 19.10.2026'
    }
  };
}

// Ключ периода для группировки по дням, неделям (с понедельника) и месяцам в часовом поясе tz.
function localDate(iso, tz) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso));
  return parts; // YYYY-MM-DD
}
function addDays(ymd, n) { const d = new Date(ymd + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
function bucketKey(ymd, group) {
  if (group === 'month') return ymd.slice(0, 7);
  if (group === 'week') { const d = new Date(ymd + 'T00:00:00Z'); const wd = (d.getUTCDay() + 6) % 7; return addDays(ymd, -wd); }
  return ymd;
}

export function parsePeriod(q, tz = 'Europe/Moscow', now = new Date()) {
  const ymd = s => (typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null);
  const to = ymd(q.to) || localDate(now.toISOString(), tz);
  const from = ymd(q.from) || null; // null — за всё время
  const group = ['day', 'week', 'month'].includes(q.group) ? q.group : 'day';
  return { from, to, group, tz };
}

// Статистика по заказам. Отменённые заказы в показатели не входят, но считаются отдельно.
export function computeStats(orders, { from, to, group, tz }, extra = {}) {
  const inPeriod = o => { const d = localDate(o.createdAt, tz); return (!from || d >= from) && d <= to; };
  const active = orders.filter(o => o.status !== 'cancelled');
  const period = active.filter(inPeriod);
  const products = new Map(), categories = new Map();
  for (const o of period) {
    const seen = new Set();
    for (const it of o.items) {
      const p = products.get(it.name) || { name: it.name, category: it.category, orders: 0, positions: 0, qty: {}, grams: 0, cost: 0 };
      if (!seen.has(it.name)) { p.orders++; seen.add(it.name); }
      p.positions++;
      p.qty[it.unit] = (p.qty[it.unit] || 0) + it.qty;
      if (it.grams != null) p.grams += it.grams;
      p.cost += it.cost || 0;
      products.set(it.name, p);
      const c = categories.get(it.category) || { category: it.category, positions: 0, cost: 0 };
      c.positions++; c.cost += it.cost || 0; categories.set(it.category, c);
    }
  }
  const rating = [...products.values()].map(p => ({ ...p, cost: round2(p.cost) }))
    .sort((a, b) => b.orders - a.orders || b.positions - a.positions || a.name.localeCompare(b.name, 'ru'));
  // Динамика: все периоды подряд, включая пустые
  const dates = period.map(o => localDate(o.createdAt, tz)).sort();
  const start = from || dates[0] || to;
  const series = [];
  const byKey = new Map();
  for (const o of period) {
    const k = bucketKey(localDate(o.createdAt, tz), group);
    const b = byKey.get(k) || { orders: 0, cost: 0 };
    b.orders++; b.cost += o.totalCost || 0; byKey.set(k, b);
  }
  let cur = bucketKey(start, group), guard = 0;
  const last = bucketKey(to, group);
  while (cur <= last && guard++ < 1000) {
    const b = byKey.get(cur) || { orders: 0, cost: 0 };
    series.push({ period: cur, orders: b.orders, cost: round2(b.cost) });
    if (group === 'month') { const [y, m] = cur.split('-').map(Number); cur = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`; }
    else cur = addDays(cur, group === 'week' ? 7 : 1);
  }
  return {
    period: { from, to, group, tz },
    totals: {
      ordersAll: active.length,
      ordersPeriod: period.length,
      cancelledPeriod: orders.filter(o => o.status === 'cancelled' && inPeriod(o)).length,
      costAll: round2(active.reduce((a, o) => a + (o.totalCost || 0), 0)),
      costPeriod: round2(period.reduce((a, o) => a + (o.totalCost || 0), 0)),
      positionsPeriod: period.reduce((a, o) => a + o.items.length, 0),
      productsPeriod: products.size,
      ...extra
    },
    topProducts: rating.slice(0, 10),
    rating,
    categories: [...categories.values()].map(c => ({ ...c, cost: round2(c.cost) })).sort((a, b) => b.positions - a.positions),
    series
  };
}
