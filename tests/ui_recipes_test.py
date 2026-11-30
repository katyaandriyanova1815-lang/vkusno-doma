"""Свои рецепты, расчёт калорийности и мобильная версия.
Запуск: SESSION_SECRET=dev ADMIN_IDS=g-admin node tools/dev-server.mjs (порт 8888)
        и для проверки запасного режима ИИ: ANTHROPIC_API_KEY=fake PORT=8889 ... node tools/dev-server.mjs
        затем python3 tests/ui_recipes_test.py"""
import os, sys, re
from playwright.sync_api import sync_playwright

BASE = os.environ.get('BASE', 'http://localhost:8888')
BASE_AI = os.environ.get('BASE_AI', 'http://localhost:8889')
SHOTS = os.environ.get('SHOTS', '/tmp/vd-shots'); os.makedirs(SHOTS, exist_ok=True)
results, errors = [], []
def check(name, cond, detail=''):
    results.append((name, bool(cond))); print(('OK  ' if cond else 'FAIL') + ' ' + name + ('' if cond or not detail else ' — ' + str(detail)))

INGR = 'Яйца 4 шт\nМолоко 100 мл\nСыр твёрдый 60 г\nСливочное масло 1 ст. л.\nСоль по вкусу'
STEPS = 'Взбей яйца с молоком и солью\nВылей на разогретую сковороду с маслом\nПосыпь сыром и готовь под крышкой 5 минут'

def phone(b, base=BASE):
    ctx = b.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2, is_mobile=True, has_touch=True)
    pg = ctx.new_page()
    pg.on('console', lambda m: m.type == 'error' and 'Failed to load resource' not in m.text and 'net::ERR' not in m.text and errors.append(m.text))
    pg.on('pageerror', lambda e: errors.append(str(e)))
    pg.route('**/*', lambda r: r.continue_() if r.request.url.startswith(base) else r.abort())
    return ctx, pg

def guest(pg, base, name):
    pg.goto(base + '/#recipes'); pg.click('#loginBtn'); pg.fill('#guestName', name); pg.click('#guestForm button')
    pg.wait_for_load_state('load'); pg.wait_for_timeout(400)

def no_hscroll(pg): return pg.evaluate('document.documentElement.scrollWidth <= innerWidth + 1')

with sync_playwright() as p:
    b = p.chromium.launch()
    ctx, pg = phone(b)
    pg.goto(BASE + '/#recipes'); pg.wait_for_selector('.card')
    # ---- мобильная версия
    check('телефон: страница в ширину экрана (meta viewport)', pg.evaluate('innerWidth') == 390, pg.evaluate('innerWidth'))
    check('телефон: нижнее меню видно', pg.is_visible('#tabbar'))
    small = pg.evaluate("""[...document.querySelectorAll('body *')].filter(e=>e.offsetParent&&[...e.childNodes].some(n=>n.nodeType==3&&n.textContent.trim())&&parseFloat(getComputedStyle(e).fontSize)<12).map(e=>e.tagName+'.'+e.className+' '+getComputedStyle(e).fontSize).slice(0,5)""")
    check('телефон: нет текста мельче 12 px', not small, small)
    tabs = pg.evaluate("[...document.querySelectorAll('#tabbar a')].map(a=>Math.round(a.getBoundingClientRect().height))")
    check('телефон: пункты меню не ниже 44 px', min(tabs) >= 44, tabs)
    btns = pg.evaluate("[...document.querySelectorAll('.btn')].filter(e=>e.offsetParent).map(e=>Math.round(e.getBoundingClientRect().height))")
    check('телефон: кнопки не ниже 40 px', min(btns) >= 40, btns)
    check('телефон: шрифт полей ввода 16 px (без увеличения на iPhone)', pg.evaluate("Math.min(...[...document.querySelectorAll('input.field,select.field')].filter(e=>e.offsetParent).map(e=>parseFloat(getComputedStyle(e).fontSize)))") >= 16)
    for h in ['recipes', 'recipe-1', 'pick', 'calories', 'cart', 'stores', 'new-recipe']:
        pg.goto(BASE + '/#' + h); pg.wait_for_timeout(500)
        check(f'телефон: без горизонтальной прокрутки #{h}', no_hscroll(pg), pg.evaluate('[document.documentElement.scrollWidth, innerWidth]'))
    pg.goto(BASE + '/#recipes'); pg.wait_for_timeout(300); pg.screenshot(path=f'{SHOTS}/m-recipes.png')
    pg.goto(BASE + '/#recipe-1'); pg.wait_for_timeout(300); pg.screenshot(path=f'{SHOTS}/m-recipe.png')

    # ---- новый рецепт без входа
    pg.goto(BASE + '/#new-recipe'); pg.wait_for_timeout(300)
    check('без входа форма предлагает войти', 'Войдите, чтобы добавить рецепт' in pg.inner_text('#newBody'))

    # ---- вход и добавление рецепта
    guest(pg, BASE, 'Катя')
    pg.goto(BASE + '/#recipes'); check('кнопка «Добавить свой рецепт»', pg.is_visible('a[href="#new-recipe"]'))
    pg.click('a[href="#new-recipe"]'); pg.wait_for_selector('#newForm')
    pg.fill('#nName', 'Омлет с сыром'); pg.select_option('#nCat', 'breakfast'); pg.fill('#nTime', '15'); pg.fill('#nServ', '2')
    pg.fill('#nIngr', INGR); pg.fill('#nSteps', STEPS)
    pg.click('#nSave'); check('сохранение без расчёта не проходит', 'Рассчитать калорийность' in pg.inner_text('#nMsg'))
    pg.click('#aiBtn'); pg.wait_for_selector('.ai-list li')
    rows = pg.locator('.ai-list li').count()
    check('расчёт: 5 ингредиентов разобрано', rows == 5, rows)
    txt = pg.inner_text('#aiOut')
    check('расчёт: яйца сопоставлены со справочником', 'Яйцо' in txt and 'справочник' in txt, txt[:300])
    check('расчёт: честно указан режим (ИИ не подключён)', 'ИИ не подключён' in txt)
    k1 = pg.inner_text('#nutBox .nut-big')
    check('расчёт: ккал в порции показаны', re.search(r'\d', k1), k1)
    egg = pg.locator('[data-ig]').first; egg.fill('330'); egg.press('Tab'); pg.wait_for_timeout(200)
    k2 = pg.inner_text('#nutBox .nut-big')
    check('правка граммов пересчитывает калорийность', k1 != k2, (k1, k2))
    pg.screenshot(path=f'{SHOTS}/m-new-recipe.png', full_page=True)
    pg.click('#nSave'); pg.wait_for_url(re.compile(r'#recipe-u'), timeout=5000); pg.wait_for_timeout(300)
    check('рецепт сохранён и открыт', 'Омлет с сыром' in pg.inner_text('#v-recipe h1') and 'Ваш рецепт' in pg.inner_text('#v-recipe'))
    serving_page = pg.inner_text('.facts .fact:nth-child(2) b')
    srv = pg.evaluate("fetch('/.netlify/functions/recipes',{headers:{Authorization:'Bearer '+JSON.parse(localStorage.getItem('vd_session')).token}}).then(r=>r.json()).then(d=>d.recipes[0].nut.serving)")
    check('ккал на странице = расчёт сервера', serving_page.replace('\xa0', '') == str(round(srv)), (serving_page, srv))
    check('телефон: страница своего рецепта без прокрутки вбок', no_hscroll(pg))
    pg.screenshot(path=f'{SHOTS}/m-user-recipe.png')
    pg.click('#toCart'); check('свой рецепт добавляется в корзину', 'добавлены в корзину' in pg.inner_text('#toast'))
    url = pg.url
    # изменение
    pg.click('a[href^="#edit-u"]'); pg.wait_for_selector('#newForm')
    check('форма правки заполнена', pg.input_value('#nName') == 'Омлет с сыром' and pg.locator('.ai-list li').count() == 5)
    pg.fill('#nServ', '3'); pg.click('#nSave'); pg.wait_for_url(re.compile(r'#recipe-u')); pg.wait_for_timeout(300)
    check('изменения сохранены', '3' in pg.inner_text('#sOut'))
    # каталог «Мои рецепты»
    pg.goto(BASE + '/#recipes'); pg.click('#mineOnly'); pg.wait_for_timeout(200)
    check('фильтр «Мои рецепты»', pg.locator('#grid .card').count() == 1 and 'ваш рецепт' in pg.inner_text('#grid .card').lower(), (pg.locator('#grid .card').count(), pg.inner_text('#grid')[:200]))
    pg.click('#mineOnly')
    token_a = pg.evaluate("JSON.parse(localStorage.getItem('vd_session')).token")

    # ---- второй пользователь не видит личный рецепт
    ctx2, pg2 = phone(b)
    guest(pg2, BASE, 'Борис')
    pg2.goto(url); pg2.wait_for_timeout(800)
    check('чужой личный рецепт недоступен', 'Рецепт не найден' in pg2.inner_text('#v-recipe'))
    st = pg2.evaluate("u=>fetch('/.netlify/functions/recipes?id='+u,{method:'DELETE',headers:{Authorization:'Bearer '+JSON.parse(localStorage.getItem('vd_session')).token}}).then(r=>r.status)", url.split('recipe-u')[1])
    check('сервер не даёт удалить чужой рецепт (403)', st == 403, st)
    # делаем общедоступным — второй пользователь видит
    pg.goto(url.replace('#recipe-', '#edit-')); pg.wait_for_selector('#newForm'); pg.check('#nPublic'); pg.click('#nSave'); pg.wait_for_url(re.compile(r'#recipe-u')); pg.wait_for_timeout(300)
    pg2.reload(); pg2.goto(url); pg2.wait_for_timeout(900)
    check('общедоступный рецепт виден другим', 'Рецепт пользователя Катя' in pg2.inner_text('#v-recipe'))
    ctx2.close()

    # ---- удаление
    pg.goto(url); pg.wait_for_timeout(300); pg.click('#delRecipe'); pg.click('#delRecipe'); pg.wait_for_timeout(600)
    check('рецепт удалён', 'Рецепт удалён' in pg.inner_text('#toast') and pg.evaluate("location.hash") == '#recipes')
    ctx.close()

    # ---- ИИ подключён, но недоступен: запасной режим с предупреждением
    ctx3, pg3 = phone(b, BASE_AI)
    guest(pg3, BASE_AI, 'Тест')
    pg3.goto(BASE_AI + '/#new-recipe'); pg3.wait_for_selector('#newForm'); pg3.fill('#nIngr', INGR); pg3.click('#aiBtn'); pg3.wait_for_selector('.ai-list li', timeout=15000)
    check('ИИ недоступен — предупреждение и разбор по правилам', 'ИИ сейчас недоступен' in pg3.inner_text('#aiOut'))
    ctx3.close()

    # ---- компьютер
    ctx4 = b.new_context(viewport={'width': 1280, 'height': 900}); pg4 = ctx4.new_page()
    pg4.route('**/*', lambda r: r.continue_() if r.request.url.startswith(BASE) else r.abort())
    pg4.goto(BASE + '/'); pg4.evaluate("t=>localStorage.setItem('vd_session',JSON.stringify({user:{id:'x',name:'Катя',provider:'Гость'},token:t,verified:true}))", token_a)
    guest(pg4, BASE, 'Катя'); pg4.goto(BASE + '/#new-recipe'); pg4.wait_for_selector('#newForm'); pg4.fill('#nIngr', INGR); pg4.click('#aiBtn'); pg4.wait_for_selector('.ai-list li')
    pg4.screenshot(path=f'{SHOTS}/d-new-recipe.png', full_page=True)
    b.close()

check('нет ошибок в консоли', not errors, errors[:4])
fails = [r for r in results if not r[1]]
print(f'\nИтого: {len(results) - len(fails)} из {len(results)} проверок пройдено'); sys.exit(1 if fails else 0)
