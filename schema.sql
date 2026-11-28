-- MapleSCE schema. Safe to re-run (IF NOT EXISTS / INSERT OR IGNORE).
-- Money columns are integers: meso as whole meso, SGD as cents.

CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
INSERT OR IGNORE INTO settings (key, value) VALUES
  ('fee_pct', '5'),          -- global auction fee %, admin can change
  ('reset_dow', '4'),        -- weekly reset day, 0=Sun .. 4=Thu
  ('reset_hour_utc', '0');   -- weekly reset hour in UTC

CREATE TABLE IF NOT EXISTS persons (
  id         INTEGER PRIMARY KEY,
  name       TEXT NOT NULL,
  deleted_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS characters (
  id         INTEGER PRIMARY KEY,
  person_id  INTEGER NOT NULL REFERENCES persons(id),
  ign        TEXT NOT NULL,
  job        TEXT NOT NULL DEFAULT '',
  deleted_at TEXT
);

CREATE TABLE IF NOT EXISTS bosses (
  id         INTEGER PRIMARY KEY,
  name       TEXT NOT NULL,
  difficulty TEXT NOT NULL DEFAULT '',
  custom     INTEGER NOT NULL DEFAULT 0,
  sort       INTEGER NOT NULL DEFAULT 1000,
  drops      TEXT NOT NULL DEFAULT '[]',   -- JSON array of common split drops
  kind       TEXT NOT NULL DEFAULT 'boss', -- boss | sector (sectors have no drops)
  UNIQUE (name, difficulty)
);

CREATE TABLE IF NOT EXISTS parties (
  id         INTEGER PRIMARY KEY,
  name       TEXT NOT NULL,
  deleted_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS party_members (
  party_id        INTEGER NOT NULL REFERENCES parties(id),
  person_id       INTEGER NOT NULL REFERENCES persons(id),
  default_char_id INTEGER REFERENCES characters(id),
  PRIMARY KEY (party_id, person_id)
);

CREATE TABLE IF NOT EXISTS party_bosses (
  party_id INTEGER NOT NULL REFERENCES parties(id),
  boss_id  INTEGER NOT NULL REFERENCES bosses(id),
  PRIMARY KEY (party_id, boss_id)
);

CREATE TABLE IF NOT EXISTS clears (
  id         INTEGER PRIMARY KEY,
  party_id   INTEGER NOT NULL REFERENCES parties(id),
  boss_id    INTEGER NOT NULL REFERENCES bosses(id),
  cleared_at TEXT NOT NULL,              -- ISO 8601 UTC
  note       TEXT NOT NULL DEFAULT '',
  deleted_at TEXT,
  created_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS clears_party ON clears(party_id, cleared_at);

CREATE TABLE IF NOT EXISTS clear_members (
  clear_id  INTEGER NOT NULL REFERENCES clears(id),
  person_id INTEGER NOT NULL REFERENCES persons(id),
  char_id   INTEGER REFERENCES characters(id),
  shares    INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (clear_id, person_id)
);

CREATE TABLE IF NOT EXISTS drops (
  id          INTEGER PRIMARY KEY,
  clear_id    INTEGER NOT NULL REFERENCES clears(id),
  item        TEXT NOT NULL,
  holder_id   INTEGER REFERENCES persons(id),
  status      TEXT NOT NULL DEFAULT 'pending',   -- pending | sold
  price       INTEGER,                           -- meso, or SGD cents
  currency    TEXT NOT NULL DEFAULT 'MESO',      -- MESO | SGD
  fee_mode    TEXT NOT NULL DEFAULT 'default',   -- default | none | custom
  fee_pct     REAL,                              -- used when fee_mode = custom
  fee_applied REAL,                              -- fee % frozen when sold
  sold_at     TEXT,
  remark      TEXT NOT NULL DEFAULT '',
  deleted_at  TEXT,
  created_by  TEXT NOT NULL DEFAULT '',
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS drops_clear ON drops(clear_id);

CREATE TABLE IF NOT EXISTS payouts (
  drop_id   INTEGER NOT NULL REFERENCES drops(id),
  person_id INTEGER NOT NULL REFERENCES persons(id),
  paid_at   TEXT NOT NULL,
  paid_by   TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (drop_id, person_id)
);

CREATE TABLE IF NOT EXISTS audit (
  id        INTEGER PRIMARY KEY,
  at        TEXT NOT NULL DEFAULT (datetime('now')),
  actor     TEXT NOT NULL DEFAULT '',
  action    TEXT NOT NULL,
  entity    TEXT NOT NULL,
  entity_id INTEGER,
  detail    TEXT NOT NULL DEFAULT '{}'
);

-- Bosses before Lotus are soloable, so they are not built in. Remove old copies nobody uses.
DELETE FROM bosses WHERE custom = 0 AND sort < 100
  AND id NOT IN (SELECT boss_id FROM party_bosses)
  AND id NOT IN (SELECT boss_id FROM clears);

-- Built-in bosses (Lotus and up). Drop lists are only suggestions; any item can be typed in.
INSERT OR IGNORE INTO bosses (name, difficulty, sort, drops) VALUES
  ('Lotus', 'Normal', 100, '[]'),
  ('Lotus', 'Hard', 101, '["Black Heart","Berserked","Exceptional Hammer"]'),
  ('Lotus', 'Extreme', 102, '["Total Control","Black Heart","Berserked","Exceptional Hammer"]'),
  ('Damien', 'Normal', 110, '[]'),
  ('Damien', 'Hard', 111, '["Magic Eyepatch","Exceptional Hammer"]'),
  ('Guardian Angel Slime', 'Normal', 120, '[]'),
  ('Guardian Angel Slime', 'Chaos', 121, '[]'),
  ('Lucid', 'Easy', 130, '[]'),
  ('Lucid', 'Normal', 131, '[]'),
  ('Lucid', 'Hard', 132, '["Dreamy Belt","Exceptional Hammer"]'),
  ('Will', 'Easy', 140, '[]'),
  ('Will', 'Normal', 141, '[]'),
  ('Will', 'Hard', 142, '["Cursed Spellbook","Exceptional Hammer"]'),
  ('Gloom', 'Normal', 150, '[]'),
  ('Gloom', 'Chaos', 151, '["Endless Terror","Exceptional Hammer"]'),
  ('Verus Hilla', 'Normal', 160, '[]'),
  ('Verus Hilla', 'Hard', 161, '["Source of Suffering","Exceptional Hammer"]'),
  ('Darknell', 'Normal', 170, '[]'),
  ('Darknell', 'Hard', 171, '["Commanding Force Earring","Exceptional Hammer"]'),
  ('Black Mage', 'Hard', 180, '["Genesis Badge"]'),
  ('Black Mage', 'Extreme', 181, '["Genesis Badge"]'),
  ('Seren', 'Normal', 190, '[]'),
  ('Seren', 'Hard', 191, '["Mitra''s Rage"]'),
  ('Seren', 'Extreme', 192, '["Mitra''s Rage"]'),
  ('Kalos', 'Easy', 200, '[]'),
  ('Kalos', 'Normal', 201, '[]'),
  ('Kalos', 'Chaos', 202, '[]'),
  ('Kalos', 'Extreme', 203, '[]'),
  ('Kaling', 'Easy', 210, '[]'),
  ('Kaling', 'Normal', 211, '[]'),
  ('Kaling', 'Hard', 212, '[]'),
  ('Kaling', 'Extreme', 213, '[]'),
  ('Limbo', 'Normal', 220, '[]'),
  ('Limbo', 'Hard', 221, '[]'),
  ('Baldrix', 'Normal', 230, '[]'),
  ('Baldrix', 'Hard', 231, '[]');

-- Bosses added 2026-11-28. MapleSEA naming (GMS strings differ: "Malefic Star",
-- "Original Sin of Pride"). Drop lists hold only TRADEABLE loot worth splitting --
-- the Eternal Armor Boxes and Chaos Pitched Accessory Boxes are untradeable, so
-- they are deliberately absent. Easy/Normal tiers drop no unique equipment.
-- Sort values slot into the gaps left by the block above, so nothing is renumbered.
INSERT OR IGNORE INTO bosses (name, difficulty, sort, drops) VALUES
  ('Malicia', 'Normal', 195, '[]'),
  ('Malicia', 'Extreme', 196, '["Maliciaroid"]'),
  ('First Adversary', 'Easy', 204, '[]'),
  ('First Adversary', 'Normal', 205, '[]'),
  ('First Adversary', 'Hard', 206, '["Adversaryroid","Immortal Legacy"]'),
  ('First Adversary', 'Extreme', 207, '["Adversaryroid","Immortal Legacy","Exceptional Hammer"]'),
  ('Radiant Malefic Star', 'Normal', 214, '[]'),
  ('Radiant Malefic Star', 'Hard', 215, '["Maleficroid","Blissful Nightmare"]'),
  ('Bellona', 'Easy', 216, '[]'),
  ('Bellona', 'Normal', 217, '[]'),
  ('Bellona', 'Hard', 218, '["Bellonaroid","Sanguinary Spirit"]'),
  ('Jupiter', 'Normal', 240, '[]'),
  ('Jupiter', 'Hard', 241, '["Jupiteroid","Sin of Arrogance"]');

-- Sectors. Not bosses: run for EXP and progression, nothing drops that is worth
-- splitting, so the drops UI is hidden for these. No difficulty -- you can tell
-- which tier you ran from the character you took.
INSERT OR IGNORE INTO bosses (name, difficulty, kind, sort, drops) VALUES
  ('BMF', '', 'sector', 250, '[]');
