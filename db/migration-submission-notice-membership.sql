CREATE TRIGGER IF NOT EXISTS require_submission_notice_membership
BEFORE INSERT ON review_notices
WHEN NEW.subject <> NEW.recipient AND NOT EXISTS (
  SELECT 1 FROM review_memberships m
  WHERE m.room=NEW.room AND m.member=NEW.recipient
    AND m.joined_day<=NEW.day AND (m.left_day IS NULL OR m.left_day>NEW.day)
)
BEGIN
  SELECT RAISE(IGNORE);
END;
