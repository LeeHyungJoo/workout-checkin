CREATE TABLE IF NOT EXISTS stats_collection (
  id INTEGER PRIMARY KEY CHECK (id=1),
  started_at INTEGER NOT NULL,
  next_day TEXT NOT NULL
);
INSERT OR IGNORE INTO stats_collection VALUES
  (1,CAST((julianday('now')-2440587.5)*86400000 AS INTEGER),date('now','+9 hours'));

CREATE TABLE IF NOT EXISTS nexus_events (
  member TEXT NOT NULL REFERENCES account_users(member) ON DELETE CASCADE,
  week_start TEXT NOT NULL,
  event_day TEXT NOT NULL,
  PRIMARY KEY(member,week_start)
);
CREATE INDEX IF NOT EXISTS stats_review_member ON review_records(member,day);
CREATE INDEX IF NOT EXISTS stats_votes_voter ON review_votes(voter,voted_at);
CREATE INDEX IF NOT EXISTS stats_posts_time ON posts(time);
