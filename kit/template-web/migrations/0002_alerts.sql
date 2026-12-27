-- Where else a person asked to be told (ADR-2026-12-25-kit-alerts-and-ai-choice): an ntfy topic, a Telegram chat, a
-- mail address. on_at: since when; empty, the address is not proven yet. code: what proves it, for a few minutes.
-- asks, asked_day: how many codes were asked that day.
CREATE TABLE IF NOT EXISTS alert_ways (
  user TEXT NOT NULL,
  kind TEXT NOT NULL,
  address TEXT NOT NULL DEFAULT '',
  code TEXT,
  code_at TEXT,
  tries INTEGER NOT NULL DEFAULT 0,
  asks INTEGER NOT NULL DEFAULT 0,
  asked_day TEXT,
  on_at TEXT,
  PRIMARY KEY (user, kind)
);
