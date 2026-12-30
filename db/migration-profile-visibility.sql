CREATE TABLE IF NOT EXISTS profile_visibility (
  member TEXT PRIMARY KEY REFERENCES account_users(member) ON DELETE CASCADE,
  share_age INTEGER NOT NULL CHECK(share_age IN (0,1)),
  share_gender INTEGER NOT NULL CHECK(share_gender IN (0,1))
);
