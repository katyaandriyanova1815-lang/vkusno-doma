// Рецепты пользователей и ИИ-агент калорийности. Запуск: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

process.env.LOCAL_DB_DIR = mkdtempSync(path.join(tmpdir(), 'vd-rdb-'));
process.env.SESSION_SECRET = 'test-secret';
process.env.ADMIN_IDS = 'g-admin';
delete process.env.ANTHROPIC_API_KEY; delete process.env.AI_API_KEY;
const session = createRequire(import.meta.url)('../netlify/lib/session.js');
const recipesFn = (await import('../netlify/functions/recipes.mjs')).default;
const aiFn = (await import('../netlify/functions/recipe-ai.mjs')).default;
const { rulesAnalyze, normalizeItem, recipeNutrition, buildRecipe } = await import('../netlify/lib/recipes.mjs');
const { aiAnalyze } = await import('../netlify/lib/ai.mjs');

const A = { id: 't-anna', name: 'Анна', provider: 'Telegram' }, B = { id: 'g-boris', name: 'Борис', provider: 'Google' }, ADMIN = { id: 'g-admin', name: 'Админ', provider: 'Google' };
const call = (fn, method, q, user, body) => fn(new Request('http://x/.netlify/functions/f' + q, { method,
  headers: { 'Content-Type': 'application/json', ...(user ? { Authorization: 'Bearer ' + session.sign(user) } : {}) },
  body: body === undefined ? undefined : JSON.stringify(body) }));
const DATA = JSON.parse(readFileSync(new URL('../data.js', import.meta.url), 'utf8').replace(/^const DATA=/, '').replace(/;$/, ''));

test('разбор по правилам: меры, штуки, «по вкусу»', () => {
  const r = rulesAnalyze('Куриное филе 500 г\n2 яйца\nстакан молока\nсахар 1/2 стакана\n1,5 кг картофеля\n3 зубчика чеснока\nСметана 15% 100 г\nСоль по вкусу');
  const g = Object.fromEntries(r.map(x => [x.name, x.grams]));
  assert.equal(g['куриное филе'], 500); assert.equal(g['яйцо'], 110); assert.equal(g['молоко'], 200);
  assert.equal(g['сахар'], 90); assert.equal(g['картофель'], 1500); assert.equal(g['чеснок'], 15); assert.equal(g['сметана'], 100);
  assert.ok(r.find(x => x.name === 'соль').toTaste);
  assert.equal(rulesAnalyze('творог 0,1 -200г')[0].grams, 200);       // жирность и тире — не диапазон
  assert.equal(rulesAnalyze('Помидоры 2-3 шт')[0].pcs, 2.5);           // а это диапазон
  assert.equal(rulesAnalyze('Сметана 15% - 100 г')[0].grams, 100);
  assert.equal(rulesAnalyze('Киноа 100 г')[0].product, null);           // не путать с «кинза»
  assert.equal(rulesAnalyze('Огурцов 2 шт')[0].product, 'огурцы');
});

test('калорийность считается той же формулой, что у рецептов сайта (борщ — 295 ккал на порцию)', () => {
  const borsch = DATA.recipes.find(r => r.n === 'Борщ классический');
  const items = borsch.i.map(([n, g, pcs]) => normalizeItem({ name: n, product: n, grams: g, pcs, toTaste: g == null }).item);
  const nut = recipeNutrition(items, borsch.m, borsch.s);
  assert.equal(Math.round(nut.serving), 295);
});

test('ИИ-оценка продукта вне справочника проверяется: БЖУ в пределах, ккал считает сервер', () => {
  const ok = normalizeItem({ name: 'киноа', grams: 100, nut: { p: 14, f: 6, c: 64 } });
  assert.equal(ok.item.source, 'ai'); assert.equal(ok.item.kcal, 4 * 14 + 9 * 6 + 4 * 64);
  assert.ok(normalizeItem({ name: 'киноа', grams: 100, nut: { p: 60, f: 30, c: 64 } }).problems.length);
  assert.ok(normalizeItem({ name: 'киноа', grams: 100 }).problems.length);
  // для продукта из справочника состав берётся только из справочника, даже если клиент прислал другой
  const milk = normalizeItem({ name: 'молоко', product: 'молоко', grams: 100, nut: { p: 0, f: 0, c: 0 } }).item;
  assert.equal(milk.source, 'catalog'); assert.ok(milk.kcal > 40);
});

test('без ключа ИИ работает разбор по правилам', async () => {
  const r = await call(aiFn, 'POST', '', A, { ingredients: 'Говядина 500 г\nЛук репчатый 2 шт\nСоль по вкусу', methods: ['плита'], servings: 4 });
  assert.equal(r.status, 200);
  const d = await r.json();
  assert.equal(d.engine, 'rules'); assert.equal(d.aiConfigured, false); assert.equal(d.items.length, 3); assert.ok(d.nutrition.serving > 0);
  assert.equal((await call(aiFn, 'POST', '', null, { ingredients: 'x' })).status, 401);
  assert.equal((await call(aiFn, 'POST', '', A, { ingredients: '' })).status, 422);
});

test('ИИ-агент: исправляет ответ по замечаниям сервера', async () => {
  process.env.ANTHROPIC_API_KEY = 'test';
  const calls = [];
  const reply = items => ({ ok: true, status: 200, json: async () => ({ content: [{ type: 'tool_use', id: 'tu' + calls.length, name: 'submit_ingredients', input: { items } }] }) });
  const saved = globalThis.fetch;
  globalThis.fetch = async (url, opt) => {
    calls.push(JSON.parse(opt.body));
    if (calls.length === 1) return reply([
      { line: 'Киноа 200 г', name: 'киноа', product: null, grams: 200, to_taste: false, custom_nutrition: null },
      { line: '2 яйца', name: 'яйцо', product: 'яйца', grams: null, pieces: 2, to_taste: false }]);
    return reply([
      { line: 'Киноа 200 г', name: 'киноа', product: null, grams: 200, to_taste: false, custom_nutrition: { protein: 14.1, fat: 6.1, carbs: 64.2 } },
      { line: '2 яйца', name: 'яйцо', product: 'яйцо', grams: 110, pieces: 2, to_taste: false }]);
  };
  try {
    const res = await aiAnalyze('Киноа 200 г\n2 яйца', { budgetMs: 60000 });
    assert.equal(res.steps, 2);
    assert.equal(res.problems.length, 0);
    assert.match(JSON.stringify(calls[1].messages.at(-1).content), /киноа/);       // агенту вернули замечание
    assert.equal(res.items.find(i => i.name === 'киноа').source, 'ai');
    assert.equal(res.items.find(i => i.name === 'яйцо').source, 'catalog');
    const r = await call(aiFn, 'POST', '', B, { ingredients: 'Киноа 200 г\n2 яйца', methods: ['плита'], servings: 2 });
    const d = await r.json();
    assert.equal(d.engine, 'ai');
  } finally { globalThis.fetch = saved; delete process.env.ANTHROPIC_API_KEY; }
});

test('ИИ недоступен — запасной разбор по правилам и предупреждение', async () => {
  process.env.ANTHROPIC_API_KEY = 'test';
  const saved = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: false, status: 529, json: async () => ({ error: { message: 'overloaded' } }) });
  try {
    const d = await (await call(aiFn, 'POST', '', A, { ingredients: 'Говядина 500 г', methods: ['плита'], servings: 2 })).json();
    assert.equal(d.engine, 'rules'); assert.ok(d.warnings.length);
  } finally { globalThis.fetch = saved; delete process.env.ANTHROPIC_API_KEY; }
});

const recipeBody = (over = {}) => ({ name: 'Омлет с сыром', category: 'breakfast', methods: ['плита'], minutes: 15, servings: 2, description: 'Пышный омлет',
  steps: ['Взбей яйца с молоком', 'Жарь под крышкой 5 минут'], public: false, engine: 'rules',
  items: [{ name: 'яйцо', product: 'яйцо', grams: 220, pcs: 4 }, { name: 'молоко', product: 'молоко', grams: 100 }, { name: 'соль', toTaste: true }], ...over });

test('рецепт: сохранение, видимость, права', async () => {
  assert.equal((await call(recipesFn, 'POST', '', null, recipeBody())).status, 401);
  const bad = await call(recipesFn, 'POST', '', A, recipeBody({ name: 'О', items: [] }));
  assert.equal(bad.status, 422);
  const r = await call(recipesFn, 'POST', '', A, recipeBody());
  assert.equal(r.status, 201);
  const { recipe } = await r.json();
  assert.equal(recipe.userId, A.id); assert.ok(recipe.nut.serving > 100 && recipe.nut.serving < 300);
  const pub = (await (await call(recipesFn, 'POST', '', A, recipeBody({ name: 'Общий салат', category: 'salad', methods: ['без нагрева'], public: true }))).json()).recipe;
  assert.equal(pub.nut.heat, false);
  // Б видит только общедоступный, А — оба, без входа — общедоступный
  const ids = async u => (await (await call(recipesFn, 'GET', '', u)).json()).recipes.map(x => x.id);
  assert.deepEqual(await ids(B), [pub.id]); assert.equal((await ids(A)).length, 2); assert.deepEqual(await ids(null), [pub.id]);
  // чужой рецепт менять и удалять нельзя; администратор может удалить общедоступный
  assert.equal((await call(recipesFn, 'PUT', '?id=' + recipe.id, B, recipeBody())).status, 403);
  assert.equal((await call(recipesFn, 'DELETE', '?id=' + recipe.id, B)).status, 403);
  assert.equal((await call(recipesFn, 'DELETE', '?id=' + recipe.id, ADMIN)).status, 403);
  const upd = await call(recipesFn, 'PUT', '?id=' + recipe.id, A, recipeBody({ servings: 4 }));
  assert.equal(upd.status, 200); assert.equal((await upd.json()).recipe.s, 4);
  assert.equal((await call(recipesFn, 'DELETE', '?id=' + pub.id, ADMIN)).status, 200);
  assert.equal((await call(recipesFn, 'DELETE', '?id=' + recipe.id, A)).status, 200);
  assert.equal((await ids(A)).length, 0);
});

test('ИИ-агент через OpenAI-совместимый API (YandexGPT и др.): заголовок каталога и ответ без принудительного вызова', async () => {
  Object.assign(process.env, { AI_API_KEY: 'k', AI_BASE_URL: 'https://ai.example/v1/', AI_MODEL: 'gpt://folder/yandexgpt/latest', AI_PROJECT: 'folder' });
  const seen = [];
  const saved = globalThis.fetch;
  globalThis.fetch = async (url, opt) => {
    const body = JSON.parse(opt.body); seen.push({ url, headers: opt.headers, body });
    if (body.tool_choice !== 'auto') return { ok: false, status: 400, json: async () => ({ error: { message: 'tool_choice not supported' } }) };
    return { ok: true, status: 200, json: async () => ({ choices: [{ message: { role: 'assistant', content: '```json\n' + JSON.stringify({ items: [
      { line: 'Гречка 200 г', name: 'гречка', product: 'гречка', grams: 200, to_taste: false }] }) + '\n```' } }] }) };
  };
  try {
    const res = await aiAnalyze('Гречка 200 г', { budgetMs: 60000 });
    assert.equal(seen[0].url, 'https://ai.example/v1/chat/completions');
    assert.equal(seen[0].headers['OpenAI-Project'], 'folder');
    assert.equal(seen[0].headers.authorization, 'Bearer k');
    assert.equal(seen.length, 2);
    assert.equal(res.items[0].source, 'catalog'); assert.equal(res.items[0].grams, 200);
  } finally { globalThis.fetch = saved; for (const k of ['AI_API_KEY', 'AI_BASE_URL', 'AI_MODEL', 'AI_PROJECT']) delete process.env[k]; }
});

test('ИИ-агент: сервис без поддержки инструментов — ответ JSON-текстом (третий режим)', async () => {
  Object.assign(process.env, { AI_API_KEY: 'k', AI_BASE_URL: 'https://ai.example/v1', AI_MODEL: 'gpt://folder/yandexgpt/latest' });
  const seen = [], saved = globalThis.fetch;
  globalThis.fetch = async (url, opt) => {
    const body = JSON.parse(opt.body); seen.push(body);
    if (body.tools) return { ok: false, status: 400, json: async () => ({ error: { message: 'tools: unsupported schema' } }) };
    return { ok: true, status: 200, json: async () => ({ choices: [{ message: { role: 'assistant', content: JSON.stringify({ items: [
      { line: 'Киноа 100 г', name: 'киноа', product: '', grams: 100, pieces: 0, to_taste: false, protein: 14.1, fat: 6.1, carbs: 57.2 },
      { line: 'Соль по вкусу', name: 'соль', product: '', grams: 0, pieces: 0, to_taste: true }] }) } }] }) };
  };
  try {
    const res = await aiAnalyze('Киноа 100 г\nСоль по вкусу', { budgetMs: 60000 });
    assert.equal(seen.length, 3); assert.ok(!seen[2].tools); assert.match(seen[2].messages[0].content, /ТОЛЬКО JSON/);
    assert.equal(res.problems.length, 0);
    const k = res.items.find(i => i.name === 'киноа'); assert.equal(k.source, 'ai'); assert.equal(k.kcal, Math.round((4 * 14.1 + 9 * 6.1 + 4 * 57.2) * 10) / 10);
    assert.equal(res.items.find(i => i.name === 'соль').source, 'pantry');
  } finally { globalThis.fetch = saved; for (const k of ['AI_API_KEY', 'AI_BASE_URL', 'AI_MODEL']) delete process.env[k]; }
});

test('ИИ-агент: для Yandex Cloud ключ передаётся как «Api-Key», пробелы по краям убираются', async () => {
  Object.assign(process.env, { AI_API_KEY: '  AQVNsecret \n', AI_BASE_URL: ' https://ai.api.cloud.yandex.net/v1 ', AI_MODEL: 'gpt://b1/yandexgpt/latest', AI_PROJECT: 'b1' });
  let h, u; const saved = globalThis.fetch;
  globalThis.fetch = async (url, opt) => { h = opt.headers; u = url; return { ok: true, status: 200, json: async () => ({ choices: [{ message: { tool_calls: [{ id: 'c', function: { name: 'submit_ingredients', arguments: JSON.stringify({ items: [{ line: 'Гречка 200 г', name: 'гречка', product: 'гречка', grams: 200, to_taste: false }] }) } }] } }] }) }; };
  try {
    await aiAnalyze('Гречка 200 г', { budgetMs: 60000 });
    assert.equal(u, 'https://ai.api.cloud.yandex.net/v1/chat/completions');
    assert.equal(h.authorization, 'Api-Key AQVNsecret'); assert.equal(h['x-folder-id'], 'b1');
  } finally { globalThis.fetch = saved; for (const k of ['AI_API_KEY', 'AI_BASE_URL', 'AI_MODEL', 'AI_PROJECT']) delete process.env[k]; }
});
