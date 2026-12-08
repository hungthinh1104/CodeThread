# ADR-0014: Local Workspace repository intake, scan control, and verified full-file source

Status: accepted for the local single-developer V1 Investigation Workspace,
2026-12-01.

## Context

`ADR-0009` restricted the Investigation Workspace BFF to read-only repository
and scan inspection, requiring developers to call the loopback backend API
externally to register local repositories, submit scans, or cancel active scans.
In addition, `SourcePanel` could display only bounded declaration excerpts,
limiting code reading around a symbol's call sites.

## Decision

1. **Verified full-file source endpoint
   (`GET /v1/scans/:id/projects/:projectId/files/content?path=...`)**:
   - Read bytes exclusively from `codethread.source_object` joined to
     `codethread.snapshot_file` under the scan advisory lock and snapshot read
     protection (`withScanRead` + `protectSnapshotRead`).
   - Reject unsafe paths (`snapshotPathSchema`), enforce a `256 KiB` file cap
     (`413 FILE_TOO_LARGE`), re-verify raw
     `SHA-256 === snapshot_file.content_hash`, and decode strict UTF-8 with zero
     working-tree fallback.
   - Expose through the scan-cookie-authenticated BFF operation
     `POST /api/workspace/file-content`, paired with an **Excerpt / Full file**
     toggle in `SourcePanel` that highlights the active declaration line range.
2. **Loopback-only BFF repository intake and scan control**:
   - Allowlist three explicit same-origin POST handlers in the local Workspace
     BFF:
     - `POST /api/repositories` (`{ locator }`) → backend
       `POST /v1/repositories`
     - `POST /api/repositories/:id/scans` (`{ revision }`) → backend
       `POST /v1/repositories/:id/scans` with a server-generated UUID
       `idempotencyKey`
     - `POST /api/scans/:id/cancel` (empty body) → backend
       `POST /v1/scans/:id/cancel`
   - Require exact loopback `Host`, same-origin `Origin`, strict JSON schema
     validation, `Cache-Control: no-store`, and `@codethread/contracts` response
     validation. Keep `CODETHREAD_API_TOKEN` and `CODETHREAD_ALLOWED_REPO_ROOT`
     strictly server-side.
   - Surface compact local controls on `/repositories` (register repository,
     queue scan) and `/scans/[scanId]` (cancel queued/running scan).

## Consequences

- A single developer can complete the full local workflow (register local repo →
  scan revision → inspect full verified files, call/reference traces, and static
  test traces) inside the loopback Workspace without external `curl` commands.
- Multi-user tenancy, remote hosting, and production deployment remain gated out
  of scope.
