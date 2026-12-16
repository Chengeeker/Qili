-- Existing owners, device passwords and ordinary sessions keep their old behaviour.
ALTER TABLE owner ADD COLUMN davVerifier TEXT;

-- A login using a device password must stay revocable independently of other sessions.
CREATE TABLE device_sessions (
  digest TEXT PRIMARY KEY,
  epoch INTEGER NOT NULL,
  expires INTEGER NOT NULL,
  deviceId TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE
);
CREATE INDEX device_sessions_owner ON device_sessions(deviceId);
CREATE INDEX device_sessions_expiry ON device_sessions(expires);

CREATE TRIGGER stop_password_sharing AFTER UPDATE OF davVerifier ON owner
WHEN NEW.davVerifier IS NULL OR NEW.epoch != OLD.epoch
BEGIN
  DELETE FROM device_sessions;
END;

-- An older Worker may change only the web verifier during a rollback.
-- Never re-enable the previous password when the newer Worker returns.
CREATE TRIGGER legacy_password_change AFTER UPDATE OF verifier ON owner
WHEN NEW.verifier != OLD.verifier AND NEW.davVerifier IS NOT NULL AND NEW.davVerifier IS OLD.davVerifier
BEGIN
  UPDATE owner SET davVerifier=NULL WHERE id=NEW.id;
END;
