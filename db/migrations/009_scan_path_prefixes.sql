-- Additive column for explicit bounded subsystem scanning on large repositories.
ALTER TABLE codethread.scan_job
  ADD COLUMN IF NOT EXISTS path_prefixes TEXT[] NULL
  CHECK (
    path_prefixes IS NULL
    OR (
      cardinality(path_prefixes) >= 1
      AND cardinality(path_prefixes) <= 64
      AND array_position(path_prefixes, NULL) IS NULL
      AND array_position(path_prefixes, '') IS NULL
    )
  );

CREATE OR REPLACE FUNCTION codethread.guard_scan_job_update() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.id, NEW.repository_id, NEW.generation, NEW.idempotency_key,
      NEW.request_hash, NEW.revision_selector, NEW.path_prefixes,
      NEW.configuration_hash, NEW.analyzer_version, NEW.analyzer_build_hash)
     IS DISTINCT FROM
     (OLD.id, OLD.repository_id, OLD.generation, OLD.idempotency_key,
      OLD.request_hash, OLD.revision_selector, OLD.path_prefixes,
      OLD.configuration_hash, OLD.analyzer_version, OLD.analyzer_build_hash) THEN
    RAISE EXCEPTION 'scan request identity is immutable' USING ERRCODE = '23514';
  END IF;

  IF NEW.state IS DISTINCT FROM OLD.state AND NOT (
       (OLD.state = 'queued' AND NEW.state IN ('running', 'cancelled'))
       OR (OLD.state = 'queued' AND NEW.state = 'failed' AND OLD.attempt >= 5
           AND NEW.error_code = 'RETRY_LIMIT_EXCEEDED')
       OR (OLD.state = 'running' AND NEW.state IN ('queued', 'succeeded', 'failed', 'cancelled'))
     ) THEN
    RAISE EXCEPTION 'invalid scan job state transition' USING ERRCODE = '23514';
  END IF;

  IF NEW.attempt IS DISTINCT FROM OLD.attempt AND NOT (
       OLD.state = 'queued' AND NEW.state = 'running'
       AND NEW.attempt = OLD.attempt + 1
     ) THEN
    RAISE EXCEPTION 'scan attempt may increase only when claiming queued work' USING ERRCODE = '23514';
  END IF;

  IF OLD.git_commit_oid IS NOT NULL AND (
       NEW.git_object_format IS DISTINCT FROM OLD.git_object_format
       OR NEW.git_commit_oid IS DISTINCT FROM OLD.git_commit_oid
       OR NEW.git_tree_oid IS DISTINCT FROM OLD.git_tree_oid
     ) THEN
    RAISE EXCEPTION 'pinned Git provenance is immutable' USING ERRCODE = '23514';
  END IF;
  IF OLD.git_commit_oid IS NULL AND NEW.git_commit_oid IS NOT NULL AND
       (OLD.state <> 'running' OR NEW.git_object_format IS NULL OR NEW.git_tree_oid IS NULL) THEN
    RAISE EXCEPTION 'Git provenance may be pinned only by a running scan' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
