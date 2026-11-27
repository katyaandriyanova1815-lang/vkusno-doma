// GET /.netlify/functions/me — кто вошёл и какая у него роль. Заодно сохраняет пользователя в хранилище users.
import { json, auth, touchUser, handler } from '../lib/api.mjs';

export default handler(async req => {
  if (req.method !== 'GET') return json(405, { error: 'Только GET' });
  const u = auth(req);
  if (!u) return json(401, { error: 'Нужно войти в аккаунт' });
  await touchUser(u);
  return json(200, { user: { id: u.id, name: u.name, email: u.email || null, provider: u.provider }, role: u.role });
});
