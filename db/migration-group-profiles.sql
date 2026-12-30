CREATE TABLE IF NOT EXISTS group_profile_settings (
  member TEXT PRIMARY KEY REFERENCES account_users(member) ON DELETE CASCADE,
  photo TEXT NOT NULL DEFAULT '',
  share_details INTEGER NOT NULL DEFAULT 0 CHECK(share_details IN (0,1))
);
