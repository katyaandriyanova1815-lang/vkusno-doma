// GET /.netlify/functions/stats?scope=me|admin&from=YYYY-MM-DD&to=YYYY-MM-DD&group=day|week|month
// scope=me — только заказы текущего пользователя; scope=admin — все заказы, только для администратора.
// Всё считается из сохранённых заказов в момент запроса.
import { json, auth, handler } from '../lib/api.mjs';
import { all } from '../lib/db.mjs';
import { computeStats, parsePeriod } from '../lib/logic.mjs';

export default handler(async req => {
  if (req.method !== 'GET') return json(405, { error: 'Только GET' });
  const u = auth(req);
  if (!u) return json(401, { error: 'Нужно войти в аккаунт' });
  const q = Object.fromEntries(new URL(req.url).searchParams);
  const period = parsePeriod(q);
  if (q.scope === 'admin') {
    if (u.role !== 'admin') return json(403, { error: 'Доступно только администратору' });
    const [orders, users] = await Promise.all([all('orders'), all('users')]);
    const buyers = new Set(orders.map(o => o.userId)).size;
    return json(200, computeStats(orders, period, { users: users.length, buyers }));
  }
  const mine = (await all('orders')).filter(o => o.userId === u.id);
  return json(200, computeStats(mine, period));
});
