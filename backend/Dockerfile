FROM python:3.12-slim
ENV PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1 HF_HOME=/opt/hf HOME=/home/advault TMPDIR=/tmp
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY requirements.txt .
RUN pip install -r requirements.txt
RUN groupadd --system advault \
    && useradd --system --gid advault --create-home --home-dir /home/advault --shell /usr/sbin/nologin advault \
    && install -d -o advault -g advault /opt/hf
# Bake the open Whisper model into the image so transcription needs no network or paid API.
ARG WHISPER_MODEL=small
USER advault
RUN python -c "from faster_whisper import WhisperModel; WhisperModel('${WHISPER_MODEL}', device='cpu', compute_type='int8')"
ENV ADVAULT_WHISPER_MODEL=${WHISPER_MODEL}
COPY --chown=advault:advault advault ./advault
COPY --chown=advault:advault main.py .
CMD exec gunicorn --bind :$PORT --workers 1 --threads 16 --timeout 300 main:app
