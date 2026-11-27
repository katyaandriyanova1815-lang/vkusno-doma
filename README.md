# Вкусно дома

Рецепты с точной калорийностью, подбор блюд по продуктам, дневник калорий, корзина с оформлением заказа, личная статистика и аналитика для администратора. Полное описание проекта — в [PROJECT_PROMPT.md](PROJECT_PROMPT.md).

## Размещение на Netlify

1. Репозиторий подключён к Netlify; сборка задана в `netlify.toml` (`python3 build.py && cp index.html public/index.html`, функции из `netlify/functions`). Зависимость `@netlify/blobs` Netlify ставит сам по `package.json`.
2. В **Site configuration → Environment variables** задайте:
   - `SESSION_SECRET` — случайная строка от 32 символов (обязательно, иначе вход и заказы не работают);
   - `GOOGLE_CLIENT_ID` — тот же Client ID, что в `CONFIG.googleClientId` в `src/app.html`;
   - `TELEGRAM_BOT_TOKEN` — токен бота `@Delicious_At_Home_bot`;
   - `ADMIN_EMAILS` — почты Google администраторов через запятую;
   - `ADMIN_IDS` — по желанию, id администраторов через запятую (`g<номер Google>` или `t<номер Telegram>`), например для входа через Telegram.
3. После изменения переменных запустите **Deploys → Trigger deploy**.
4. База данных — Netlify Blobs, включается автоматически, ключи не нужны. Данные видны в **Netlify → Blobs** (хранилища `users` и `orders`).

## Локальная проверка

```bash
python3 build.py && cp index.html public/index.html
npm test                                                        # 10 серверных тестов
SESSION_SECRET=dev ADMIN_IDS=g-admin node tools/dev-server.mjs  # http://localhost:8888, данные в .local-db
python3 tests/ui_test.py                                        # 40 проверок интерфейса (нужен Playwright)
```

Правки делаются в `src/` и `netlify/`; `index.html` и `public/index.html` пересобираются командой `build.py`.
