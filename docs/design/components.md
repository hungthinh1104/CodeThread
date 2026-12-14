# CodeThread component composition contract

This contract governs the Investigation Workspace React application in
`packages/investigation-workspace` (`CT-WORKSPACE-001B`, `ADR-0011`, `ADR-0013`,
`ADR-0014`). Keep components grounded in validated contracts and Warm Graphite
tokens.

## Layering

**Screen → Feature → Domain → Primitive → Tokens.**

- **Screen** owns repositoryId, scanJobId, projectId, snapshotId, deep links and
  screen layout.
- **Feature** owns query/filter/selection, request sequence, retry and loading;
  consumes typed feature adapters.
- **Domain** receives a validated read model, and renders
  identities/status/evidence. No fetch, DB or source parsing.
- **Primitive** owns style, basic keyboard semantics, aria and local disclosure;
  no graph/scan knowledge.
- **Token** provides visual values only.

Presentation imports must not reach backend, SQL, compiler AST internals or
other feature private state. Never display untrusted source through innerHTML.

## Strict composition rules

1. **Single owner per state.** Do not mirror URL/snapshot state inside multiple
   sibling components.
2. **Explicit layout slots.** InvestigationShell has `explorer`, `toolbar`,
   `main`, `inspector`; Pane has `heading`, `actions`, `body`, `footer`. No
   universal Card for unrelated semantic content.
3. **Separate semantic types.** ScanStatus =
   queued/running/succeeded/failed/cancelled; ResolutionStatus =
   exact/unresolved/ambiguous/unsupported; CoverageSummary = per-capability
   coverage; TruncationNotice = query truncation metadata. Never accept one
   general `status: string`.
4. **No color-only truth.** Text distinguishes relation kind, resolution,
   completeness, failure, focus and selection. CALLS/REFERENCES must not be
   inferred from CSS.
5. **No fabricated nodes.** TraceCanvas draws only returned graph
   endpoints/relations. An unknown target is unknown; no invented target node or
   execution path.
6. **Async isolation.** Every response must match context identity and latest
   request sequence; stale successes _and errors_ are discarded. Cancellation is
   insufficient on its own.
7. **Bounded and accessible.** Graph has list alternative. Pagination and
   truncation messages remain explicit. Use native button/inputs; do not hide
   focus.
8. **Controlled slots, not boolean explosion.** Prefer narrow variants and typed
   callbacks. Split components if props encode unrelated screen roles.
9. **State matrix.** Each feature handles idle, loading, success, empty,
   partial, unsupported, error, retry, expired. Missing evidence never silently
   substitutes worktree source.
10. **Shared promotion.** Two real call sites or one stable platform primitive.
    Identical appearance does not imply identical business semantics.
11. **Failure tests.** Verify wrong snapshot, stale response, missing evidence,
    source hash mismatch, empty/partial graph, long paths and keyboard/focus
    behavior.

## Implemented component inventory (`packages/investigation-workspace`)

- Shared chrome & primitives: `AppHeader`, `AppStatusBar`, `ThemeSwitcher`,
  `ScanStateBadge`, `HealthSummary`, `CodeExcerpt`.
- Investigation feature: `InvestigationWorkspace`, `ExplorerRegion`,
  `ContextSection`, `MainRegion`, `SourcePanel` (verified excerpt + `Full file`
  toggle), `TracePanel`, `TraceGraph`, `PathsPanel`, `TestsPanel` (static
  Jest/Vitest test trace), `NotesPanel` (opt-in AI notes), `EvidenceInspector`.
- Repository & scan screens: `RepositoriesScreen`, `RepositoryScansPanel` (local
  repository intake + scan queuing), `ScanDetailScreen` (status polling +
  cancellation), `ScanArtifactsPanel` (project contexts + filterable input
  files).

See [investigation-workspace.md](./investigation-workspace.md) for loopback BFF
bounds, async identity rules, and visual verification requirements.
