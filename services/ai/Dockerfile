# Debian 12: the newest Debian that still has Intel's compute driver for older Intel graphics
# (UHD 600 series and similar), which OpenVINO needs to run detection on them.
FROM python:3.12-slim-bookworm
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1
# ffmpeg decodes camera video. On x86 computers, Intel's video driver lets it decode on Intel
# graphics, and Intel's compute driver lets OpenVINO detect people there; elsewhere (Raspberry Pi
# and other ARM boards) both are left out and the processor does the work.
RUN set -e; \
    sed -i 's/^Components: main$/Components: main non-free/' /etc/apt/sources.list.d/debian.sources; \
    packages="libglib2.0-0 ffmpeg"; \
    if [ "$(dpkg --print-architecture)" = amd64 ]; then \
      packages="$packages intel-media-va-driver-non-free intel-opencl-icd"; \
    fi; \
    apt-get update; \
    apt-get install -y --no-install-recommends $packages; \
    rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY sentinel_ai sentinel_ai
COPY start.sh /usr/local/bin/sentinel-ai
# Detection models (data/models in the repository), built in so a release works offline.
# docker-compose.yml and the bundler pass that folder as the "models" build context.
COPY --from=models . /models/
RUN useradd --system --no-create-home sentinel
# Starts as root only to join the graphics' group, then runs as "sentinel": see start.sh.
CMD ["sentinel-ai"]
