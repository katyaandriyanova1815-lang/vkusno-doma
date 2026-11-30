// Рецепты пользователей: разбор строк ингредиентов, сопоставление со справочником, проверка и расчёт калорийности.
// Без ввода-вывода, покрыто тестами tests/recipes.test.mjs.
// Калорийность всегда считает сервер по формуле МУ 4287-86 / ТР ТС 022/2011: 4·Б + 9·Ж + 4·У (+ 3·органические кислоты),
// с потерями при тепловой обработке (белки 6 %, жиры 12 %, углеводы 9 %) — как у рецептов сайта.
import catalog from './catalog.mjs';

const N = catalog.nutrition;            // состав продуктов справочника на 100 г
const norm0 = s => String(s || '').toLowerCase().replace(/ё/g, 'е').trim();
const BYNORM = new Map(Object.keys(N).map(n => [norm0(n), n]));           // «свекла» → «свёкла»
const PANTRY = new Map(catalog.pantry.map(n => [norm0(n), n]));          // специи и приправы «по вкусу»
export const CATS = catalog.cats, METHODS = catalog.methods;
export const LOSS = { p: 0.06, f: 0.12, c: 0.09 };
export const energy = (x, k = 1) => (4 * x.p + 9 * x.f + 4 * x.c + 3 * (x.oa || 0)) * k;
const r1 = n => Math.round(n * 10) / 10;
const norm = s => String(s || '').toLowerCase().replace(/ё/g, 'е').trim();

// ---------- Разбор строки ----------
// Средние массы бытовых мер (г): стакан 200 мл; столовая ложка 15 г, чайная 5 г; для муки, сахара и масла — свои.
const SPOON = { 'мука': [25, 8], 'сахар': [20, 7], 'масло подсолнечное': [17, 5], 'оливковое масло': [17, 5], 'сметана': [20, 7], 'мед': [30, 10], 'соль': [25, 7] };
const CUP = { 'мука': 130, 'сахар': 180, 'рис': 180, 'гречка': 165, 'овсяные хлопья': 90 };
const QTY = /(\d+(?:\.\d+)?)(?:(?:[-–]|\s[-–]\s)(\d+(?:\.\d+)?))?\s*(кг|килограмм[а-я]*|г|гр|грамм[а-я]*|мл|миллилитр[а-я]*|л|литр[а-я]*|шт\.?|штук[а-я]*|ст\.?\s*л\.?|столов[а-я]*\s+ложк[а-я]*|ч\.?\s*л\.?|чайн[а-я]*\s+ложк[а-я]*|стакан[а-я]*|зубч[а-я]*|пуч[а-я]*)?(?![а-яa-z])/;
const TASTE = /по вкусу|щепотк|для подачи|для жарки|для смазывания|по желанию|на кончике ножа/;

export function parseLine(line) {
  let s = norm(line)
    .replace(/^[\s\-–—•*·]+/, '')
    .replace(/½/g, '0.5').replace(/¼/g, '0.25').replace(/¾/g, '0.75')
    .replace(/(\d+)\s*\/\s*(\d+)/g, (_, a, b) => String(+a / +b))
    .replace(/(\d),(\d)/g, '$1.$2')
    .replace(/\d+(?:\.\d+)?\s*%/g, ' ');                       // жирность «15%» — не количество
  if (/^\d+[.)]\s+\D/.test(s) && /\d/.test(s.replace(/^\d+[.)]/, ''))) s = s.replace(/^\d+[.)]\s+/, ''); // нумерация списка
  const toTaste = TASTE.test(s);
  // Если чисел несколько («творог 0,1 - 200 г»), берём последнее, у которого есть единица измерения.
  const all = [...s.matchAll(new RegExp(QTY.source, 'g'))];
  const m = all.filter(x => x[3]).pop() || all[0] || null;
  let qty = null, unit = null, text = s;
  if (m) {
    qty = m[2] ? (+m[1] + +m[2]) / 2 : +m[1];
    const u = m[3] || '';
    unit = /^кг|^килограмм/.test(u) ? 'кг' : /^мл|^миллилитр/.test(u) ? 'мл' : /^л$|^литр/.test(u) ? 'л' : /^г$|^гр$|^грамм/.test(u) ? 'г'
      : /^шт|^штук/.test(u) ? 'шт' : /^стакан/.test(u) ? 'стакан' : /^ст|^столов/.test(u) ? 'ст.л.' : /^ч|^чайн/.test(u) ? 'ч.л.'
      : /^зубч/.test(u) ? 'зубчик' : /^пуч/.test(u) ? 'пучок' : 'шт';
    text = (s.slice(0, m.index) + ' ' + s.slice(m.index + m[0].length));
  } else {
    const u = s.match(/(?:^|\s)(стакан[а-я]*|пуч[а-я]*|ст\.?\s*л\.?|ч\.?\s*л\.?|зубч[а-я]*)(?![а-я])/);
    if (u) { qty = 1; unit = /^стакан/.test(u[1]) ? 'стакан' : /^пуч/.test(u[1]) ? 'пучок' : /^ст/.test(u[1]) ? 'ст.л.' : /^ч/.test(u[1]) ? 'ч.л.' : 'зубчик'; text = s.replace(u[0], ' '); }
  }
  text = text.replace(TASTE, ' ').replace(/\([^)]*\)/g, ' ').replace(/[,.;:!—–\-]+/g, ' ').replace(/\s+/g, ' ').trim();
  return { line: String(line).trim(), text, qty, unit, toTaste };
}

// ---------- Сопоставление со справочником ----------
const words = s => norm(s).split(/[^а-яa-z]+/).filter(w => w.length >= 3);
function wordMatch(a, b) {
  let cp = 0; while (cp < a.length && cp < b.length && a[cp] === b[cp]) cp++;
  const m = Math.min(a.length, b.length);
  return cp >= 3 && cp >= m - 2 && (m <= 4 || cp >= 4); // «яйца»≈«яйцо», «огурцов»≈«огурец», но «киноа»≠«кинза»
}
const PHRASES = [];
for (const [name, x] of Object.entries(N)) for (const ph of [name, ...(x.a || [])]) PHRASES.push({ name, ph: norm(ph), w: words(ph) });
for (const name of PANTRY.values()) if (!N[name]) PHRASES.push({ name, ph: norm(name), w: words(name), pantry: true });

export function matchProduct(text) {
  const t = norm(text), tw = words(t);
  if (!tw.length) return null;
  let best = null;
  for (const p of PHRASES) {
    if (!p.w.length) continue;
    let score;
    if (t === p.ph) score = 1000;
    else if (p.w.every(w => tw.some(x => wordMatch(x, w)))) score = p.ph.length + (t.includes(p.ph) ? 50 : 0);
    else continue;
    if (!best || score > best.score) best = { ...p, score };
  }
  return best ? { name: best.name, pantry: !!best.pantry } : null;
}

export function toGrams(name, qty, unit) {
  if (qty == null) return { grams: null, pcs: null };
  const w = N[name] && N[name].w;
  switch (unit) {
    case 'кг': case 'л': return { grams: qty * 1000, pcs: null };
    case 'г': case 'мл': return { grams: qty, pcs: null };
    case 'стакан': return { grams: qty * (CUP[name] || 200), pcs: null };
    case 'ст.л.': return { grams: qty * ((SPOON[name] || [15])[0]), pcs: null };
    case 'ч.л.': return { grams: qty * ((SPOON[name] || [15, 5])[1]), pcs: null };
    case 'зубчик': return { grams: qty * (w || 5), pcs: null };
    case 'пучок': return { grams: qty * 30, pcs: null };
    default: return w ? { grams: qty * w, pcs: qty } : { grams: null, pcs: qty };
  }
}

// Разбор по правилам (работает без ИИ): число + единица + название, поиск по справочнику и синонимам.
export function rulesAnalyze(text) {
  const lines = String(text || '').split(/\n+/).map(s => s.trim()).filter(Boolean).slice(0, 40);
  return lines.map(line => {
    const p = parseLine(line);
    const m = matchProduct(p.text);
    const name = m ? m.name : (p.text || line).slice(0, 60);
    const { grams, pcs } = m ? toGrams(m.name, p.qty, p.unit) : (p.unit && !['шт'].includes(p.unit) ? toGrams('', p.qty, p.unit) : { grams: null, pcs: p.qty });
    return { line, name, product: m && !m.pantry ? m.name : null, grams, pcs, toTaste: p.toTaste || (m && m.pantry && grams == null), nut: null };
  });
}

// ---------- Проверка позиции ----------
// Принимает позицию от клиента или от ИИ и возвращает нормализованную. Состав продуктов справочника берётся только из справочника.
export function normalizeItem(it) {
  const problems = [];
  const raw = it && typeof it === 'object' ? it : {};
  let product = typeof raw.product === 'string' && N[raw.product] ? raw.product : null;
  let name = typeof raw.name === 'string' ? raw.name.trim().slice(0, 60) : '';
  if (!product && BYNORM.has(norm(name))) product = BYNORM.get(norm(name));
  if (!product && typeof raw.product === 'string' && BYNORM.has(norm(raw.product))) product = BYNORM.get(norm(raw.product));
  if (!product && typeof raw.product === 'string' && raw.product.trim()) { const m = matchProduct(raw.product); if (m && !m.pantry) product = m.name; }
  if (product) name = product;
  if (!name) return { item: null, problems: ['У ингредиента нет названия'] };
  const line = typeof raw.line === 'string' ? raw.line.trim().slice(0, 120) : name;
  const pantry = !product && PANTRY.has(norm(name));
  if (pantry) name = PANTRY.get(norm(name));
  let grams = raw.grams == null || raw.grams === '' ? null : Number(raw.grams);
  let pcs = raw.pcs == null || raw.pcs === '' ? null : Number(raw.pcs);
  if (pcs != null && !(Number.isFinite(pcs) && pcs > 0 && pcs <= 100)) { problems.push(`«${name}»: неверное число штук`); pcs = null; }
  if (grams == null && pcs != null && product && N[product].w) grams = pcs * N[product].w;
  if (grams != null && !(Number.isFinite(grams) && grams > 0 && grams <= 20000)) { problems.push(`«${name}»: масса должна быть от 1 г до 20 кг`); grams = null; }
  const toTaste = !!raw.toTaste && grams == null;
  if (!toTaste && grams == null) problems.push(`«${name}»: укажите количество в граммах, миллилитрах или штуках`);
  let nut = null, source;
  if (product) { const x = N[product]; nut = { p: x.p, f: x.f, c: x.c, oa: x.oa || 0 }; source = 'catalog'; }
  else if (pantry) { nut = { p: 0, f: 0, c: 0, oa: 0 }; source = 'pantry'; }
  else if (raw.nut && typeof raw.nut === 'object') {
    const v = ['p', 'f', 'c'].map(k => Number(raw.nut[k]));
    if (v.every(x => Number.isFinite(x) && x >= 0 && x <= 100) && v[0] + v[1] + v[2] <= 100.5) { nut = { p: r1(v[0]), f: r1(v[1]), c: r1(v[2]), oa: 0 }; source = 'ai'; }
    else problems.push(`«${name}»: недопустимые белки, жиры, углеводы (на 100 г каждое от 0 до 100, в сумме не больше 100)`);
  }
  if (!nut) { source = 'none'; if (!toTaste) problems.push(`«${name}»: продукта нет в справочнике — нужен расчёт ИИ или замена на продукт из справочника`); }
  const item = { line, name, product, grams: grams == null ? null : r1(grams), pcs: pcs == null ? null : Math.round(pcs * 10) / 10, toTaste, source, nut,
    kcal: grams && nut ? r1(energy(nut, grams / 100)) : 0 };
  if (typeof raw.note === 'string' && raw.note.trim()) item.note = raw.note.trim().slice(0, 160);
  return { item, problems };
}

// Калорийность блюда — та же формула, что у рецептов сайта (функция nutrition в src/app.html).
export function recipeNutrition(items, methods, servings) {
  let p = 0, f = 0, c = 0, oa = 0, w = 0;
  for (const it of items) { if (!it.grams || !it.nut) continue; const k = it.grams / 100; p += it.nut.p * k; f += it.nut.f * k; c += it.nut.c * k; oa += (it.nut.oa || 0) * k; w += it.grams; }
  const heat = (methods || []).some(m => m !== 'без нагрева');
  const raw = { p, f, c, k: energy({ p, f, c, oa }) };
  if (heat) { p *= 1 - LOSS.p; f *= 1 - LOSS.f; c *= 1 - LOSS.c; }
  const k = energy({ p, f, c, oa }), s = Math.max(1, servings || 1);
  return { k: r1(k), p: r1(p), f: r1(f), c: r1(c), w: r1(w), heat, raw: { p: r1(raw.p), f: r1(raw.f), c: r1(raw.c), k: r1(raw.k) },
    serving: r1(k / s), per100: w ? r1(k * 100 / w) : 0 };
}

// ---------- Рецепт целиком ----------
const str = (v, min, max) => { const s = typeof v === 'string' ? v.trim() : ''; return s.length >= min && s.length <= max ? s : null; };
export function buildRecipe(body, user, now = new Date(), prev = null) {
  const errors = [];
  if (!body || typeof body !== 'object') return { errors: ['Пустой запрос'] };
  const n = str(body.name, 3, 80); if (!n) errors.push('Название: от 3 до 80 символов');
  const c = Object.keys(CATS).includes(body.category) ? body.category : null; if (!c) errors.push('Выберите категорию');
  const m = Array.isArray(body.methods) ? [...new Set(body.methods.filter(x => METHODS.includes(x)))] : [];
  if (!m.length) errors.push('Выберите хотя бы один способ приготовления');
  const t = Number(body.minutes); if (!Number.isInteger(t) || t < 1 || t > 1440) errors.push('Время: целое число минут от 1 до 1440');
  const s = Number(body.servings); if (!Number.isInteger(s) || s < 1 || s > 50) errors.push('Порций: от 1 до 50');
  const d = typeof body.description === 'string' ? body.description.trim().slice(0, 300) : '';
  const st = (Array.isArray(body.steps) ? body.steps : []).map(x => typeof x === 'string' ? x.trim() : '').filter(Boolean);
  if (!st.length) errors.push('Добавьте хотя бы один шаг приготовления');
  if (st.length > 30 || st.some(x => x.length > 600)) errors.push('Шагов не больше 30, каждый не длиннее 600 символов');
  const rawItems = Array.isArray(body.items) ? body.items : [];
  if (!rawItems.length) errors.push('Добавьте ингредиенты и нажмите «Рассчитать калорийность»');
  if (rawItems.length > 40) errors.push('Ингредиентов не больше 40');
  const items = [];
  for (const it of rawItems.slice(0, 40)) { const r = normalizeItem(it); errors.push(...r.problems); if (r.item) items.push(r.item); }
  if (items.length && !items.some(i => i.grams)) errors.push('Укажите массу хотя бы одного ингредиента');
  if (errors.length) return { errors: [...new Set(errors)] };
  const nut = recipeNutrition(items, m, s);
  return { recipe: {
    id: prev ? prev.id : now.getTime().toString(36) + Math.random().toString(36).slice(2, 8),
    userId: prev ? prev.userId : user.id, userName: prev ? prev.userName : String(user.name || '').slice(0, 80),
    createdAt: prev ? prev.createdAt : now.toISOString(), ...(prev ? { updatedAt: now.toISOString() } : {}),
    public: !!body.public, n, c, m, t, s, d, st,
    i: items.map(x => [x.name, x.grams, x.pcs, x.source === 'catalog' ? null : x.nut, x.source]),
    src: items.map(x => x.line), nut,
    engine: ['ai', 'rules'].includes(body.engine) ? body.engine : 'rules'
  } };
}
