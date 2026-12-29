CREATE TABLE IF NOT EXISTS solo_record_photos (
  member TEXT NOT NULL,
  entry_id TEXT NOT NULL,
  image TEXT NOT NULL,
  PRIMARY KEY(member,entry_id),
  FOREIGN KEY(member,entry_id) REFERENCES solo_records(member,entry_id) ON DELETE CASCADE
);
