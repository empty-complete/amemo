# Образ службы amemo (спецификация подпроекта 4, разд. 7). Цели:
#   service — amemo serve из исходников (по умолчанию);
#   web     — то же плюс статика веб-интерфейса (amemo[web]: пакет amemo-web из web/python), служба отдаёт её по /ui;
#             сборка веб-части идёт через Node и берёт около 1,5 ГБ памяти — для разработки и CI (tests/cloud);
#   release — amemo[web] той версии, что в amemo/__init__.py этой копии, из PyPI: без Node, около 0,3 ГБ памяти
#             при сборке; ей собирает сервер команды docker-compose.team.yml (docs/team-server.md, с метки релиза).
# Сборка: docker build -t amemo .   или   docker build --target web -t amemo-web .   или   --target release
# Внутри — клиент PostgreSQL 18 (pg_dump, pg_restore) для amemo backup; смысловой поиск — по
# --build-arg AMEMO_EXTRAS=embed (fastembed, образ заметно больше), а включает его в запущенной службе
# amemo embed enable --yes: модель (~250 МБ) ложится в AMEMO_MODELS на томе состояния. Распознавание сканов PDF — по
# --build-arg OCR_LANGS="rus eng" (языки tesseract, amemo ocr install при сборке; пусто — без OCR).

FROM node:24-bookworm-slim AS ui
WORKDIR /src/web
COPY web/package.json web/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY web/ ./
COPY docs/api /src/docs/api
COPY amemo/agents/glossary.json /src/amemo/agents/glossary.json
RUN npm run build


FROM python:3.12-slim-bookworm AS runtime
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1 PIP_DISABLE_PIP_VERSION_CHECK=1
# клиент PostgreSQL 18 из репозитория PGDG: в Debian — старее, а pg_dump не снимает базу новее себя
RUN printf 'Acquire::Retries "5";\n' > /etc/apt/apt.conf.d/80-retries \
 && apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl \
 && install -d /usr/share/postgresql-common/pgdg \
 && curl -fsSL --retry 5 --retry-all-errors --retry-delay 2 -o /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc \
      https://www.postgresql.org/media/keys/ACCC4CF8.asc \
 && echo "deb [signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc] https://apt.postgresql.org/pub/repos/apt bookworm-pgdg main" \
      > /etc/apt/sources.list.d/pgdg.list \
 && apt-get update \
 && apt-get install -y --no-install-recommends postgresql-client-18 \
 && apt-get purge -y curl && apt-get autoremove -y && rm -rf /var/lib/apt/lists/*
ENV AMEMO_PG_BIN=/usr/lib/postgresql/18/bin

# данные, состояние и бэкапы — тома (docker-compose.yml); служба не от root
RUN useradd --system --uid 10001 --user-group --home-dir /var/lib/amemo amemo \
 && install -d -o amemo -g amemo /var/lib/amemo /var/lib/amemo/objects /var/lib/amemo/state /var/lib/amemo/backups \
      /var/lib/amemo/docs
# AMEMO_IN_CONTAINER: служба в образе не обновляет себя сама (amemo/updates.py), только сообщает о новой версии
ENV HOME=/var/lib/amemo \
    AMEMO_IN_CONTAINER=1 \
    AMEMO_DATA=/var/lib/amemo/objects \
    AMEMO_STATE=/var/lib/amemo/state \
    AMEMO_BACKUPS=/var/lib/amemo/backups \
    AMEMO_MODELS=/var/lib/amemo/state/models \
    AMEMO_HOST=0.0.0.0 \
    AMEMO_PORT=8767
WORKDIR /var/lib/amemo
EXPOSE 8767
HEALTHCHECK --interval=10s --timeout=5s --start-period=30s --retries=5 \
  CMD python -c "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8767/health', timeout=4).read() == b'ok' else 1)"
USER amemo
# amemo init — миграции и корень хранилища (повтор безопасен); без AMEMO_TOKENS — --no-auth: порт наружу только
# 127.0.0.1 (compose), с AMEMO_TOKENS — вход по токенам
CMD ["sh", "-c", "amemo init && if [ -n \"$AMEMO_TOKENS\" ]; then exec amemo serve; else exec amemo serve --no-auth; fi"]


FROM runtime AS base
USER root
ARG AMEMO_EXTRAS=""
COPY pyproject.toml README.md LICENSE.txt /src/amemo/
COPY amemo /src/amemo/amemo
COPY tools/image_version.py /usr/local/lib/amemo-image-version.py
RUN if [ -n "$AMEMO_EXTRAS" ]; then pip install "/src/amemo[$AMEMO_EXTRAS]"; else pip install /src/amemo; fi \
 && python /usr/local/lib/amemo-image-version.py sources \
 && rm -rf /src/amemo
# языковые данные OCR — в образе, не в томе: их задаёт сборка; amemo.toml не правится — настройки в окружении
ARG OCR_LANGS=""
ARG OCR_QUALITY=fast
ENV AMEMO_OCR_DATA=/usr/share/amemo/tessdata \
    AMEMO_OCR_LANGUAGES="${OCR_LANGS}"
RUN install -d /usr/share/amemo/tessdata \
 && if [ -n "$OCR_LANGS" ]; then amemo ocr install --no-config --quality "$OCR_QUALITY" $OCR_LANGS; fi

USER amemo


FROM runtime AS release
# amemo[web] из PyPI той версии, что записана в этой копии (amemo/__init__.py): без Node и без сборки веб-части.
# Копия не на метке релиза — сборка предупреждает: образ берёт выпущенный пакет, а не эти исходники (их собирает
# --target web); есть миграции, которых у пакета нет, — сборка останавливается (иначе старый пакет откажет базе
# сервера, собранного из этих исходников). Версия образа — в /usr/share/amemo/version.
# AMEMO_VERSION — другая выпущенная версия вместо версии копии (CI берёт последнюю на PyPI); с ней остановки нет.
# Зависимости — ровно те версии и хэши, что выпуск записал в constraints/amemo-release.txt (tools/pinned.py), а не
# самые новые на день сборки. Файл принадлежит своей версии (pinned.py pick): у другой выпущенной версии — её файл
# constraints/amemo-<версия>.txt, если его положили (CI берёт его из метки), а у версии без файла (0.1.0a18) — без
# закрепления, с предупреждением.
# AMEMO_WHEELS=1 — колёса ветки из deploy/wheels/ (amemo, amemo-web и amemo-gate, их собирает cloud.yml, задача
# cloud-wheels) вместо PyPI: тот же образ release до метки. Колёса ставятся файлами, а не по имени: у ветки та же
# версия, что на PyPI. Зависимости — из constraints/amemo-release.txt этой копии; хоть один .py или .sql копии не такой,
# как в колесе, — сборка останавливается. В /usr/share/amemo/version — «<версия> wheels».
USER root
ARG AMEMO_EXTRAS=""
ARG AMEMO_VERSION=""
ARG AMEMO_WHEELS=""
COPY amemo /src/amemo/amemo
COPY tools/image_version.py /usr/local/lib/amemo-image-version.py
COPY tools/pinned.py /src/pinned.py
COPY constraints/ /src/constraints/
COPY deploy/wheels/ /src/wheels/
RUN if [ -n "$AMEMO_WHEELS" ]; then \
      amemo=$(python /usr/local/lib/amemo-image-version.py wheel /src/wheels amemo) \
      && web=$(python /usr/local/lib/amemo-image-version.py wheel /src/wheels amemo_web) \
      && python /src/pinned.py install /src/constraints/amemo-release.txt --find-links /src/wheels \
           "$amemo[web${AMEMO_EXTRAS:+,$AMEMO_EXTRAS}]" "$web" \
      && install -D -m 644 /src/constraints/amemo-release.txt /usr/share/amemo/constraints.txt \
      && python /usr/local/lib/amemo-image-version.py wheels /src/amemo/amemo \
      && rm -rf /src/amemo /src/pinned.py /src/constraints /src/wheels \
      && exit 0; \
    fi \
 && checkout=$(python /usr/local/lib/amemo-image-version.py checkout /src/amemo/amemo) \
 && version=${AMEMO_VERSION:-$checkout} \
 && wanted="amemo[web${AMEMO_EXTRAS:+,$AMEMO_EXTRAS}]==$version" \
 && lock=$(python /src/pinned.py pick /src/constraints "$version" "$checkout") \
 && if [ -n "$lock" ]; then \
      python /src/pinned.py install "$lock" "$wanted" \
      && install -D -m 644 "$lock" /usr/share/amemo/constraints.txt; \
    else \
      echo "warning: amemo $version has no constraints file: its dependencies are not pinned" >&2 \
      && python -I -m pip install --no-cache-dir "$wanted"; \
    fi \
 && python /usr/local/lib/amemo-image-version.py release /src/amemo/amemo ${AMEMO_VERSION:+--older-ok} \
 && rm -rf /src/amemo /src/pinned.py /src/constraints /src/wheels
# языковые данные OCR — в образе, не в томе: их задаёт сборка; amemo.toml не правится — настройки в окружении
ARG OCR_LANGS=""
ARG OCR_QUALITY=fast
ENV AMEMO_OCR_DATA=/usr/share/amemo/tessdata \
    AMEMO_OCR_LANGUAGES="${OCR_LANGS}"
RUN install -d /usr/share/amemo/tessdata \
 && if [ -n "$OCR_LANGS" ]; then amemo ocr install --no-config --quality "$OCR_QUALITY" $OCR_LANGS; fi

USER amemo


FROM base AS web
USER root
COPY web/python /src/amemo-web
COPY --from=ui /src/web/python/amemo_web/dist /src/amemo-web/amemo_web/dist
RUN pip install /src/amemo-web && rm -rf /src/amemo-web
USER amemo


FROM base AS service
