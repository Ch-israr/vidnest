-- Auth abuse protection: D1-backed fixed-window counters for login and signup.
-- One row per bucket (hashed IP or hashed email + action) with its attempt
-- count and the start (epoch ms) of the current window.
CREATE TABLE IF NOT EXISTS auth_rate_limits (
  key TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  window_start INTEGER NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_auth_rate_limits_window_start
  ON auth_rate_limits (window_start);
