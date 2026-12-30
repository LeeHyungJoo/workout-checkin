ALTER TABLE notice_mail ADD COLUMN expires_at INTEGER;
DROP TRIGGER IF EXISTS queue_notice_mail;
CREATE TRIGGER queue_notice_mail
AFTER INSERT ON review_notices
BEGIN
  INSERT INTO notice_mail(id,member,kind,expires_at)
    SELECT lower(hex(randomblob(16))),e.member,
      CASE WHEN NEW.subject<>NEW.recipient THEN r.submission_kind ELSE r.final_status END,
      CASE WHEN NEW.subject=NEW.recipient THEN NULL
           WHEN r.submission_kind='workout' THEN d.submit_deadline+86400000
           ELSE d.submit_deadline END
    FROM account_email e JOIN review_records r
      ON r.room=NEW.room AND r.day=NEW.day AND r.member=NEW.subject
    JOIN review_days d ON d.room=r.room AND d.day=r.day
    WHERE e.member=NEW.recipient AND e.enabled=1 AND e.address<>'';
END;
