import ts from 'typescript';
import type {
  AnalysisFile,
  CodeSymbol,
  Diagnostic,
  SourceEvidence,
  TestCase,
  TestCodeLink,
  TestStep,
} from '@codethread/code-model';
import { hash, identity } from './identity.js';

export interface TestExtractionContext {
  readonly snapshotId: string;
  readonly checker: ts.TypeChecker;
  readonly sourceFiles: readonly ts.SourceFile[];
  readonly files: ReadonlyMap<string, AnalysisFile>;
  readonly declarations: ReadonlyMap<ts.FunctionDeclaration, CodeSymbol>;
  readonly methods: ReadonlyMap<ts.MethodDeclaration, CodeSymbol>;
  readonly constCallables: ReadonlyMap<ts.VariableDeclaration, CodeSymbol>;
  readonly written: ReadonlySet<ts.Symbol>;
  readonly evidence: (
    file: ts.SourceFile,
    start: number,
    end: number,
  ) => SourceEvidence;
  readonly hasErrors: (node: ts.Node) => boolean;
  readonly hasBindingErrors: (
    declaration:
      ts.FunctionDeclaration | ts.MethodDeclaration | ts.VariableDeclaration,
  ) => boolean;
  readonly diagnostics: Diagnostic[];
  readonly limits?: {
    readonly maxTests: number;
    readonly maxSteps: number;
    readonly maxLinks: number;
    readonly maxEvidence: number;
    readonly maxDiagnostics: number;
  };
  readonly currentEvidenceCount?: () => number;
}

export interface TestExtractionResult {
  readonly tests: TestCase[];
  readonly testSteps: TestStep[];
  readonly testLinks: TestCodeLink[];
  readonly exceeded: boolean;
}

type HookPhase = 'beforeAll' | 'beforeEach' | 'afterEach' | 'afterAll';
type StepPhase = TestStep['phase'];

interface HookRecord {
  phase: HookPhase;
  body: ts.Block;
}

const SUITE_NAMES = new Set(['describe']);
const TEST_NAMES = new Set(['it', 'test']);
const HOOK_NAMES = new Set<HookPhase>([
  'beforeAll',
  'beforeEach',
  'afterEach',
  'afterAll',
]);

function unwrapParens(expression: ts.Expression): ts.Expression {
  while (ts.isParenthesizedExpression(expression))
    expression = expression.expression;
  return expression;
}

function staticTitle(expression: ts.Expression | undefined): {
  name: string;
  isStatic: boolean;
} {
  if (!expression) return { name: '<unnamed test>', isStatic: false };
  const unwrapped = unwrapParens(expression);
  if (
    ts.isStringLiteral(unwrapped) ||
    ts.isNoSubstitutionTemplateLiteral(unwrapped)
  ) {
    const trimmed = unwrapped.text.trim();
    return {
      name: trimmed.length ? trimmed.slice(0, 1024) : '<empty>',
      isStatic: true,
    };
  }
  return {
    name: unwrapped.getText().trim().slice(0, 256) || '<dynamic>',
    isStatic: false,
  };
}

function extractCallbackBlock(
  expression: ts.Expression | undefined,
): ts.Block | undefined {
  if (!expression) return undefined;
  const unwrapped = unwrapParens(expression);
  if (
    (ts.isArrowFunction(unwrapped) || ts.isFunctionExpression(unwrapped)) &&
    ts.isBlock(unwrapped.body)
  )
    return unwrapped.body;
  return undefined;
}

function matchTestCall(node: ts.CallExpression): {
  kind: 'suite' | 'test' | 'hook';
  baseName: string;
  baseIdent: ts.Identifier;
  parameterized: boolean;
  titleExpr?: ts.Expression | undefined;
  callbackExpr?: ts.Expression | undefined;
} | null {
  if (node.questionDotToken) return null;
  const expr = unwrapParens(node.expression);
  if (ts.isPropertyAccessChain(expr)) return null;
  // Pattern: it.each(...)(name, fn), it.skipIf(cond)(name, fn), describe.runIf(cond)(name, fn)
  if (
    ts.isCallExpression(expr) &&
    !expr.questionDotToken &&
    ts.isPropertyAccessExpression(expr.expression) &&
    !ts.isPropertyAccessChain(expr.expression) &&
    (expr.expression.name.text === 'each' ||
      expr.expression.name.text === 'skipIf' ||
      expr.expression.name.text === 'runIf') &&
    ts.isIdentifier(expr.expression.expression)
  ) {
    const baseIdent = expr.expression.expression;
    const baseName = baseIdent.text;
    const isEach = expr.expression.name.text === 'each';
    if (TEST_NAMES.has(baseName)) {
      return {
        kind: 'test',
        baseName,
        baseIdent,
        parameterized: isEach,
        titleExpr: node.arguments[0],
        callbackExpr: node.arguments[1],
      };
    }
    if (SUITE_NAMES.has(baseName)) {
      return {
        kind: 'suite',
        baseName,
        baseIdent,
        parameterized: isEach,
        titleExpr: node.arguments[0],
        callbackExpr: node.arguments[1],
      };
    }
  }
  let baseIdent: ts.Identifier | undefined;
  if (ts.isIdentifier(expr)) {
    baseIdent = expr;
  } else if (
    ts.isPropertyAccessExpression(expr) &&
    ts.isIdentifier(expr.expression) &&
    (expr.name.text === 'only' ||
      expr.name.text === 'skip' ||
      expr.name.text === 'concurrent' ||
      expr.name.text === 'skipIf' ||
      expr.name.text === 'runIf')
  ) {
    baseIdent = expr.expression;
  }
  if (!baseIdent) return null;
  const baseName = baseIdent.text;
  if (SUITE_NAMES.has(baseName)) {
    return {
      kind: 'suite',
      baseName,
      baseIdent,
      parameterized: false,
      titleExpr: node.arguments[0],
      callbackExpr: node.arguments[1],
    };
  }
  if (TEST_NAMES.has(baseName)) {
    return {
      kind: 'test',
      baseName,
      baseIdent,
      parameterized: false,
      titleExpr: node.arguments[0],
      callbackExpr: node.arguments[1],
    };
  }
  if (HOOK_NAMES.has(baseName as HookPhase)) {
    return {
      kind: 'hook',
      baseName,
      baseIdent,
      parameterized: false,
      callbackExpr: node.arguments[0],
    };
  }
  return null;
}

function isLocalProductionImpl(
  ctx: TestExtractionContext,
  ident: ts.Identifier,
): boolean {
  let symbol = ctx.checker.getSymbolAtLocation(ident);
  if (!symbol) return false;
  if (symbol.flags & ts.SymbolFlags.Alias) {
    symbol = ctx.checker.getAliasedSymbol(symbol);
  }
  const decls = symbol.declarations ?? [];
  return decls.some((decl) => {
    const sf = decl.getSourceFile();
    if (!ctx.files.has(sf.fileName)) return false;
    if (ts.isFunctionDeclaration(decl) && decl.body !== undefined) return true;
    if (ts.isVariableDeclaration(decl) && decl.initializer !== undefined)
      return true;
    if (ts.isParameter(decl)) return true;
    return false;
  });
}

function isMockCall(node: ts.CallExpression): boolean {
  if (node.questionDotToken) return false;
  const expr = unwrapParens(node.expression);
  if (
    ts.isPropertyAccessExpression(expr) &&
    !ts.isPropertyAccessChain(expr) &&
    ts.isIdentifier(expr.expression) &&
    (expr.expression.text === 'jest' || expr.expression.text === 'vi') &&
    (expr.name.text === 'mock' ||
      expr.name.text === 'spyOn' ||
      expr.name.text === 'fn' ||
      expr.name.text === 'doMock')
  )
    return true;
  return false;
}

function hasExpectRoot(expr: ts.Expression): boolean {
  let cur = unwrapParens(expr);
  while (true) {
    if (ts.isIdentifier(cur) && cur.text === 'expect') return true;
    if (ts.isPropertyAccessExpression(cur)) {
      cur = unwrapParens(cur.expression);
      continue;
    }
    if (ts.isCallExpression(cur)) {
      cur = unwrapParens(cur.expression);
      continue;
    }
    return false;
  }
}

function isAssertionCall(node: ts.CallExpression): boolean {
  if (node.questionDotToken) return false;
  const expr = unwrapParens(node.expression);
  if (hasExpectRoot(expr)) return true;
  if (
    ts.isPropertyAccessExpression(expr) &&
    !ts.isPropertyAccessChain(expr) &&
    ts.isIdentifier(expr.expression) &&
    expr.expression.text === 'assert'
  )
    return true;
  return false;
}

function resolveProductionTarget(
  ctx: TestExtractionContext,
  expression: ts.Expression,
  callNode: ts.Node,
):
  | { status: 'exact'; target: CodeSymbol }
  | { status: 'ambiguous' | 'unresolved'; code: string }
  | null {
  const expr = unwrapParens(expression);
  if (ts.isIdentifier(expr)) {
    let symbol = ctx.checker.getSymbolAtLocation(expr);
    if (!symbol) return null;
    const importBinding =
      symbol.flags & ts.SymbolFlags.Alias
        ? symbol.declarations?.[0]
        : undefined;
    if (symbol.flags & ts.SymbolFlags.Alias) {
      symbol = ctx.checker.getAliasedSymbol(symbol);
    }
    const decls = symbol.declarations ?? [];
    if (decls.length === 1) {
      const decl = decls[0]!;
      if (ts.isFunctionDeclaration(decl)) {
        const target = ctx.declarations.get(decl);
        if (!target) return null;
        if (ctx.written.has(symbol)) return null;
        if (
          ctx.hasErrors(callNode) ||
          ctx.hasBindingErrors(decl) ||
          (importBinding !== undefined && ctx.hasErrors(importBinding))
        )
          return { status: 'unresolved', code: 'INVALID_BINDING' };
        return { status: 'exact', target };
      }
      if (ts.isVariableDeclaration(decl)) {
        const target = ctx.constCallables.get(decl);
        if (!target) return null;
        if (ctx.written.has(symbol)) return null;
        if (
          ctx.hasErrors(callNode) ||
          ctx.hasBindingErrors(decl) ||
          (importBinding !== undefined && ctx.hasErrors(importBinding))
        )
          return { status: 'unresolved', code: 'INVALID_BINDING' };
        return { status: 'exact', target };
      }
    }
    const funcs = decls.filter(
      (d): d is ts.FunctionDeclaration =>
        ts.isFunctionDeclaration(d) && !!d.body,
    );
    if (funcs.length > 1)
      return { status: 'ambiguous', code: 'TARGET_AMBIGUOUS' };
    return null;
  }
  if (ts.isPropertyAccessExpression(expr) && !ts.isPropertyAccessChain(expr)) {
    const member = ctx.checker.getSymbolAtLocation(expr.name);
    const decls = member?.declarations ?? [];
    const classMethods = decls.filter(
      (d): d is ts.MethodDeclaration =>
        ts.isMethodDeclaration(d) && ts.isClassLike(d.parent),
    );
    if (classMethods.length === 1 && decls.length === 1) {
      const decl = classMethods[0]!;
      const target = ctx.methods.get(decl);
      if (!target) return null;
      if (ctx.hasErrors(callNode) || ctx.hasBindingErrors(decl))
        return { status: 'unresolved', code: 'INVALID_BINDING' };
      return { status: 'exact', target };
    }
    if (classMethods.length > 1) {
      const sameClass = classMethods.every(
        (d) => d.parent === classMethods[0]!.parent,
      );
      if (!sameClass) return { status: 'ambiguous', code: 'TARGET_AMBIGUOUS' };
    }
  }
  return null;
}

function classifyStep(
  statement: ts.Statement,
  phase: StepPhase,
  hasMock: boolean,
  hasAssertion: boolean,
  hasProductionLink: boolean,
): TestStep['kind'] {
  if (hasMock) return 'mock';
  if (hasAssertion) return 'assertion';
  if (ts.isIfStatement(statement) || ts.isSwitchStatement(statement))
    return 'condition';
  if (phase === 'afterEach' || phase === 'afterAll') return 'teardown';
  if (phase === 'beforeAll' || phase === 'beforeEach') return 'setup';
  if (hasProductionLink) return 'action';
  return 'setup';
}

/**
 * Pure static Jest/Vitest extractor (ADR-0013).
 * Never executes repository code or claims runtime execution/pass status.
 */
export function extractTests(ctx: TestExtractionContext): TestExtractionResult {
  const tests: TestCase[] = [];
  const testSteps: TestStep[] = [];
  const testLinks: TestCodeLink[] = [];
  let exceeded = false;
  const checkBudget = (): boolean => {
    if (exceeded) return false;
    const lim = ctx.limits;
    if (!lim) return true;
    if (
      tests.length > lim.maxTests ||
      testSteps.length > lim.maxSteps ||
      testLinks.length > lim.maxLinks ||
      (ctx.currentEvidenceCount?.() ?? 0) > lim.maxEvidence ||
      ctx.diagnostics.length > lim.maxDiagnostics
    ) {
      exceeded = true;
      return false;
    }
    return true;
  };
  const textOrder = (a: string, b: string) =>
    Buffer.compare(Buffer.from(a), Buffer.from(b));

  for (const file of ctx.sourceFiles) {
    if (!checkBudget()) break;
    const maybeMeta = ctx.files.get(file.fileName);
    if (!maybeMeta) continue;
    const sourceFileMeta: AnalysisFile = maybeMeta;

    function scanStatements(
      statements: readonly ts.Statement[],
      suitePath: readonly string[],
      inheritedHooks: readonly HookRecord[],
    ): void {
      if (!checkBudget()) return;
      const localHooks: HookRecord[] = [];
      for (const stmt of statements) {
        if (!ts.isExpressionStatement(stmt)) continue;
        const expr = unwrapParens(stmt.expression);
        if (!ts.isCallExpression(expr)) continue;
        const matched = matchTestCall(expr);
        if (
          !matched ||
          matched.kind !== 'hook' ||
          isLocalProductionImpl(ctx, matched.baseIdent)
        )
          continue;
        const block = extractCallbackBlock(matched.callbackExpr);
        if (block) {
          localHooks.push({
            phase: matched.baseName as HookPhase,
            body: block,
          });
        }
      }
      const activeHooks = [...inheritedHooks, ...localHooks];

      for (const stmt of statements) {
        if (!checkBudget()) return;
        if (!ts.isExpressionStatement(stmt)) continue;
        const expr = unwrapParens(stmt.expression);
        if (!ts.isCallExpression(expr)) continue;
        const matched = matchTestCall(expr);
        if (!matched || isLocalProductionImpl(ctx, matched.baseIdent)) continue;
        if (matched.kind === 'suite') {
          const block = extractCallbackBlock(matched.callbackExpr);
          if (!block) continue;
          const title = staticTitle(matched.titleExpr);
          const nextSuitePath =
            suitePath.length < 64 ? [...suitePath, title.name] : suitePath;
          scanStatements(block.statements, nextSuitePath, activeHooks);
          continue;
        }
        if (matched.kind !== 'test') continue;
        const block = extractCallbackBlock(matched.callbackExpr);
        if (!block) continue;
        if (ctx.limits && tests.length >= ctx.limits.maxTests) {
          exceeded = true;
          return;
        }

        const title = staticTitle(matched.titleExpr);
        const start = expr.getStart(file);
        const end = expr.end;
        const declEvidence = ctx.evidence(file, start, end);
        const testKey =
          'test:v1:' +
          hash(
            JSON.stringify([
              sourceFileMeta.path,
              start,
              end,
              suitePath,
              title.name,
            ]),
          );
        const testId = identity('test', [ctx.snapshotId, testKey]);
        const parameterization: TestCase['parameterization'] =
          matched.parameterized
            ? title.isStatic
              ? 'static'
              : 'dynamic'
            : title.isStatic
              ? 'none'
              : 'dynamic';
        const rawCaseKey = `${sourceFileMeta.path}:${declEvidence.range.start.line}:${declEvidence.range.start.column}`;
        const boundedCaseKey =
          rawCaseKey.length > 1024 ? `case:${hash(rawCaseKey)}` : rawCaseKey;
        const testCase: TestCase = {
          snapshotId: ctx.snapshotId,
          id: testId,
          key: testKey,
          fileId: sourceFileMeta.id,
          filePath: sourceFileMeta.path,
          name: title.name,
          suitePath: [...suitePath],
          range: declEvidence.range,
          declarationEvidenceId: declEvidence.id,
          parameterization,
          caseKey: parameterization === 'none' ? null : boundedCaseKey,
        };
        tests.push(testCase);

        let ordinal = 0;
        const emitPhaseBlock = (phase: StepPhase, phaseBlock: ts.Block) => {
          for (const statement of phaseBlock.statements) {
            if (!checkBudget()) return;
            if (ctx.limits && testSteps.length >= ctx.limits.maxSteps) {
              exceeded = true;
              return;
            }
            const stmtStart = statement.getStart(file);
            const stmtEnd = statement.end;
            const stepEvidence = ctx.evidence(file, stmtStart, stmtEnd);
            const stepKey =
              'step:v1:' +
              hash(
                JSON.stringify([testKey, phase, ordinal, stmtStart, stmtEnd]),
              );
            const stepId = identity('step', [ctx.snapshotId, stepKey]);

            let hasMock = false;
            let hasAssertion = false;
            const pendingLinks: {
              kind: TestCodeLink['kind'];
              siteStart: number;
              siteEnd: number;
              resolved: NonNullable<ReturnType<typeof resolveProductionTarget>>;
            }[] = [];

            const visitStmt = (node: ts.Node, inAssert: boolean): void => {
              // Do not attribute calls inside uncalled closures or mock factory callbacks.
              if (ts.isFunctionLike(node)) return;
              if (ts.isCallExpression(node)) {
                const mock = isMockCall(node);
                const assertion = isAssertionCall(node);
                if (mock) hasMock = true;
                if (assertion) hasAssertion = true;

                // Spy mock target: jest.spyOn(obj, 'method') / vi.spyOn(obj, 'method')
                const unwrappedExpr = unwrapParens(node.expression);
                if (
                  mock &&
                  ts.isPropertyAccessExpression(unwrappedExpr) &&
                  !ts.isPropertyAccessChain(unwrappedExpr) &&
                  unwrappedExpr.name.text === 'spyOn' &&
                  node.arguments.length >= 2 &&
                  ts.isStringLiteral(node.arguments[1]!)
                ) {
                  const objType = ctx.checker.getTypeAtLocation(
                    node.arguments[0]!,
                  );
                  const prop = objType.getProperty(node.arguments[1]!.text);
                  const decls = prop?.declarations ?? [];
                  const methods = decls.filter(
                    (d): d is ts.MethodDeclaration =>
                      ts.isMethodDeclaration(d) && ts.isClassLike(d.parent),
                  );
                  if (methods.length === 1 && decls.length === 1) {
                    const target = ctx.methods.get(methods[0]!);
                    if (target) {
                      pendingLinks.push({
                        kind: 'mocks',
                        siteStart: node.getStart(file),
                        siteEnd: node.end,
                        resolved:
                          ctx.hasErrors(node) ||
                          ctx.hasBindingErrors(methods[0]!)
                            ? { status: 'unresolved', code: 'INVALID_BINDING' }
                            : { status: 'exact', target },
                      });
                    }
                  }
                } else if (!mock && !assertion && !node.questionDotToken) {
                  const resolved = resolveProductionTarget(
                    ctx,
                    node.expression,
                    node,
                  );
                  if (resolved) {
                    pendingLinks.push({
                      kind: inAssert ? 'asserts_about' : 'calls',
                      siteStart: node.getStart(file),
                      siteEnd: node.end,
                      resolved,
                    });
                  }
                }
                const nextAssert = inAssert || assertion;
                ts.forEachChild(node, (child) => visitStmt(child, nextAssert));
                return;
              }
              ts.forEachChild(node, (child) => visitStmt(child, inAssert));
            };
            visitStmt(statement, false);

            const stepKind = classifyStep(
              statement,
              phase,
              hasMock,
              hasAssertion,
              pendingLinks.length > 0,
            );
            testSteps.push({
              snapshotId: ctx.snapshotId,
              id: stepId,
              key: stepKey,
              testId,
              parentStepId: null,
              kind: stepKind,
              phase,
              syntaxOrdinal: ordinal++,
              sourceEvidenceId: stepEvidence.id,
              evidenceIds: [stepEvidence.id],
            });

            const seenSites = new Set<string>();
            for (const item of pendingLinks) {
              if (!checkBudget()) return;
              if (ctx.limits && testLinks.length >= ctx.limits.maxLinks) {
                exceeded = true;
                return;
              }
              if (item.siteStart < stmtStart || item.siteEnd > stmtEnd)
                continue;
              const dedupe = `${item.kind}:${item.siteStart}:${item.siteEnd}`;
              if (seenSites.has(dedupe)) continue;
              seenSites.add(dedupe);
              const siteEvidence = ctx.evidence(
                file,
                item.siteStart,
                item.siteEnd,
              );
              const linkKey =
                'test-link:v1:' +
                hash(
                  JSON.stringify([
                    stepKey,
                    item.kind,
                    item.siteStart,
                    item.siteEnd,
                  ]),
                );
              const linkId = identity('test-link', [ctx.snapshotId, linkKey]);
              if (item.resolved.status === 'exact') {
                const support = [
                  ...new Set([
                    siteEvidence.id,
                    stepEvidence.id,
                    item.resolved.target.declarationEvidenceId,
                  ]),
                ];
                testLinks.push({
                  snapshotId: ctx.snapshotId,
                  id: linkId,
                  key: linkKey,
                  testId,
                  stepId,
                  kind: item.kind,
                  siteEvidenceId: siteEvidence.id,
                  resolution: {
                    status: 'exact',
                    targetId: item.resolved.target.id,
                    evidenceIds: support,
                  },
                });
              } else {
                const diag: Diagnostic = {
                  snapshotId: ctx.snapshotId,
                  id: identity('diagnostic', [
                    ctx.snapshotId,
                    sourceFileMeta.id,
                    siteEvidence.range.start.offset,
                    siteEvidence.range.end.offset,
                    item.resolved.code,
                    linkKey,
                  ]),
                  code: item.resolved.code,
                  severity: 'warning',
                  message: item.resolved.code,
                  fileId: sourceFileMeta.id,
                  filePath: sourceFileMeta.path,
                  range: siteEvidence.range,
                };
                ctx.diagnostics.push(diag);
                testLinks.push({
                  snapshotId: ctx.snapshotId,
                  id: linkId,
                  key: linkKey,
                  testId,
                  stepId,
                  kind: item.kind,
                  siteEvidenceId: siteEvidence.id,
                  resolution: {
                    status: item.resolved.status,
                    targetId: null,
                    evidenceIds: [
                      ...new Set([siteEvidence.id, stepEvidence.id]),
                    ],
                    diagnosticIds: [diag.id],
                  },
                });
              }
            }
          }
        };

        for (const hook of activeHooks.filter((h) => h.phase === 'beforeAll'))
          emitPhaseBlock('beforeAll', hook.body);
        for (const hook of activeHooks.filter((h) => h.phase === 'beforeEach'))
          emitPhaseBlock('beforeEach', hook.body);
        emitPhaseBlock('testBody', block);
        for (const hook of activeHooks.filter((h) => h.phase === 'afterEach'))
          emitPhaseBlock('afterEach', hook.body);
        for (const hook of activeHooks.filter((h) => h.phase === 'afterAll'))
          emitPhaseBlock('afterAll', hook.body);
      }
    }

    scanStatements(file.statements, [], []);
  }

  tests.sort(
    (a, b) =>
      textOrder(a.filePath, b.filePath) ||
      a.range.start.offset - b.range.start.offset ||
      textOrder(a.key, b.key),
  );
  return { tests, testSteps, testLinks, exceeded };
}
