-- Additive column for explicit bounded subsystem scanning on large repositories.
ALTER TABLE codethread.scan_job
  ADD COLUMN IF NOT EXISTS path_prefixes TEXT[] NULL;
