-- Enforce initial-state invariants on INSERT so least-privilege runtime roles
-- cannot bypass BEFORE UPDATE publication or scan-lifecycle triggers via direct INSERT.
CREATE OR REPLACE FUNCTION codethread.guard_snapshot_insert() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.state IS DISTINCT FROM 'staging' OR NEW.published_at IS NOT NULL THEN
    RAISE EXCEPTION 'snapshots must be staged before publication' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER guard_snapshot_insert BEFORE INSERT ON codethread.repository_snapshot
  FOR EACH ROW EXECUTE FUNCTION codethread.guard_snapshot_insert();

CREATE OR REPLACE FUNCTION codethread.guard_scan_job_insert() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.state IS DISTINCT FROM 'queued'
     OR NEW.attempt IS DISTINCT FROM 0
     OR NEW.activation_result IS NOT NULL
     OR NEW.error_code IS NOT NULL
     OR NEW.error_message IS NOT NULL
     OR NEW.git_object_format IS NOT NULL
     OR NEW.git_commit_oid IS NOT NULL
     OR NEW.git_tree_oid IS NOT NULL
     OR NEW.session_json IS NOT NULL THEN
    RAISE EXCEPTION 'scan jobs must start queued without execution state' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER guard_scan_job_insert BEFORE INSERT ON codethread.scan_job
  FOR EACH ROW EXECUTE FUNCTION codethread.guard_scan_job_insert();
