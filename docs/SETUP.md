# Настройка: от нуля до работающего календаря на телефоне

## Шаг 1. Репозитории

1. **Репозиторий с кодом** (например `paycalendar-app`) — может быть публичным,
   в нём нет данных (`.gitignore` исключает `data/payments.json`, `.xlsm`, токены).
2. **Приватный репозиторий с данными** (например `paycalendar-data`) —
   обязательно **Private**. Данные будут лежать одним файлом `payments.json`.

## Шаг 2. Токен (Fine-grained PAT)

1. GitHub → Settings → Developer settings → **Fine-grained personal access tokens** → Generate new token.
2. Repository access: **Only select repositories** → выберите `paycalendar-data`.
3. Permissions → Repository permissions → **Contents: Read and write**.
4. Срок: 90 дней или меньше (безопаснее). Скопируйте токен — он показывается один раз.
5. Ничего никому не пересылайте: токен вводится только в браузере, в приложении.

## Шаг 3. Запуск приложения

Вариант А — GitHub Pages (доступ из любого места):

1. Загрузите код в `paycalendar-app` (см. шаг «Публикация кода» ниже).
2. Settings → Pages → Source: Deploy from a branch → `main` / `(root)` → Save.
3. Через 1–2 минуты приложение доступно по
   `https://<ваш-логин>.github.io/paycalendar-app/`.

Вариант Б — локально (для начала): откройте `index.html` двойным кликом —
всё работает без GitHub, данные в localStorage.

## Шаг 4. Первое подключение данных

1. В приложении раскройте «Настройки синхронизации».
2. Заполните: owner (ваш логин), `paycalendar-data`, файл `payments.json`,
   токен. Нажмите «⬇ Загрузить из GitHub».
   - Если файла ещё нет — импортируйте JSON (кнопка «Импорт JSON», доступен
     ваш старый `ПлатежныйКалендарь_Лист3.json`), затем «⬆ Сохранить в GitHub».
3. Поставьте галочку «Сохранять автоматически».

## Шаг 5. Телефон

Откройте тот же адрес Pages, один раз введите те же настройки синхронизации
и нажмите «Загрузить». Дальше — обычное использование: правки сохраняются
в localStorage сразу и в GitHub автоматически.

Пароль/токен никогда не разносится по устройствам автоматически — так и задумано.

## Публикация кода

```bash
cd ZeroAI-Project/PayCalendar
git init
git add .gitignore README.md index.html css js data/README.md data/seed.csv docs
git commit -m "Платёжный календарь: первая версия"
git remote add origin https://github.com/<логин>/paycalendar-app.git
git push -u origin main
```

(`git init` при необходимости смените ветку на main: `git branch -M main`.)

## Что делать при смене токена / устройства

Сгенерируйте новый токен, введите его в настройках синхронизации на каждом
устройстве. Старый токен отзовите (GitHub → список токенов → Delete).
