# ADR-0013: Static Jest/Vitest test extraction and visual test-to-code trace

Status: accepted for the local V1 Visual Test Trace capability, 2026-12-01.

## Context

CodeThread's academic thesis title is **Code Comprehension Enhancement using
Visual Test Trace**, and `@codethread/code-model` / `@codethread/contracts`
already define `TestCase`, `TestStep`, `TestCodeLink`, `ListTests`,
`GetTestTrace`, `RelatedProductionSymbols`, and `FindTestsForSymbol`. However,
no static test extractor, trace-engine query implementation, backend route, or
Workspace test-trace presentation existed.

Any test-trace implementation must preserve `CT-CORE-004` (never execute
analyzed repository tests or install dependencies), `CT-DB-005` (no fabricated
targets), `CT-DB-008` (static syntax/semantic links never claim runtime
execution or passing assertions), and code-first operation (`ADR-0003`: tests
remain optional supporting evidence).

## Decision

1. **Pure static Jest/Vitest extractor
   (`packages/symbol-indexer/src/extract-tests.ts`)**:
   - Statically extract `describe`, `it`, `test`, `beforeAll`, `beforeEach`,
     `afterEach`, and `afterAll` blocks (including `.only`, `.skip`, and `.each`
     markers) using only the pinned TypeScript AST and TypeChecker.
   - Emit `TestStep` rows per statement across phases (`beforeAll`,
     `beforeEach`, `testBody`, `afterEach`, `afterAll`) with deterministic
     `syntaxOrdinal`, classified as `setup`, `action`, `mock`, `assertion`,
     `condition`, or `teardown`.
   - Emit `TestCodeLink` rows (`calls`, `references`, `mocks`, `asserts_about`)
     bound strictly to `SourceEvidence` inside the owning `TestStep`, resolving
     exact targets only when TypeScript proves a single indexed production
     symbol; unknown/dynamic targets remain non-exact with explicit diagnostics.
   - Set `coverageByCapability['test_behavior.v1']` to `'partial'` when static
     tests are extracted and `'not_analyzed'` otherwise. Omit optional `tests`,
     `testSteps`, and `testLinks` fields when no tests are present so code-only
     snapshots remain byte-for-byte unchanged.
2. **Trace-engine and backend query adapters**:
   - Implement `listTests`, `getTestTrace`, `relatedProductionSymbols`, and
     `findTestsForSymbol` on `createInvestigation()` in
     `@codethread/trace-engine`, validated through the existing
     `@codethread/contracts` request-aware parsers.
   - Persist test facts inside `repository_snapshot.facts_json` (without
     altering existing migrations `001`–`007`) and expose validated
     snapshot-scoped routes `POST /v1/scans/:id/projects/:projectId/tests`,
     `.../test-trace`, and `.../symbol-tests`.
3. **Visual Test Trace presentation (`packages/investigation-workspace`)**:
   - Add a `Tests` tab inside the Investigation Workspace displaying filterable
     tests, a phased static `TestStep` timeline with linked production symbols,
     reverse tests-for-symbol lookup, and clickable verified `SourceEvidence`,
     always labeled as static evidence that does not prove execution or test
     pass/fail status.

## Consequences

- Both code-first and test-to-code investigations share one verified snapshot
  and evidence model.
- Existing snapshots, code-only fixtures, and PostgreSQL migrations `001`–`007`
  remain backward-compatible.
- Dynamic test generators, custom test wrappers, and runtime execution traces
  remain explicitly outside static coverage.
