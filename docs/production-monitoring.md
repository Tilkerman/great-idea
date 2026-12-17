# Мониторинг продакшена (только владелец)

GitHub Actions каждые **10 минут** гоняет `scripts/monitor-production.mjs`: лендинг, PWA, актуальность gh-pages, API, прокси `tili.su/v1`, двойной вход, round-trip sync календаря и Lumi, **VAPID/push**.

Оповещения **только владельцу** (почта Unisender и опционально Telegram). Обычным пользователям письма не уходят.

Инцидент открывается после **двух подряд** ошибок (~20 минут), чтобы единичный сбой деплоя не будил ночью.

## Один раз настроить секреты

На машине с `gh` и SSH на API (HOSTKEY, `/opt/tili`):

```bash
export TILI_MONITOR_SSH='ваш_ssh_хост'   # например root@191.101.223.146
export TILI_MONITOR_OWNER='ваш@email.ru'   # куда слать алерты
# опционально для Telegram:
# export TILI_MONITOR_TELEGRAM_BOT_TOKEN='…'
# export TILI_MONITOR_TELEGRAM_CHAT_ID='…'

cd "/Users/macbookair/Работа/список\\кalендарь"
./scripts/configure-production-monitor.sh
```

Скрипт создаёт/обновляет тестовый аккаунт `tili-monitor@probe.invalid` в Postgres и кладёт в GitHub Secrets:

- `TILI_MONITOR_PASSWORD`
- `TILI_MONITOR_OWNER`
- `TILI_MONITOR_SENDER`
- `TILI_MONITOR_MAIL_KEY`
- при необходимости `TILI_MONITOR_TELEGRAM_*`

Проверка вручную:

```bash
gh workflow run "TiLi production monitor" --repo Tilkerman/great-idea -f test_mail=true
```

Сухой прогон без писем:

```bash
gh workflow run "TiLi production monitor" --repo Tilkerman/great-idea -f dry_run=true
```

## Ручная страница

https://tili.su/status.html — быстрые ping’и из браузера (без sync probe и без писем).

## Пока секреты не заданы

Workflow будет падать на шаге «Не настроено: TILI_MONITOR_PASSWORD» — это ожидаемо до `configure-production-monitor.sh`.