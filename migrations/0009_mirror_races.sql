-- Spreadsheet and joint clubs fly QRPC's races: their copy of a Benzing race points at it.
ALTER TABLE race ADD COLUMN mirror_of INTEGER REFERENCES race(id);
CREATE UNIQUE INDEX race_mirror ON race (club_id, mirror_of) WHERE mirror_of IS NOT NULL;
