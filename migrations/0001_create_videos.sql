-- VidNest initial schema (Cloudflare D1 / SQLite)
-- A video row starts as an "uploading" draft while its file is sent to R2
-- in multipart chunks, then becomes "ready" once the upload is completed.

CREATE TABLE IF NOT EXISTS videos (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT 'Other',
  tags TEXT NOT NULL DEFAULT '[]',
  creator TEXT NOT NULL DEFAULT 'Anonymous',
  filename TEXT NOT NULL DEFAULT 'video',
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL CHECK (size_bytes > 0),
  duration_seconds REAL,
  width INTEGER,
  height INTEGER,
  views INTEGER NOT NULL DEFAULT 0,
  likes INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'uploading' CHECK (status IN ('uploading', 'ready')),
  r2_key TEXT NOT NULL,
  upload_id TEXT,
  thumbnail_key TEXT,
  created_at TEXT NOT NULL,
  published_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_videos_feed
  ON videos (status, published_at DESC);

CREATE INDEX IF NOT EXISTS idx_videos_category
  ON videos (status, category, published_at DESC);

CREATE INDEX IF NOT EXISTS idx_videos_views
  ON videos (status, views DESC);

CREATE INDEX IF NOT EXISTS idx_videos_uploads
  ON videos (status, created_at);
