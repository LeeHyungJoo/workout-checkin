CREATE TABLE IF NOT EXISTS review_notices (
  room TEXT NOT NULL,
  day TEXT NOT NULL,
  subject TEXT NOT NULL,
  recipient TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  read_at INTEGER,
  PRIMARY KEY (room, day, subject, recipient)
);
CREATE INDEX IF NOT EXISTS review_notices_recipient
  ON review_notices(recipient, room, read_at, created_at);
CREATE TRIGGER IF NOT EXISTS notify_workout_submission
AFTER UPDATE OF submission_kind ON review_records
WHEN OLD.submission_kind IS NULL AND NEW.submission_kind = 'workout'
BEGIN
  INSERT OR IGNORE INTO review_notices (room, day, subject, recipient, created_at)
    SELECT NEW.room, NEW.day, NEW.member, member, NEW.submitted_at
    FROM review_records
    WHERE room = NEW.room AND day = NEW.day AND member <> NEW.member;
END;