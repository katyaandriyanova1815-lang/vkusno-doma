// POST /.netlify/functions/auth-guest — гостевой аккаунт на этом устройстве: случайный id + подписанная сессия.
import crypto from 'node:crypto';
import { json, readJson, signSession, touchUser, handler } from '../lib/api.mjs';

export default handler(async req => {
  if (req.method !== 'POST') return json(405, { error: 'Только POST' });
  let body;
  try { body = await readJson(req, 2048); } catch { return json(400, { error: 'Неверный запрос' }); }
  const name = typeof body.name === 'string' ? body.name.trim().replace(/\s+/g, ' ') : '';
  if (name.length < 1 || name.length > 40) return json(400, { error: 'Имя должно быть от 1 до 40 символов' });
  const user = { id: 'guest-' + crypto.randomUUID(), name, provider: 'Гость' };
  await touchUser(user);
  return json(200, { user, token: signSession(user) });
});
