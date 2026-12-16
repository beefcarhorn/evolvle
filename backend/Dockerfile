# Evolvle API: Flask + gunicorn + OR-Tools CP-SAT.
# Debian slim (glibc), not Alpine: ortools ships manylinux wheels only, and
# memtrim.py calls glibc's malloc_trim.
FROM python:3.12-slim

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1

# tzdata: time_utils.py uses ZoneInfo("America/New_York") for the daily rollover.
RUN apt-get update \
    && apt-get install -y --no-install-recommends tzdata \
    && rm -rf /var/lib/apt/lists/*

# UID 1000 matches the default "ubuntu" user on EC2, so the bind-mounted
# daily cache directory stays writable by both the host and the container.
ARG APP_UID=1000
RUN useradd --create-home --uid "${APP_UID}" app

WORKDIR /app

COPY requirements.txt .
RUN pip install -r requirements.txt

COPY --chown=app:app . .
RUN mkdir -p instance/daily_cache && chown -R app:app instance

USER app
EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/api/health', timeout=4)" || exit 1

CMD ["gunicorn", "-w", "2", "-b", "0.0.0.0:8000", "app.app:app"]
