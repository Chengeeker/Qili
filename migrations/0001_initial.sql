CREATE TABLE owner (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  username TEXT NOT NULL UNIQUE,
  verifier TEXT NOT NULL,
  epoch INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE sessions (
  digest TEXT PRIMARY KEY,
  epoch INTEGER NOT NULL,
  expires INTEGER NOT NULL
);
CREATE INDEX expiry ON sessions(expires);

CREATE TABLE devices (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  digest TEXT NOT NULL UNIQUE,
  created INTEGER NOT NULL
);

CREATE TABLE attempts (
  key TEXT PRIMARY KEY,
  strikes INTEGER NOT NULL,
  expires INTEGER NOT NULL
);

CREATE TABLE calendars (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  color TEXT NOT NULL,
  readonly INTEGER NOT NULL,
  version INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL
);
INSERT INTO calendars(id,name,color,readonly,enabled) VALUES
  ('personal','个人日历','#18755d',0,1),
  ('google','Google 日历','#ca6b32',1,0);

CREATE TABLE events (
  calendar TEXT NOT NULL REFERENCES calendars(id),
  href TEXT NOT NULL,
  uid TEXT,
  ics TEXT,
  etag TEXT,
  modified INTEGER NOT NULL,
  version INTEGER NOT NULL DEFAULT 0,
  preview TEXT,
  PRIMARY KEY (calendar,href),
  UNIQUE (calendar,uid),
  CHECK ((uid IS NULL) = (ics IS NULL) AND (etag IS NULL) = (ics IS NULL))
);
CREATE INDEX revisions ON events(calendar,version);

-- A tombstone keeps its path and version, but no event content. Updating
-- only version does not re-trigger the second trigger.
CREATE TRIGGER inserted AFTER INSERT ON events BEGIN
  UPDATE calendars SET version=version+1 WHERE id=NEW.calendar;
  UPDATE events SET version=(SELECT version FROM calendars WHERE id=NEW.calendar)
    WHERE calendar=NEW.calendar AND href=NEW.href;
END;
CREATE TRIGGER changed AFTER UPDATE OF etag ON events BEGIN
  UPDATE calendars SET version=version+1 WHERE id=NEW.calendar;
  UPDATE events SET version=(SELECT version FROM calendars WHERE id=NEW.calendar)
    WHERE calendar=NEW.calendar AND href=NEW.href;
END;

CREATE TABLE subscription (
  id INTEGER PRIMARY KEY CHECK(id=1),
  encrypted TEXT,
  revision TEXT NOT NULL,
  lastSync INTEGER,
  error TEXT,
  httpETag TEXT
);
INSERT INTO subscription(id,revision) VALUES(1,'initial');
