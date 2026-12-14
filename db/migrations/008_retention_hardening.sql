CREATE INDEX IF NOT EXISTS scan_input_file_content_hash_idx
  ON codethread.scan_input_file (content_hash);

CREATE OR REPLACE FUNCTION codethread.prune_inactive_data(
  p_before timestamptz,
  p_job_limit integer DEFAULT 100,
  p_snapshot_limit integer DEFAULT 100,
  p_source_limit integer DEFAULT 1000
) RETURNS TABLE(deleted_jobs integer,deleted_snapshots integer,deleted_sources integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, codethread AS $$
DECLARE
  candidate record;
BEGIN
  IF p_before IS NULL OR p_before > clock_timestamp() THEN
    RAISE EXCEPTION 'invalid retention cutoff' USING ERRCODE='22023';
  END IF;
  IF p_job_limit < 0 OR p_job_limit > 1000
    OR p_snapshot_limit < 0 OR p_snapshot_limit > 1000
    OR p_source_limit < 0 OR p_source_limit > 10000 THEN
    RAISE EXCEPTION 'invalid retention limit' USING ERRCODE='22023';
  END IF;
  deleted_jobs := 0;
  deleted_snapshots := 0;
  deleted_sources := 0;

  FOR candidate IN
    SELECT j.id FROM codethread.scan_job j
    WHERE j.state IN ('succeeded','failed','cancelled')
      AND j.updated_at < p_before
      AND NOT EXISTS (
        SELECT 1 FROM codethread.repository r WHERE r.active_job_id=j.id
      )
    ORDER BY j.updated_at,j.id
    LIMIT p_job_limit FOR UPDATE OF j SKIP LOCKED
  LOOP
    IF NOT pg_try_advisory_xact_lock(1919606127, hashtext(candidate.id::text)) THEN
      CONTINUE;
    END IF;
    IF EXISTS (
      SELECT 1 FROM codethread.repository r WHERE r.active_job_id=candidate.id
    ) THEN
      CONTINUE;
    END IF;
    DELETE FROM codethread.scan_project WHERE scan_job_id=candidate.id;
    DELETE FROM codethread.scan_input_file WHERE scan_job_id=candidate.id;
    DELETE FROM codethread.scan_job WHERE id=candidate.id;
    deleted_jobs := deleted_jobs + 1;
  END LOOP;

  FOR candidate IN
    SELECT s.id FROM codethread.repository_snapshot s
    WHERE s.state='published' AND s.created_at < p_before
      AND NOT EXISTS (
        SELECT 1 FROM codethread.scan_project p WHERE p.snapshot_id=s.id
      )
    ORDER BY s.created_at,s.id
    LIMIT p_snapshot_limit FOR UPDATE OF s SKIP LOCKED
  LOOP
    IF NOT pg_try_advisory_xact_lock(1919606126, hashtext(candidate.id::text)) THEN
      CONTINUE;
    END IF;
    IF EXISTS (
      SELECT 1 FROM codethread.scan_project p WHERE p.snapshot_id=candidate.id
    ) THEN
      CONTINUE;
    END IF;
    DELETE FROM codethread.relation_evidence WHERE snapshot_id=candidate.id;
    DELETE FROM codethread.code_relation WHERE snapshot_id=candidate.id;
    DELETE FROM codethread.code_symbol WHERE snapshot_id=candidate.id;
    DELETE FROM codethread.diagnostic WHERE snapshot_id=candidate.id;
    DELETE FROM codethread.source_evidence WHERE snapshot_id=candidate.id;
    DELETE FROM codethread.snapshot_file WHERE snapshot_id=candidate.id;
    DELETE FROM codethread.snapshot_capability WHERE snapshot_id=candidate.id;
    DELETE FROM codethread.repository_snapshot WHERE id=candidate.id;
    deleted_snapshots := deleted_snapshots + 1;
  END LOOP;

  FOR candidate IN
    SELECT o.sha256 FROM codethread.source_object o
    WHERE NOT EXISTS (
        SELECT 1 FROM codethread.snapshot_file f WHERE f.content_hash=o.sha256
      )
      AND NOT EXISTS (
        SELECT 1 FROM codethread.scan_input_file i WHERE i.content_hash=o.sha256
      )
    ORDER BY o.created_at,o.sha256
    LIMIT p_source_limit FOR UPDATE OF o SKIP LOCKED
  LOOP
    IF NOT pg_try_advisory_xact_lock(1919606128, hashtext(candidate.sha256)) THEN
      CONTINUE;
    END IF;
    BEGIN
      DELETE FROM codethread.source_object o
        WHERE o.sha256=candidate.sha256
          AND NOT EXISTS (
            SELECT 1 FROM codethread.snapshot_file f WHERE f.content_hash=o.sha256
          )
          AND NOT EXISTS (
            SELECT 1 FROM codethread.scan_input_file i WHERE i.content_hash=o.sha256
          );
      IF FOUND THEN
        deleted_sources := deleted_sources + 1;
      END IF;
    EXCEPTION WHEN foreign_key_violation THEN
      NULL;
    END;
  END LOOP;
  RETURN NEXT;
END $$;
REVOKE ALL ON FUNCTION codethread.prune_inactive_data(timestamptz,integer,integer,integer) FROM PUBLIC;
