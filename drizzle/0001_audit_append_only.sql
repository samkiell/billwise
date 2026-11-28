-- The audit trail (events) is append-only. Any UPDATE, DELETE or TRUNCATE raises.
CREATE OR REPLACE FUNCTION billwise_events_append_only() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'events is append-only (% blocked)', TG_OP;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
DROP TRIGGER IF EXISTS events_no_update_delete ON events;
--> statement-breakpoint
CREATE TRIGGER events_no_update_delete BEFORE UPDATE OR DELETE ON events
  FOR EACH ROW EXECUTE FUNCTION billwise_events_append_only();
--> statement-breakpoint
DROP TRIGGER IF EXISTS events_no_truncate ON events;
--> statement-breakpoint
CREATE TRIGGER events_no_truncate BEFORE TRUNCATE ON events
  FOR EACH STATEMENT EXECUTE FUNCTION billwise_events_append_only();
