FROM python:3.12-slim
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1
RUN apt-get update \
 && apt-get install -y --no-install-recommends libglib2.0-0 \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY sentinel_ai sentinel_ai
# Detection models (data/models in the repository), built in so a release works offline.
# docker-compose.yml and the bundler pass that folder as the "models" build context.
COPY --from=models . /models/
RUN useradd --system --no-create-home sentinel
USER sentinel
CMD ["python", "-m", "sentinel_ai"]
