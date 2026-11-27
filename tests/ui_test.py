"""Проверка интерфейса в браузере: корзина, копирование, заказ, статистика, права доступа, адаптивность.
Запуск: сначала  SESSION_SECRET=dev ADMIN_IDS=g-admin node tools/dev-server.mjs, затем  python3 tests/ui_test.py
"""
import json, subprocess, sys, os
from playwright.sync_api import sync_playwright

BASE = os.environ.get('BASE', 'http://localhost:8888')
SHOTS = os.environ.get('SHOTS', '/tmp/vd-shots')
os.makedirs(SHOTS, exist_ok=True)
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
admin_token = subprocess.check_output(['node', '-e', "process.env.SESSION_SECRET='dev';const s=require('./netlify/lib/session.js');process.stdout.write(s.sign({id:'g-admin',name:'Админ',provider:'Google',email:'a@example.com'}))"], cwd=ROOT).decode()
results, errors = [], []

def check(name, cond, detail=''):
    results.append((name, bool(cond), detail)); print(('OK  ' if cond else 'FAIL') + ' ' + name + (' — ' + str(detail) if detail and not cond else ''))

def watch(page):
    def on_console(m):
        if m.type == 'error' and 'net::ERR' not in m.text and 'Failed to load resource' not in m.text:
            errors.append(m.text)
    page.on('console', on_console)
    page.on('pageerror', lambda e: errors.append('pageerror: ' + str(e)))

def no_hscroll(page):
    return page.evaluate('document.documentElement.scrollWidth <= window.innerWidth + 1')

with sync_playwright() as p:
    b = p.chromium.launch()
    ctx = b.new_context(viewport={'width': 1280, 'height': 900}, permissions=['clipboard-read', 'clipboard-write'])
    page = ctx.new_page(); watch(page)
    # Блокируем внешние ресурсы (в тестовой среде нет интернета)
    page.route('**/*', lambda r: r.continue_() if r.request.url.startswith(BASE) else r.abort())
    page.goto(BASE + '/#recipes'); page.wait_for_selector('.card, .r-card, #v-recipes')

    # Заказ без входа требует авторизации
    page.goto(BASE + '/#recipe-1'); page.click('#toCart')
    page.goto(BASE + '/#cart'); page.fill('#addr', 'Казань, ул. Баумана, 1'); page.click('#orderBtn')
    check('без входа заказ не оформляется и открывается вход', page.is_visible('#authDlg') and page.is_visible('#orderDone .msg.err'))
    page.keyboard.press('Escape')

    # Гостевой вход через сервер
    page.click('#loginBtn'); page.fill('#guestName', 'Катя'); page.click('#guestForm button')
    page.wait_for_load_state('load'); page.wait_for_timeout(400)
    sess = page.evaluate("JSON.parse(localStorage.getItem('vd_session'))")
    check('гостевой вход выдаёт серверный токен', sess and sess.get('token'))

    # Корзина: добавление из рецепта, количество, единицы, удаление
    page.goto(BASE + '/#recipe-1'); page.click('#toCart'); page.goto(BASE + '/#cart'); page.wait_for_selector('.qty')
    n0 = page.locator('.rows li.ci').count()
    check('ингредиенты рецепта в корзине', n0 > 0, n0)
    first = page.locator('[data-qin]').first; q0 = float(first.input_value())
    page.locator('[data-inc]').first.click(); q1 = float(page.locator('[data-qin]').first.input_value())
    check('кнопка «+» увеличивает количество', q1 > q0, (q0, q1))
    page.locator('[data-dec]').first.click(); q2 = float(page.locator('[data-qin]').first.input_value())
    check('кнопка «−» уменьшает количество', q2 < q1, (q1, q2))
    page.locator('[data-qin]').first.fill('777'); page.locator('[data-qin]').first.press('Enter'); page.locator('[data-qin]').first.blur()
    check('ручной ввод количества', page.locator('[data-qin]').first.input_value() == '777')
    cost_before = page.inner_text('#cartCost .big-sum')
    page.locator('[data-rmc]').last.click()
    check('удаление позиции', page.locator('.rows li.ci').count() == n0 - 1)
    check('сумма пересчитывается', page.inner_text('#cartCost .big-sum') != cost_before or n0 == 1)
    # Добавление из справочника в штуках
    page.fill('#cartIn', 'яйцо'); page.dispatch_event('#cartIn', 'input'); page.select_option('#cartU', 'шт'); page.fill('#cartG', '10'); page.click('#cartForm button[type=submit]')
    eggs = page.evaluate("(()=>{const c=JSON.parse(localStorage.getItem(Object.keys(localStorage).find(k=>k.endsWith('_cart'))));return c.items['яйцо']})()")
    check('добавление из справочника в штуках', eggs and eggs['unit'] == 'шт' and eggs['qty'] >= 10, eggs)
    page.reload(); page.wait_for_selector('.qty')
    check('корзина сохраняется после перезагрузки', page.locator('.rows li.ci').count() == n0)

    # Копирование списка
    page.click('#copyCart'); page.wait_for_timeout(200)
    clip = page.evaluate('navigator.clipboard.readText()')
    lines = clip.split('\n')
    check('формат копирования «Список продуктов:»', lines[0] == 'Список продуктов:' and lines[1].startswith('1. ') and ' — ' in lines[1] and lines[1].endswith('.'), clip[:120])
    check('копирование: уведомление', 'Список продуктов скопирован' in page.inner_text('#toast'))
    check('копирование: яйца в штуках', any('Яйцо — ' in l and 'шт.' in l for l in lines), clip)

    # Валидация и оформление заказа
    page.fill('#addr', 'Кз'); page.click('#orderBtn')
    check('валидация адреса', 'адрес' in page.inner_text('#orderDone').lower())
    page.fill('#addr', 'Казань, ул. Баумана, 1, кв. 5'); page.click('#orderBtn')
    page.wait_for_selector('#orderDone .msg.ok', timeout=5000)
    check('заказ оформлен, уведомление', 'оформлен' in page.inner_text('#toast'))
    check('корзина очищена после заказа', page.locator('#cartBody .empty').count() == 1)
    page.wait_for_selector('#orders .order')
    check('заказ в истории', page.locator('#orders .order').count() == 1)
    page.screenshot(path=f'{SHOTS}/cart-desktop.png', full_page=True)

    # Второй заказ — для динамики
    page.goto(BASE + '/#recipe-2'); page.click('#toCart'); page.goto(BASE + '/#cart'); page.click('#orderBtn'); page.wait_for_selector('#orderDone .msg.ok')

    # Моя статистика
    page.goto(BASE + '/#stats'); page.wait_for_selector('#b-me .kpi')
    kp = page.locator('#b-me .kpi .v').first.inner_text()
    check('моя статистика: 2 заказа', kp.strip() == '2', kp)
    check('моя статистика: графики', page.locator('#c-line-me svg').count() == 1 and page.locator('#c-bar-me svg').count() == 1 and page.locator('#c-donut-me svg').count() == 1)
    page.click('#f-me [data-group="week"]'); page.wait_for_timeout(500)
    check('группировка по неделям', page.locator('#b-me h2').first.inner_text().endswith('по неделям'))
    page.click('#b-me [data-metric="cost"]')
    check('переключение на сумму', page.locator('#b-me [data-metric="cost"][aria-pressed="true"]').count() == 1)
    page.locator('#c-bar-me g').first.hover(); check('подсказка на столбце', page.is_visible('#c-bar-me .viz-tip'))
    page.screenshot(path=f'{SHOTS}/stats-desktop.png', full_page=True)

    # Гость не видит админку
    page.goto(BASE + '/#admin'); page.wait_for_timeout(600)
    check('админка закрыта для пользователя', 'только для администратора' in page.inner_text('#b-admin'))
    me_resp = page.evaluate("fetch('/.netlify/functions/stats?scope=admin',{headers:{Authorization:'Bearer '+JSON.parse(localStorage.getItem('vd_session')).token}}).then(r=>r.status)")
    check('сервер отвечает 403 на общую статистику', me_resp == 403, me_resp)

    # Администратор
    page.evaluate("t => { localStorage.setItem('vd_session', JSON.stringify({user:{id:'g-admin',name:'Админ',provider:'Google',email:'a@example.com'},token:t,verified:true})) }", admin_token)
    page.goto(BASE + '/#admin'); page.reload(); page.wait_for_selector('#b-admin .kpi', timeout=5000)
    vals = page.locator('#b-admin .kpi .v').all_inner_texts()
    check('админ: пользователей 2 (гость + админ)', vals[0].strip() == '2', vals)
    check('админ: заказов всего 2', vals[1].strip() == '2', vals)
    check('админ: таблица рейтинга', page.locator('#b-admin .tbl tbody tr').count() > 0)
    check('админ: круговая диаграмма', page.locator('#c-donut-admin path').count() > 0)
    page.select_option('#b-admin [data-ostatus] >> nth=0', 'delivered'); page.wait_for_timeout(700)
    check('админ: смена статуса', 'Доставлен' in page.inner_text('#toast'))
    page.select_option('#b-admin [data-ostatus] >> nth=0', 'cancelled'); page.wait_for_timeout(900)
    vals = page.locator('#b-admin .kpi .v').all_inner_texts()
    check('отменённый заказ не входит в статистику', vals[1].strip() == '1', vals)
    page.click('#loginBtn'); check('ссылка на аналитику в профиле админа', page.locator('#authBody a[href="#admin"]').count() == 1); page.keyboard.press('Escape')
    page.screenshot(path=f'{SHOTS}/admin-desktop.png', full_page=True)

    # Адаптивность: телефон и планшет
    for w, h, tag in [(390, 844, 'phone'), (820, 1180, 'tablet')]:
        page.set_viewport_size({'width': w, 'height': h})
        for v in ['cart', 'stats', 'admin', 'recipes']:
            page.goto(BASE + '/#' + v); page.wait_for_timeout(700)
            check(f'{tag}: нет горизонтальной прокрутки в #{v}', no_hscroll(page), page.evaluate('[document.documentElement.scrollWidth, innerWidth]'))
            if v in ('admin', 'cart'): page.screenshot(path=f'{SHOTS}/{v}-{tag}.png', full_page=True)
    # Тёмная тема
    page.set_viewport_size({'width': 1280, 'height': 900}); page.goto(BASE + '/#admin'); page.click('#themeBtn'); page.wait_for_timeout(700)
    page.screenshot(path=f'{SHOTS}/admin-dark.png', full_page=True)
    b.close()

check('нет ошибок в консоли', not errors, errors[:5])
fails = [r for r in results if not r[1]]
print(f'\nИтого: {len(results) - len(fails)} из {len(results)} проверок пройдено')
sys.exit(1 if fails else 0)
