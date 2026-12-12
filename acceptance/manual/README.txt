UMarket · объединённая ручная приёмка 08 · запуск Windows CMD

Цель — поднять ручной контур и пройти первую группу M01–M05. Исходный commit
9b95d6addb12b73f90edf6d96d6e71adffc6b935. Сценарии и статусы находятся в
acceptance/MANUAL-08.txt. Все строки изначально NOT RUN.

1. Применение ZIP-патча
Закройте ручные процессы, если повторно разворачиваете патч. Обычный PostgreSQL
и действующий Mailpit автоматизированной приёмки остаются на своих портах.

  cd /d "C:\Users\ШУМ\WORKS\UMarket"
  git status -sb
  git rev-parse HEAD
  git rev-parse origin/main
  tar -tf "..\UMarket-08-Manual-Preparation.zip"
  tar -xf "..\UMarket-08-Manual-Preparation.zip" -C "."
  git status -sb
  node -v
  npm -v

2. Новый кластер PostgreSQL 18
Следующие действия предназначены только для нового каталога данных. Если он уже
создан, сверить его по пути, порту и роли перед повторным запуском.
Роли, каталог и конфигурацию работающего кластера 5432 не перенастраиваем.

  set "UM_MANUAL=C:\Users\ШУМ\WORKS\UMarket-manual-local"
  set "UM_PG=C:\Program Files\PostgreSQL\18\bin"
  netstat -ano -p tcp | findstr /C:":5433 " /C:":3002 " /C:":8027 " /C:":1027 "
  mkdir "%UM_MANUAL%"
  "%UM_PG%\initdb.exe" -D "%UM_MANUAL%\pgdata" -U umarket_manual_admin --auth=scram-sha-256 -W -E UTF8

Запускайте initdb один раз из обычного Windows CMD. Введите отдельный пароль
нового администратора, сохраните его локально. Если netstat показывает LISTENING
на одном из портов, выясните его владельца до запуска.

Откройте блокнотом только файл нового кластера. В нём должны остаться три
показанных разрешающих/отклоняющих правила доступа, именно в таком порядке.
Строки по умолчанию host/local удалите или закомментируйте в этом файле.

  notepad "%UM_MANUAL%\pgdata\pg_hba.conf"

  host jewelry_market_manual jewelry_market_manual 127.0.0.1/32 scram-sha-256
  host all jewelry_market_manual 127.0.0.1/32 reject
  host all umarket_manual_admin 127.0.0.1/32 scram-sha-256

  "%UM_PG%\pg_ctl.exe" -D "%UM_MANUAL%\pgdata" -l "%UM_MANUAL%\postgres.log" -o "-h 127.0.0.1 -p 5433" -w start
  "%UM_PG%\psql.exe" -X -W -v ON_ERROR_STOP=1 -h 127.0.0.1 -p 5433 -U umarket_manual_admin -d postgres

Внутри psql сначала выполнить два SELECT, убедиться в порте 5433, пути
UMarket-manual-local/pgdata, роли umarket_manual_admin и отсутствии ошибок HBA:

  SELECT current_database(), current_user, inet_server_port(), current_setting('data_directory');
  SELECT line_number, error FROM pg_hba_file_rules WHERE error IS NOT NULL;

После сверки, внутри того же psql:

  CREATE ROLE jewelry_market_manual LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  \password jewelry_market_manual
  CREATE DATABASE jewelry_market_manual OWNER jewelry_market_manual;
  REVOKE CONNECT ON DATABASE jewelry_market_manual FROM PUBLIC;
  \q

У нового пароля роли используйте длинный случайный пароль из букв и цифр или
percent-encode специальные символы для значения URL. Храните пароль отдельно.

3. Отдельная почта
В отдельном чистом CMD запустить ручной Mailpit без relay и forwarding.
Не останавливать автоматизированный Mailpit 8026/1026.

  set "UM_MANUAL=C:\Users\ШУМ\WORKS\UMarket-manual-local"
  "C:\Tools\Mailpit\mailpit.exe" --help | findstr /I /C:"--database" /C:"--smtp" /C:"--listen"
  for /f "tokens=1 delims==" %V in ('set MP_ 2^>nul') do @set "%V="
  "C:\Tools\Mailpit\mailpit.exe" --listen 127.0.0.1:8027 --smtp 127.0.0.1:1027 --database "%UM_MANUAL%\mailpit.db"

Открывайте письма только на http://127.0.0.1:8027/. Используйте адреса под
example.test и синтетические телефоны без звонков. Mailpit должен быть доступен
только на loopback. Не добавляйте relay, SMTP forwarding или внешнюю пересылку.

4. Локальная конфигурация
В корне проекта создать исключённый из Git файл .env.manual. Укажите два значения
по шаблону ниже. Вместо CHANGE_ME нужен реальный локальный пароль новой роли.
Ключ можно сгенерировать командой ниже и скопировать только в .env.manual.
Не вставляйте конфигурацию, клиентские пароли, коды и ссылки из писем в чат.

  notepad .env.manual
  node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"

  MANUAL_DATABASE_URL=postgresql://jewelry_market_manual:CHANGE_ME@127.0.0.1:5433/jewelry_market_manual
  MANUAL_AUTH_MASTER_KEY=ВАШЕ_ОТДЕЛЬНОЕ_ЗНАЧЕНИЕ_64_HEX

Для терминала .env.manual и уникальный ключ создаются один раз. Не менять ключ
после seed. В следующем блоке команды выполнять по одной. При ошибке остановиться
и сохранить только безопасную строку ошибки. npm ci нужен, если зависимостей нет
или lock-файл изменился. Оставить существующий acceptance Mailpit включённым
на время снятия исходного и итогового аудита.

  set "NODE_OPTIONS="
  git check-ignore .env.manual
  node --test acceptance\manual\guard.test.mjs
  node acceptance\manual\verify.mjs audit-acceptance before
  npm run css
  npm run check
  node acceptance\manual\run.mjs preflight
  node acceptance\manual\run.mjs migrate
  node acceptance\manual\run.mjs seed
  node acceptance\manual\run.mjs seed
  node acceptance\manual\run.mjs verify

Аудит ожидает два исходных READY, 63 торговых маркера, файлы и отчёт согласованного
прогона. Это команды чтения автоматизированной БД и Mailpit. Рабочий и временный
запуски автоматизированной приёмки должны быть остановлены во время сравнения.
Если before уже существует, используйте его, не перезаписывайте. Дополнительные
снимки для нового окна сверки сохраняются после архивирования старого audit.
Вывод audit содержит фактический счётчик Item. Сохраните локально снимки
конфигурации исходного PostgreSQL (путь и SHA-256 действующего pg_hba.conf).
Перед первым запуском подтвердите наличие актуальных резервных копий существующих
баз. Технический допуск после verify: одна READY-партия, 59 экземпляров, один
черновик, все медиа сверены; X03 появится в M09. Повторный seed показывает тот же
идентификатор. Проверьте соответствие этих значений на своём ПК.

  node acceptance\manual\run.mjs serve

Оставьте отдельный CMD сервера открытым. При штатном завершении используйте
Ctrl+C. В другом CMD или адресной строке:
  curl.exe --fail http://127.0.0.1:3002/api/health
  start "" "http://127.0.0.1:3002/"
  start "" "http://127.0.0.1:8027/"

Логин и пароль конкретного аккаунта по алиасу показываются локально, в
интерактивном терминале, в том числе при запущенном сервере:
  node acceptance\manual\run.mjs credentials CUSTOMER-RESET

REGISTER отсутствует в базе: зарегистрируйте новый manual-register@example.test.
Для ролей используйте OWNER, MANAGER-A/B, STAFF-A/B/C/D. Отдельные профили для
витрины, покупателя, гостя и сотрудников, поскольку порты на одном хосте не
разделяют cookie. Не открывайте автоматизированную или рабочую витрину в этих
профилях. Для M23 введите код из письма в форме привязки на /account/orders.

5. Результат первой группы и повтор
Пройти M01–M05. Для M02 подходят QA-ORDER-01 (NEW) и QA-ORDER-05 (USED с
дефектом). Точные URL/SKU находятся в map baseline в локальном manifest.
Для M03 используйте два других защищённых SKU, удалите корзину/избранное в конце.
По M05 записать отдельно Chromium/эмуляцию и каждое реальное устройство. Для
телефона действуют условия из инженерного плана. Не открывать LAN-порт без
отдельного согласования. После группы сверить остатки, историю и Mailpit.
Записать результаты в локальный TXT по форме в MANUAL-08.txt.
Основной отчёт не должен содержать пароли, токены или содержимое писем.

Расходуемые X01–X24 и запасы R01–R06 находятся в map scenarios. Если шести
запасных не хватает, остановить ручной сервер и создать новую партию:
  node acceptance\manual\run.mjs retest
Команда добавляет 6 новых экземпляров, старые записи сохраняются. Частичная
основная партия после ошибки блокирует запуск до восстановления пары
БД/медиа. Перед повтором сохранить её журнал, не очищать старые данные вручную.
Фактические статусы и проверки M01–M05 нужны до перехода к M06–M10.

6. Снимки, проверка восстановления, окончание
После базовой подготовки и между группами: остановить ручной Node и ручной
Mailpit штатно, оставить ручной PostgreSQL 5433 включённым. Сохранить соответствующие
БД и файлы. Под каждый снимок новый каталог. Пример для точки M00:

  mkdir "%UM_MANUAL%\backup-M00"
  "%UM_PG%\pg_dump.exe" -W -h 127.0.0.1 -p 5433 -U jewelry_market_manual -d jewelry_market_manual -Fc -f "%UM_MANUAL%\backup-M00\manual.dump"
  "%UM_PG%\pg_restore.exe" -l "%UM_MANUAL%\backup-M00\manual.dump" > "%UM_MANUAL%\backup-M00\manual-toc.txt"
  robocopy "%UM_MANUAL%\data" "%UM_MANUAL%\backup-M00\data" /E /XJ
  copy "%UM_MANUAL%\mailpit.db" "%UM_MANUAL%\backup-M00\mailpit.db"
  certutil -hashfile "%UM_MANUAL%\backup-M00\manual.dump" SHA256

Для robocopy результат 0–7 изучить по журналу, 8 и выше — ошибка. Хеши медиа
перепроверяются командой verify-restore. Сохранять ключ отдельно. Тест
восстановления проходит на 5434 из нового pgdata-restore с теми же тремя HBA
строками и теми же именами/паролем прикладной роли и БД. Проверить идентичность
административным SELECT, создать пустую БД как в шаге 2, указав порт 5434.
Команды для теста, только при уже инициализированном 5434 и пустой БД:

  "%UM_PG%\pg_restore.exe" -W -h 127.0.0.1 -p 5434 -U jewelry_market_manual -d jewelry_market_manual --exit-on-error --single-transaction "%UM_MANUAL%\backup-M00\manual.dump"
  robocopy "%UM_MANUAL%\backup-M00\data" "%UM_MANUAL%\restore-data" /E /XJ
  node acceptance\manual\run.mjs verify-restore

Копию Mailpit проверяют на отдельном loopback-порту без relay/forwarding, передав
отдельную копию файла; автоматизированный 8026/1026 сохраняется. Кластер 5434
используется командой verify-restore только на чтение. Перенос в 5433 при
реальной аварии требует пересборки пары на пустом экземпляре вручную, после
фиксации текущего снимка. Предыдущий каталог сохраняется для диагностики.
При завершении сверяем электронную почту, файлы и историю acceptance:

  node acceptance\manual\verify.mjs audit-acceptance after

При ошибке сравнения остановить ручную приёмку и проверить расхождения в
доступном локальном окне. Полный автоматизированный прогон без отдельной причины
не требуется. После ручной приёмки статусы и известные разрывы согласует владелец.
