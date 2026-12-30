CREATE TABLE IF NOT EXISTS incident_reports (
  day TEXT NOT NULL,
  operation TEXT NOT NULL,
  PRIMARY KEY(day, operation)
);
