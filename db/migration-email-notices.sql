CREATE TABLE IF NOT EXISTS web_email_logins (
  state TEXT PRIMARY KEY REFERENCES account_login(state) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS account_email (
  member TEXT PRIMARY KEY REFERENCES account_users(member) ON DELETE CASCADE,
  address TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1))
);
CREATE TABLE IF NOT EXISTS notice_mail (
  id TEXT PRIMARY KEY,
  member TEXT NOT NULL REFERENCES account_email(member) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  first_attempt INTEGER,
  next_attempt INTEGER NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS notice_mail_due ON notice_mail(next_attempt);
CREATE TRIGGER IF NOT EXISTS cancel_notice_mail
AFTER UPDATE ON account_email WHEN NEW.enabled=0 OR NEW.address<>OLD.address
BEGIN
  DELETE FROM notice_mail WHERE member=NEW.member;
END;
CREATE TRIGGER IF NOT EXISTS queue_notice_mail
AFTER INSERT ON review_notices
BEGIN
  INSERT INTO notice_mail(id,member,kind)
    SELECT lower(hex(randomblob(16))),e.member,
      CASE WHEN NEW.subject<>NEW.recipient THEN r.submission_kind
           ELSE r.final_status END
    FROM account_email e JOIN review_records r
      ON r.room=NEW.room AND r.day=NEW.day AND r.member=NEW.subject
    WHERE e.member=NEW.recipient AND e.enabled=1 AND e.address<>'';
END;
