CREATE INDEX IF NOT EXISTS inbox_recipient_time ON review_notices(recipient, created_at DESC);
CREATE INDEX IF NOT EXISTS inbox_unread ON review_notices(recipient) WHERE read_at IS NULL;

CREATE TRIGGER IF NOT EXISTS notify_excuse_submission
AFTER UPDATE OF submission_kind ON review_records
WHEN OLD.submission_kind IS NULL AND NEW.submission_kind = 'excuse'
BEGIN
  INSERT OR IGNORE INTO review_notices(room, day, subject, recipient, created_at)
    SELECT NEW.room, NEW.day, NEW.member, member, NEW.submitted_at FROM review_records
    WHERE room = NEW.room AND day = NEW.day AND member <> NEW.member;
END;

CREATE TRIGGER IF NOT EXISTS notify_review_result
AFTER UPDATE OF finalized_at ON review_records
WHEN OLD.finalized_at IS NULL AND NEW.finalized_at IS NOT NULL AND NEW.submission_kind IS NOT NULL
BEGIN
  INSERT OR IGNORE INTO review_notices(room, day, subject, recipient, created_at)
    VALUES(NEW.room, NEW.day, NEW.member, NEW.member, NEW.finalized_at);
END;
