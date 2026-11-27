// /.netlify/functions/orders
//   GET              — заказы текущего пользователя (история). С ?all=1 — все заказы, только для администратора.
//   POST             — оформить заказ из корзины. Заказ привязывается к пользователю из подписанной сессии.
//   PATCH ?id=<id>   — сменить статус заказа, только для администратора.
import { json, auth, touchUser, readJson, handler } from '../lib/api.mjs';
import { store, all } from '../lib/db.mjs';
import { buildOrder, STATUSES } from '../lib/logic.mjs';

export default handler(async req => {
  const u = auth(req);
  if (!u) return json(401, { error: 'Нужно войти в аккаунт' });
  const url = new URL(req.url);

  if (req.method === 'GET') {
    const orders = await all('orders');
    if (url.searchParams.get('all') === '1') {
      if (u.role !== 'admin') return json(403, { error: 'Доступно только администратору' });
      return json(200, { orders: orders.sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 500) });
    }
    return json(200, { orders: orders.filter(o => o.userId === u.id).sort((a, b) => b.createdAt.localeCompare(a.createdAt)) });
  }

  if (req.method === 'POST') {
    let body;
    try { body = await readJson(req); } catch { return json(400, { error: 'Неверный формат запроса' }); }
    const { order, errors } = buildOrder(body, u);
    if (errors) return json(422, { error: errors[0], errors });
    await touchUser(u);
    await (await store('orders')).set(order.id, order);
    return json(201, { order });
  }

  if (req.method === 'PATCH') {
    if (u.role !== 'admin') return json(403, { error: 'Доступно только администратору' });
    const id = url.searchParams.get('id') || '';
    let body;
    try { body = await readJson(req, 1024); } catch { return json(400, { error: 'Неверный формат запроса' }); }
    if (!Object.hasOwn(STATUSES, body.status)) return json(422, { error: 'Неизвестный статус' });
    const s = await store('orders');
    const order = await s.get(id);
    if (!order) return json(404, { error: 'Заказ не найден' });
    order.status = body.status;
    order.updatedAt = new Date().toISOString();
    await s.set(id, order);
    return json(200, { order });
  }

  return json(405, { error: 'Метод не поддерживается' });
});
