CREATE TABLE IF NOT EXISTS review_attachments (
  id TEXT PRIMARY KEY,
  room TEXT NOT NULL,
  day TEXT NOT NULL,
  member TEXT NOT NULL,
  slot INTEGER NOT NULL CHECK(slot BETWEEN 0 AND 2),
  kind TEXT NOT NULL CHECK(kind IN ('workout','excuse')),
  evidence TEXT NOT NULL,
  capture TEXT,
  UNIQUE(room, day, member, slot),
  FOREIGN KEY(room,day,member) REFERENCES review_records(room,day,member) ON DELETE CASCADE
);
CREATE TRIGGER IF NOT EXISTS review_attachment_cleanup AFTER UPDATE OF evidence ON review_records
BEGIN
  DELETE FROM review_attachments WHERE room=NEW.room AND day=NEW.day AND member=NEW.member
    AND id NOT IN (SELECT value FROM json_each(CASE WHEN substr(NEW.evidence,1,1)='[' THEN NEW.evidence ELSE '[]' END));
END;

CREATE TABLE IF NOT EXISTS solo_extra_photos (
  member TEXT NOT NULL,
  entry_id TEXT NOT NULL,
  slot INTEGER NOT NULL CHECK(slot IN (1,2)),
  image TEXT NOT NULL,
  PRIMARY KEY(member,entry_id,slot),
  FOREIGN KEY(member,entry_id) REFERENCES solo_records(member,entry_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS review_revisions (
  room TEXT NOT NULL, day TEXT NOT NULL, member TEXT NOT NULL, revision INTEGER NOT NULL,
  PRIMARY KEY(room,day,member),
  FOREIGN KEY(room,day,member) REFERENCES review_records(room,day,member) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS review_edit_uploads (
  id TEXT PRIMARY KEY, room TEXT NOT NULL, day TEXT NOT NULL, member TEXT NOT NULL,
  slot INTEGER NOT NULL CHECK(slot BETWEEN 0 AND 2), evidence TEXT NOT NULL, capture TEXT,
  UNIQUE(room,day,member,slot),
  FOREIGN KEY(room,day,member) REFERENCES review_records(room,day,member) ON DELETE CASCADE
);
CREATE TRIGGER IF NOT EXISTS apply_review_edit AFTER UPDATE OF evidence ON review_records
WHEN OLD.submission_kind IS NOT NULL AND NEW.submission_kind IS NOT NULL
BEGIN
  INSERT INTO review_revisions VALUES(NEW.room,NEW.day,NEW.member,1)
    ON CONFLICT(room,day,member) DO UPDATE SET revision=revision+1;
  DELETE FROM review_votes WHERE room=NEW.room AND day=NEW.day AND subject=NEW.member;
  UPDATE review_notices SET read_at=NULL WHERE room=NEW.room AND day=NEW.day AND subject=NEW.member;
END;
CREATE TRIGGER IF NOT EXISTS clear_review_edit_uploads AFTER UPDATE OF evidence,finalized_at ON review_records
BEGIN
  DELETE FROM review_edit_uploads WHERE room=NEW.room AND day=NEW.day AND member=NEW.member;
END;
