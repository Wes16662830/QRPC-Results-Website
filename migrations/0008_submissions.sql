ALTER TABLE club ADD COLUMN upload_code_hash TEXT;
CREATE TABLE submission (id INTEGER PRIMARY KEY, club_id INTEGER NOT NULL REFERENCES club(id), race_id INTEGER REFERENCES race(id), submitted_by TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', filename TEXT NOT NULL, file_b64 TEXT, arrivals_json TEXT NOT NULL, basketing_json TEXT NOT NULL, created_at TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','imported','dismissed')), handled_at TEXT, handled_by TEXT);
CREATE INDEX submission_club ON submission (club_id, status, id);
