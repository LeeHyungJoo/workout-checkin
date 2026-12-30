CREATE TABLE IF NOT EXISTS account_profiles (
  member TEXT PRIMARY KEY REFERENCES account_users(member) ON DELETE CASCADE,
  gender TEXT NOT NULL DEFAULT '' CHECK(gender IN ('','male','female','other')),
  birth_year INTEGER,
  status_name TEXT NOT NULL DEFAULT '',
  bio TEXT NOT NULL DEFAULT ''
);
