-- Clothing descriptions by a vision AI model: a local one (Ollama) and, optionally, an external
-- service with an API key, used only when the local one can't answer and within a daily limit.

CREATE TABLE describer_settings (
  id                   boolean PRIMARY KEY DEFAULT true CHECK (id),
  local_enabled        boolean NOT NULL DEFAULT true,
  local_url            text NOT NULL DEFAULT 'http://ollama:11434/v1',
  local_model          text NOT NULL DEFAULT 'qwen3-vl:2b-instruct',
  external_enabled     boolean NOT NULL DEFAULT false,
  external_url         text NOT NULL DEFAULT 'https://api.openai.com/v1',
  external_model       text NOT NULL DEFAULT '',
  external_key         text, -- encrypted (memory/describer.ts); never sent to browsers
  external_daily_limit integer NOT NULL DEFAULT 50 CHECK (external_daily_limit BETWEEN 1 AND 5000),
  updated_at           timestamptz NOT NULL DEFAULT now()
);
INSERT INTO describer_settings DEFAULT VALUES;

-- How many times the external service was used each day, for the limit.
CREATE TABLE describer_usage (
  day            date PRIMARY KEY,
  external_calls integer NOT NULL DEFAULT 0
);

-- What the model saw, from fixed lists only (memory/describe.ts). Still nothing about who
-- someone is: these are garments, headwear, shoes and whether the face is covered.
ALTER TABLE sightings
  ADD COLUMN top_type     text,
  ADD COLUMN top_pattern  text,
  ADD COLUMN bottom_type  text,
  ADD COLUMN headwear     text,
  ADD COLUMN face_covered boolean,
  ADD COLUMN shoes        text,
  ADD COLUMN described_by text CHECK (described_by IN ('local', 'external'));
