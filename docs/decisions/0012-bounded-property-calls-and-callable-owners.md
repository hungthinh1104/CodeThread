# ADR-0012: Bounded class-method property calls and top-level const callable owners

Status: accepted for the local V1 semantic expansion, 2026-12-01.

## Context

`CT-INDEX-001A/B` indexed named `FunctionDeclaration`s and body-bearing
identifier-named `MethodDeclaration`s, supporting direct identifier `CALLS` and
narrow method-property argument `REFERENCES`. Two high-value static TypeScript
patterns remained unsupported:

1. Direct method invocations on class instances and `this` (for example
   `todoManager.findAll(vUser.id)` or `this.validate()`), preventing
   source-backed controller-to-model traces.
2. Module-scope `const` arrow and function-expression declarations (for example
   `export const formatUser = (u: User) => ...`), which are idiomatic in modern
   TypeScript codebases.

Expanding static extraction must preserve `CT-DB-005` (no fabricated exact
targets), `CT-DB-006` (distinct call occurrences), `CT-DB-007` (verified source
evidence), and non-reparenting of inline callbacks.

## Decision

1. **Bounded class-method property `CALLS`**:
   - Admit non-computed, non-optional `PropertyAccessExpression` call sites
     (`receiver.method(...)`, `this.method(...)`) when TypeScript resolves
     `expression.name` to exactly one declaration, and that declaration is a
     body-bearing, identifier-named `MethodDeclaration` whose parent is a
     `ClassLikeDeclaration` inside the pinned source closure.
   - Reject overloads, accessors, multi-declaration unions/ambiguities,
     interface/abstract declarations without implementation, object-literal
     methods, optional chaining (`?.()`), computed calls (`obj[k]()`), and
     declarations with overlapping header/call-site compiler errors. Those sites
     retain explicit `ambiguous`, `unresolved`, or `unsupported` diagnostics.
2. **Module-scope `const` arrow and function-expression callables**:
   - Index top-level `VariableDeclaration` bindings (`const` inside a
     `SourceFile`) whose identifier name binds directly to a single body-bearing
     `ArrowFunction` or `FunctionExpression` as `kind: 'function'` symbols
     anchored at the `VariableDeclaration` span.
   - Allow these bindings as both call/reference owners and direct-call targets
     (local or named relative/project imports, excluding re-exports, mutable
     `let`/`var` bindings, and compiler-error-tainted headers).
   - Keep nested local arrows/function expressions and anonymous inline
     callbacks outside owned exact edges so calls inside callbacks are never
     falsely reparented to an enclosing function or method.
3. **Explicit capability disclosure**:
   - Publish `property_calls.v1: 'partial'` and `arrow_functions.v1: 'partial'`
     in `coverageByCapability`.

## Consequences

- Route-to-controller-to-model traces (such as `todoRouter` → `ToDoController` →
  `ToDoManager`) resolve end-to-end with verified static evidence.
- Existing `CT-INDEX-001A/B` non-fabrication, object-literal, overload, and
  inline-callback non-reparenting invariants remain intact.
- Static method calls still do not prove runtime receiver identity, subclass
  override absence, or execution.
