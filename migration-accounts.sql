CREATE TABLE IF NOT EXISTS account_users (
  member TEXT PRIMARY KEY,
  google_sub TEXT NOT NULL UNIQUE,
  nickname TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS account_sessions (
  digest TEXT PRIMARY KEY,
  member TEXT NOT NULL REFERENCES account_users(member),
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS account_login (
  state TEXT PRIMARY KEY,
  proof TEXT NOT NULL,
  legacy_member TEXT NOT NULL,
  nickname TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  member TEXT,
  error TEXT
);
CREATE TABLE IF NOT EXISTS group_settings (
  room TEXT PRIMARY KEY REFERENCES groups(room),
  name TEXT NOT NULL,
  owner TEXT
);
INSERT OR IGNORE INTO group_settings(room,name,owner)
SELECT g.room,'그룹 '||g.code,
  (SELECT m.member FROM review_memberships m WHERE m.room=g.room ORDER BY m.rowid LIMIT 1)
FROM groups g;
