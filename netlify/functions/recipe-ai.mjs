// POST /.netlify/functions/recipe-ai  { ingredients: "строки ингредиентов", methods: [...], servings: N }
// Разбирает ингредиенты нового рецепта и считает калорийность. Если подключён ИИ (ANTHROPIC_API_KEY или AI_API_KEY),
// разбор делает ИИ-агент (netlify/lib/ai.mjs), иначе — разбор по правилам. Калорийность в обоих случаях считает сервер.
// Только для вошедших пользователей; не больше AI_DAILY_LIMIT обращений к ИИ в сутки на пользователя (по умолчанию 30).
import { json, auth, readJson, handler } from '../lib/api.mjs';
import { store } from '../lib/db.mjs';
import { rulesAnalyze, normalizeItem, recipeNutrition, METHODS } from '../lib/recipes.mjs';
import { aiAnalyze, aiProvider } from '../lib/ai.mjs';

export default handler(async req => {
  if (req.method !== 'POST') return json(405, { error: 'Только POST' });
  const u = auth(req);
  if (!u) return json(401, { error: 'Нужно войти в аккаунт' });
  let body; try { body = await readJson(req, 16 * 1024); } catch { return json(400, { error: 'Неверный запрос' }); }
  const text = typeof body.ingredients === 'string' ? body.ingredients.trim() : '';
  const lines = text.split(/\n+/).filter(s => s.trim());
  if (!lines.length) return json(422, { error: 'Впишите ингредиенты — по одному на строку' });
  if (lines.length > 40 || text.length > 4000) return json(422, { error: 'Не больше 40 строк и 4000 символов' });
  const methods = Array.isArray(body.methods) ? body.methods.filter(m => METHODS.includes(m)) : [];
  const servings = Math.min(50, Math.max(1, parseInt(body.servings, 10) || 1));

  const warnings = [];
  let items, problems, engine = 'rules', model = null, steps = 0;
  const provider = aiProvider();
  if (provider) {
    const limit = parseInt(process.env.AI_DAILY_LIMIT || '30', 10);
    const usage = await store('ai-usage');
    const key = u.id + ':' + new Date().toISOString().slice(0, 10);
    const used = ((await usage.get(key)) || { n: 0 }).n;
    if (used >= limit) warnings.push(`Лимит обращений к ИИ на сегодня (${limit}) исчерпан — ингредиенты разобраны по правилам.`);
    else {
      await usage.set(key, { n: used + 1 });
      try { ({ items, problems, model, steps } = await aiAnalyze(lines.join('\n'))); engine = 'ai'; }
      catch (e) {
        console.error('[vkusno-doma] ai', e);
        warnings.push('ИИ сейчас недоступен — ингредиенты разобраны по правилам. Проверьте результат.');
        // Администратору показываем причину (код и текст ответа ИИ-сервиса, без ключей), чтобы настроить подключение.
        if (u.role === 'admin') warnings.push('Для администратора: ' + String(e.name === 'AbortError' ? 'ИИ не ответил за отведённое время' : e.message).slice(0, 300));
      }
    }
  }
  if (engine === 'rules') {
    items = []; problems = [];
    for (const it of rulesAnalyze(lines.join('\n'))) { const r = normalizeItem(it); if (r.item) items.push(r.item); problems.push(...r.problems); }
  }
  return json(200, { engine, model, steps, aiConfigured: !!provider, items, problems: [...new Set(problems)], warnings, nutrition: recipeNutrition(items, methods, servings) });
});
