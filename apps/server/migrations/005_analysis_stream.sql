-- A camera's smaller second stream, if it has one. The AI engine looks for people in it, which
-- takes far less work than decoding the full picture; recording and live view use source_url.
ALTER TABLE cameras ADD COLUMN analysis_source_url text;
