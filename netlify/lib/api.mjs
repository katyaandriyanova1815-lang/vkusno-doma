// Общие функции серверных обработчиков: ответы JSON, проверка сессии, роли, учёт пользователей.
import session from './session.js';
import { store } from './db.mjs';

export function json(status, obj) {
  return new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
}

const list = v => (v || '').split(',').map(s => s.trim()).filter(Boolean);
// Роль определяется только на сервере: id из переменной окружения ADMIN_IDS или почта Google из ADMIN_EMAILS.
export function isAdmin(user) {
  if (list(process.env.ADMIN_IDS).includes(user.id)) return true;
  return user.provider === 'Google' && !!user.email && list(process.env.ADMIN_EMAILS).map(e => e.toLowerCase()).includes(user.email.toLowerCase());
}

// Пользователь из заголовка Authorization: Bearer <подписанная сессия>. Без валидной подписи — null.
export function auth(req) {
  const m = (req.headers.get('authorization') || '').match(/^Bearer\s+(\S+)$/);
  if (!m) return null;
  let u = null;
  try { u = session.verify(m[1]); } catch { return null; }
  if (!u || typeof u.id !== 'string' || !u.id) return null;
  return { ...u, role: isAdmin(u) ? 'admin' : 'user' };
}

// Профиль пользователя в хранилище users: создаётся при первом обращении, обновляется время визита.
// Учёт пользователя не должен мешать основному действию: ошибка записывается в журнал и не прерывает запрос.
export async function touchUser(u) {
  try { return await saveUser(u); } catch (e) { console.error('[vkusno-doma] touchUser', e); return null; }
}
async function saveUser(u) {
  const users = await store('users');
  const now = new Date().toISOString();
  const old = await users.get(u.id);
  const fresh = { id: u.id, name: String(u.name || '').slice(0, 80), email: u.email || null, username: u.username || null, provider: u.provider || null };
  if (old && Date.parse(old.lastSeenAt) > Date.now() - 10 * 60 * 1000 && old.name === fresh.name) return old;
  const rec = { ...fresh, createdAt: old ? old.createdAt : now, lastSeenAt: now };
  await users.set(u.id, rec);
  return rec;
}

export async function readJson(req, max = 64 * 1024) {
  const text = await req.text();
  if (text.length > max) throw new Error('too_large');
  return JSON.parse(text || '{}');
}

export function signSession(user) { return session.sign(user); }

// Обёртка обработчика: любая непредвиденная ошибка записывается в журнал функции (Netlify → Logs → Functions)
// и возвращается клиенту как понятный JSON с кодом 500, а не как обрыв с кодом 502.
export const handler = fn => async req => {
  try { return await fn(req); }
  catch (e) { console.error('[vkusno-doma]', new URL(req.url).pathname, e); return json(500, { error: 'Временная ошибка сервера. Попробуйте ещё раз через несколько секунд.' }); }
};
