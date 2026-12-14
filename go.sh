#!/usr/bin/env bash
# Установка «Этажа» прямо на сервере (из веб-консоли хостинга):
#   curl -sLO raw.githubusercontent.com/esirprusrednik/etazh/main/go.sh
#   bash go.sh
# Файлы качаются по одному с raw.githubusercontent.com — это работает, даже когда github.com недоступен.
set -e
D=${ETAZH_DIR:-/opt/etazh}
LOG=/root/etazh-go.log
# Обрыв связи с сервером (SSH закрылся посреди скачивания) раньше убивал установку на полпути.
# Теперь установка уходит в фон и пишет в журнал: окно можно закрыть, она доедет сама.
# Зашёл снова — посмотреть, чем кончилось: tail -n 30 /root/etazh-go.log
# Две установки разом ломают друг друга: вторая застаёт контейнеры наполовину заменёнными. Если прошлая ещё идёт — показываем её журнал
LOCK=/root/.etazh-go.lock
if [ -z "$ETAZH_BG" ] && [ -f "$LOCK" ] && kill -0 "$(cat "$LOCK" 2>/dev/null)" 2>/dev/null; then
  echo "==> Установка уже идёт (запущена раньше). Вторую не начинаю — вот её журнал:"
  tail --pid="$(cat "$LOCK")" -n +1 -f "$LOG" || true
  exit 0
fi
if [ -z "$ETAZH_BG" ]; then
  ETAZH_BG=1 nohup setsid bash "$0" "$@" > "$LOG" 2>&1 < /dev/null &
  pid=$!
  echo "$pid" > "$LOCK"
  echo "==> Установка идёт в фоне (журнал: $LOG). Если связь оборвётся — она продолжится."
  tail --pid="$pid" -n +1 -f "$LOG" || true
  exit 0
fi
# Закрытый репозиторий: токен GitHub (только чтение) лежит в /root/.etazh-gh-token. Нет файла — качаем без него.
TOKEN_FILE=/root/.etazh-gh-token
AUTH=()
if [ -s "$TOKEN_FILE" ]; then AUTH=(-H "Authorization: Bearer $(tr -d ' \r\n' < "$TOKEN_FILE")"); fi
CURL=(curl -fsSL "${AUTH[@]}" --retry 5 --retry-delay 2 --retry-all-errors --connect-timeout 20)
get() { "${CURL[@]}" "$1" -o "$2"; }
# raw.githubusercontent.com отдаёт ветку main из кэша до 5 минут после пуша — тогда ставится старая версия.
# Поэтому сначала узнаём номер последнего коммита и качаем файлы ровно этого коммита (такие ссылки не устаревают).
SHA=$(curl -fsSL "${AUTH[@]}" --connect-timeout 10 -H 'Accept: application/vnd.github.sha' https://api.github.com/repos/esirprusrednik/etazh/commits/main 2>/dev/null || true)
if echo "$SHA" | grep -Eq '^[0-9a-f]{40}$'; then
  RAW=https://raw.githubusercontent.com/esirprusrednik/etazh/$SHA
  echo "==> Версия: ${SHA:0:7}"
else
  RAW=https://raw.githubusercontent.com/esirprusrednik/etazh/main
  echo "==> Не удалось узнать номер версии (api.github.com недоступен) — беру main; если только что был пуш, подожди 5 минут и повтори"
fi
echo "==> Скачиваю проект"
get "$RAW/files.txt" /tmp/etazh-files.txt
# Все файлы — одним вызовом curl по одному соединению (раньше было ~190 отдельных подключений подряд),
# сначала во временную папку: пока качается, работающий сайт не трогаем.
STAGE=$(mktemp -d /tmp/etazh-stage.XXXXXX)
CFG=$(mktemp /tmp/etazh-curl.XXXXXX)
n=0
while read -r f; do
  [ -z "$f" ] && continue
  printf 'url = "%s/%s"\noutput = "%s/%s"\n' "$RAW" "$f" "$STAGE" "$f" >> "$CFG"
  n=$((n+1))
done < /tmp/etazh-files.txt
"${CURL[@]}" --create-dirs --fail-early -K "$CFG"
rm -f "$CFG"
got=0
while read -r f; do
  [ -z "$f" ] && continue
  [ -f "$STAGE/$f" ] || { echo "!! не скачался файл: $f — установка остановлена, сайт не тронут"; exit 1; }
  got=$((got+1))
done < /tmp/etazh-files.txt
echo "    скачано файлов: $got из $n"
# curl создаёт папки с правами 750, а mktemp — 700. Приложение в контейнере работает не от root:
# с такими правами оно не может прочитать public/js и падает. Выставляем обычные 755/644 до копирования.
chmod -R u=rwX,go=rX "$STAGE"
mkdir -p "$D"
cp -a "$STAGE/." "$D/"
chmod 755 "$D"
rm -rf "$STAGE"
echo "${SHA:-main}" > "$D/VERSION"
cd "$D"
[ -n "$ETAZH_NO_INSTALL" ] && { echo "==> Файлы на месте, установка пропущена"; exit 0; }
ETAZH_DOMAIN=moietazh.ru ETAZH_ADMINS=yskasyan@mts.ru bash scripts/install.sh 2>&1 | tee /root/etazh-install.log
