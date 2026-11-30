// /.netlify/functions/recipes — рецепты пользователей (хранилище recipes).
//   GET               — общедоступные рецепты; с входом — ещё и свои (в том числе личные).
//   POST              — добавить рецепт (нужен вход). Калорийность пересчитывает сервер.
//   PUT ?id=<id>      — изменить свой рецепт.
//   DELETE ?id=<id>   — удалить свой рецепт; администратор может удалить любой общедоступный.
import { json, auth, touchUser, readJson, handler } from '../lib/api.mjs';
import { store, all } from '../lib/db.mjs';
import { buildRecipe } from '../lib/recipes.mjs';

const MAX_PER_USER = 100;

export default handler(async req => {
  const u = auth(req);
  const url = new URL(req.url), id = url.searchParams.get('id') || '';

  if (req.method === 'GET') {
    const list = (await all('recipes')).filter(r => r.public || (u && r.userId === u.id));
    return json(200, { recipes: list.sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 1000) });
  }
  if (!u) return json(401, { error: 'Нужно войти в аккаунт' });
  const recipes = await store('recipes');

  if (req.method === 'POST' || req.method === 'PUT') {
    let body; try { body = await readJson(req, 64 * 1024); } catch { return json(400, { error: 'Неверный запрос' }); }
    let prev = null;
    if (req.method === 'PUT') {
      prev = await recipes.get(id);
      if (!prev) return json(404, { error: 'Рецепт не найден' });
      if (prev.userId !== u.id) return json(403, { error: 'Можно изменять только свои рецепты' });
    } else {
      const mine = (await all('recipes')).filter(r => r.userId === u.id).length;
      if (mine >= MAX_PER_USER) return json(422, { error: `Можно добавить не больше ${MAX_PER_USER} рецептов` });
    }
    const { recipe, errors } = buildRecipe(body, u, new Date(), prev);
    if (errors) return json(422, { error: errors[0], errors });
    await touchUser(u);
    await recipes.set(recipe.id, recipe);
    return json(prev ? 200 : 201, { recipe });
  }

  if (req.method === 'DELETE') {
    const r = await recipes.get(id);
    if (!r) return json(404, { error: 'Рецепт не найден' });
    if (r.userId !== u.id && !(u.role === 'admin' && r.public)) return json(403, { error: 'Можно удалять только свои рецепты' });
    await recipes.delete(id);
    return json(200, { ok: true });
  }
  return json(405, { error: 'Метод не поддерживается' });
});
