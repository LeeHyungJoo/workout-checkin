CREATE TABLE IF NOT EXISTS solo_records (
  member TEXT NOT NULL,
  entry_id TEXT NOT NULL,
  day TEXT NOT NULL,
  activity TEXT NOT NULL,
  minutes INTEGER NOT NULL CHECK(minutes BETWEEN 1 AND 1440),
  note TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY(member,entry_id)
);
CREATE INDEX IF NOT EXISTS solo_records_member_day ON solo_records(member,day);
CREATE TABLE IF NOT EXISTS single_group_choices (
  member TEXT PRIMARY KEY,
  room TEXT NOT NULL REFERENCES groups(room)
);
CREATE TRIGGER IF NOT EXISTS single_group_membership_insert
BEFORE INSERT ON review_memberships
WHEN (NEW.left_day IS NULL OR NEW.left_day>NEW.joined_day)
AND EXISTS (
  SELECT 1 FROM review_memberships m
  WHERE m.member=NEW.member AND m.room<>NEW.room
  AND (m.left_day IS NULL OR m.left_day>NEW.joined_day)
  AND (NEW.left_day IS NULL OR NEW.left_day>m.joined_day)
  AND (m.left_day IS NULL OR m.left_day>m.joined_day)
)
BEGIN
  SELECT RAISE(ABORT,'single_group_limit');
END;
