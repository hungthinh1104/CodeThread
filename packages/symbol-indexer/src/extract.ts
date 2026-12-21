import ts from 'typescript';
import {
  createSourcePositionIndex,
  analysisResourceLimits,
} from '@codethread/code-model';
import type {
  AnalysisFacts,
  AnalysisObservation,
  CodeRelation,
  CodeSymbol,
  Diagnostic,
  SourceEvidence,
} from '@codethread/code-model';
import type { WorkerOutput } from './protocol.js';
import { hash, identity } from './identity.js';
import { extractTests } from './extract-tests.js';

type ReferenceArgument =
  ts.PropertyAccessExpression | ts.ElementAccessExpression;

type CallableInitializer = ts.ArrowFunction | ts.FunctionExpression;

function unwrapParens(expression: ts.Expression): ts.Expression {
  while (ts.isParenthesizedExpression(expression))
    expression = expression.expression;
  return expression;
}

function topLevelConstCallable(node: ts.Node):
  | {
      declaration: ts.VariableDeclaration;
      name: ts.Identifier;
      callable: CallableInitializer;
    }
  | undefined {
  if (!ts.isVariableDeclaration(node) || !ts.isIdentifier(node.name))
    return undefined;
  if (!node.initializer) return undefined;
  const list = node.parent;
  if (
    !ts.isVariableDeclarationList(list) ||
    (list.flags & ts.NodeFlags.Const) === 0
  )
    return undefined;
  const statement = list.parent;
  if (!ts.isVariableStatement(statement) || !ts.isSourceFile(statement.parent))
    return undefined;
  const unwrapped = unwrapParens(node.initializer);
  if (
    (ts.isArrowFunction(unwrapped) || ts.isFunctionExpression(unwrapped)) &&
    unwrapped.body
  ) {
    return { declaration: node, name: node.name, callable: unwrapped };
  }
  return undefined;
}

function referenceArgument(
  expression: ts.Expression,
): ReferenceArgument | undefined {
  expression = unwrapParens(expression);
  if (
    ts.isPropertyAccessExpression(expression) ||
    ts.isElementAccessExpression(expression)
  )
    return expression;
  return undefined;
}

export function extractFacts(
  program: ts.Program,
  base: AnalysisFacts,
  root: string,
  limits = analysisResourceLimits(),
  projectContext = false,
): WorkerOutput {
  const checker = program.getTypeChecker();
  const files = new Map(base.files.map((file) => [root + file.path, file]));
  const sourceFiles = program
    .getSourceFiles()
    .filter((file) => files.has(file.fileName))
    .sort((a, b) =>
      Buffer.compare(
        Buffer.from(files.get(a.fileName)!.path),
        Buffer.from(files.get(b.fileName)!.path),
      ),
    );
  const semanticDiagnosticFiles =
    projectContext && sourceFiles.length > limits.maxFullSemanticDiagnosticFiles
      ? collectSemanticDiagnosticFiles(sourceFiles, checker)
      : sourceFiles;
  let declarationCount = 0,
    callCount = 0,
    referenceCandidateCount = 0,
    decoratorCount = 0;
  const candidateWrittenNames = new Set<string>();
  for (const file of sourceFiles) {
    const stack: ts.Node[] = [file];
    while (stack.length) {
      const node = stack.pop()!;
      const callableBinding = topLevelConstCallable(node);
      if (ts.isFunctionDeclaration(node) && node.name && node.body) {
        candidateWrittenNames.add(node.name.text);
        if (++declarationCount > limits.maxDeclarations)
          return {
            ok: false,
            code: 'RESOURCE_LIMIT',
            message: 'Declaration limit exceeded',
          };
      } else if (callableBinding) {
        candidateWrittenNames.add(callableBinding.name.text);
        if (++declarationCount > limits.maxDeclarations)
          return {
            ok: false,
            code: 'RESOURCE_LIMIT',
            message: 'Declaration limit exceeded',
          };
      } else if (
        ts.isMethodDeclaration(node) &&
        ts.isIdentifier(node.name) &&
        node.body &&
        ++declarationCount > limits.maxDeclarations
      ) {
        return {
          ok: false,
          code: 'RESOURCE_LIMIT',
          message: 'Declaration limit exceeded',
        };
      }
      if (ts.isImportSpecifier(node)) {
        candidateWrittenNames.add(node.name.text);
      }
      if (ts.isCallExpression(node) && ++callCount > limits.maxCallSites)
        return {
          ok: false,
          code: 'RESOURCE_LIMIT',
          message: 'Relationship site limit exceeded',
        };
      if (ts.isCallExpression(node))
        for (const argument of node.arguments)
          if (
            referenceArgument(argument) &&
            ++referenceCandidateCount > limits.maxReferenceSites
          )
            return {
              ok: false,
              code: 'RESOURCE_LIMIT',
              message: 'Reference site limit exceeded',
            };
      if (
        ts.isDecorator(node) &&
        ++decoratorCount > limits.maxUnsupportedSyntax
      )
        return {
          ok: false,
          code: 'RESOURCE_LIMIT',
          message: 'Unsupported syntax limit exceeded',
        };
      ts.forEachChild(node, (child) => {
        stack.push(child);
      });
    }
  }
  const positions = new Map<
    string,
    ReturnType<typeof createSourcePositionIndex>
  >();
  function getPositions(file: ts.SourceFile) {
    let index = positions.get(file.fileName);
    if (!index) {
      index = createSourcePositionIndex(file.text);
      positions.set(file.fileName, index);
    }
    return index;
  }
  const symbols: CodeSymbol[] = [],
    relations: CodeRelation[] = [],
    evidenceRefs: SourceEvidence[] = [],
    diagnostics: Diagnostic[] = [],
    observations: AnalysisObservation[] = [];
  const declarations = new Map<ts.FunctionDeclaration, CodeSymbol>(),
    methods = new Map<ts.MethodDeclaration, CodeSymbol>(),
    constCallables = new Map<ts.VariableDeclaration, CodeSymbol>(),
    callableOwners = new Map<CallableInitializer, CodeSymbol>();
  const evidences = new Map<string, SourceEvidence>();
  const errors = new Map<string, { starts: number[]; maxEnds: number[] }>();
  for (const file of semanticDiagnosticFiles) {
    const source = files.get(file.fileName)!;
    const semanticDiagnostics = program.getSemanticDiagnostics(file);
    let index: ReturnType<typeof createSourcePositionIndex> | undefined;
    const ranges: { start: number; end: number }[] = [];
    for (const [ordinal, diagnostic] of semanticDiagnostics.entries()) {
      if (diagnostic.category !== ts.DiagnosticCategory.Error) continue;
      index ??= getPositions(file);
      const start = Math.min(
        file.text.length,
        Math.max(0, diagnostic.start ?? 0),
      );
      const end = Math.min(
        file.text.length,
        start + Math.max(1, diagnostic.length ?? file.text.length),
      );
      ranges.push({ start, end });
      const code = 'TS_' + diagnostic.code;
      const rawMessage = ts.flattenDiagnosticMessageText(
        diagnostic.messageText,
        '\n',
      );
      const message =
        rawMessage.length > 4096 ? rawMessage.slice(0, 4095) + '…' : rawMessage;
      diagnostics.push({
        snapshotId: base.snapshotId,
        id: identity('compiler-diagnostic', [
          base.snapshotId,
          source.id,
          start,
          end,
          code,
          ordinal,
        ]),
        code,
        severity: 'error',
        message: message || code,
        fileId: source.id,
        filePath: source.path,
        range: { start: index.positionAt(start), end: index.positionAt(end) },
      });
      if (diagnostics.length > limits.maxCompilerDiagnostics)
        return {
          ok: false,
          code: 'RESOURCE_LIMIT',
          message: 'Compiler diagnostic limit exceeded',
        };
    }
    ranges.sort((a, b) => a.start - b.start || a.end - b.end);
    let maximum = -1;
    errors.set(file.fileName, {
      starts: ranges.map((range) => range.start),
      maxEnds: ranges.map((range) => (maximum = Math.max(maximum, range.end))),
    });
  }
  const contextDiagnostics =
    semanticDiagnosticFiles.length < sourceFiles.length
      ? [
          {
            code: 'SEMANTIC_DIAGNOSTICS_SCOPED',
            message: `Semantic diagnostics were checked for ${semanticDiagnosticFiles.length} of ${sourceFiles.length} source files involved in supported relationships.`,
          },
        ]
      : undefined;
  function hasErrorsInRange(
    file: ts.SourceFile,
    start: number,
    end: number,
  ): boolean {
    const ranges = errors.get(file.fileName);
    if (!ranges) return false;
    let low = 0,
      high = ranges.starts.length;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if (ranges.starts[middle]! < end) low = middle + 1;
      else high = middle;
    }
    return low > 0 && ranges.maxEnds[low - 1]! > start;
  }
  function hasErrors(node: ts.Node): boolean {
    const file = node.getSourceFile();
    return hasErrorsInRange(file, node.getStart(file), node.end);
  }
  function hasBindingErrors(
    declaration:
      ts.FunctionDeclaration | ts.MethodDeclaration | ts.VariableDeclaration,
  ): boolean {
    const file = declaration.getSourceFile();
    if (ts.isVariableDeclaration(declaration)) {
      const bound = topLevelConstCallable(declaration);
      if (!bound) return hasErrors(declaration);
      const headerEnd = ts.isArrowFunction(bound.callable)
        ? bound.callable.equalsGreaterThanToken.end
        : bound.callable.body.getStart(file);
      return hasErrorsInRange(file, declaration.getStart(file), headerEnd);
    }
    return hasErrorsInRange(
      file,
      declaration.getStart(file),
      declaration.body?.getStart(file) ?? declaration.end,
    );
  }
  const written = new Set<ts.Symbol>();
  function markWritten(node: ts.Node): void {
    if (ts.isIdentifier(node)) {
      if (!candidateWrittenNames.has(node.text)) return;
      const symbol = checker.getSymbolAtLocation(node);
      if (symbol) {
        written.add(symbol);
        if (symbol.flags & ts.SymbolFlags.Alias)
          written.add(checker.getAliasedSymbol(symbol));
      }
    } else if (
      ts.isParenthesizedExpression(node) ||
      ts.isAsExpression(node) ||
      ts.isTypeAssertionExpression(node) ||
      ts.isNonNullExpression(node) ||
      ts.isSpreadElement(node) ||
      ts.isSpreadAssignment(node)
    )
      markWritten(node.expression);
    else if (ts.isArrayLiteralExpression(node))
      node.elements.forEach(markWritten);
    else if (ts.isObjectLiteralExpression(node))
      node.properties.forEach(markWritten);
    else if (ts.isPropertyAssignment(node)) markWritten(node.initializer);
    else if (ts.isShorthandPropertyAssignment(node)) {
      if (!candidateWrittenNames.has(node.name.text)) return;
      const symbol = checker.getShorthandAssignmentValueSymbol(node);
      if (symbol) {
        written.add(symbol);
        if (symbol.flags & ts.SymbolFlags.Alias)
          written.add(checker.getAliasedSymbol(symbol));
      }
    }
  }
  if (candidateWrittenNames.size > 0) {
    for (const file of sourceFiles) {
      function visitWrites(node: ts.Node): void {
        if (
          ts.isBinaryExpression(node) &&
          node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
          node.operatorToken.kind <= ts.SyntaxKind.LastAssignment
        )
          markWritten(node.left);
        if (
          (ts.isPrefixUnaryExpression(node) ||
            ts.isPostfixUnaryExpression(node)) &&
          (node.operator === ts.SyntaxKind.PlusPlusToken ||
            node.operator === ts.SyntaxKind.MinusMinusToken)
        )
          markWritten(node.operand);
        if (
          (ts.isForOfStatement(node) || ts.isForInStatement(node)) &&
          !ts.isVariableDeclarationList(node.initializer)
        )
          markWritten(node.initializer);
        ts.forEachChild(node, visitWrites);
      }
      visitWrites(file);
    }
  }
  function evidence(
    file: ts.SourceFile,
    start: number,
    end: number,
  ): SourceEvidence {
    const owner = files.get(file.fileName)!;
    const id = identity('evidence', [base.snapshotId, owner.id, start, end]);
    const existing = evidences.get(id);
    if (existing) return existing;
    const index = getPositions(file);
    const value: SourceEvidence = {
      snapshotId: base.snapshotId,
      id,
      fileId: owner.id,
      contentHash: owner.contentHash,
      range: { start: index.positionAt(start), end: index.positionAt(end) },
      kind: 'static_source',
      extractor: { name: 'ct-index-001b', version: '0.1.0' },
    };
    evidences.set(id, value);
    evidenceRefs.push(value);
    return value;
  }
  for (const file of sourceFiles) {
    const source = files.get(file.fileName)!;
    const boundName = (value: string) =>
      value.length > 1024 ? value.slice(0, 1024) : value;
    function visit(node: ts.Node): void {
      if (ts.isFunctionDeclaration(node) && node.name && node.body) {
        const start = node.getStart(file),
          end = node.end;
        const anchor = evidence(file, start, end);
        const key =
          'symbol:v1:' +
          hash(JSON.stringify([source.path, start, end, 'function']));
        const symbol: CodeSymbol = {
          snapshotId: base.snapshotId,
          id: identity('symbol', [base.snapshotId, key]),
          key,
          fileId: source.id,
          filePath: source.path,
          name: boundName(node.name.text),
          kind: 'function',
          range: anchor.range,
          declarationEvidenceId: anchor.id,
          evidenceIds: [anchor.id],
        };
        declarations.set(node, symbol);
        symbols.push(symbol);
      } else if (topLevelConstCallable(node)) {
        const bound = topLevelConstCallable(node)!;
        const start = bound.declaration.getStart(file),
          end = bound.declaration.end;
        const anchor = evidence(file, start, end);
        const key =
          'symbol:v1:' +
          hash(JSON.stringify([source.path, start, end, 'function']));
        const symbol: CodeSymbol = {
          snapshotId: base.snapshotId,
          id: identity('symbol', [base.snapshotId, key]),
          key,
          fileId: source.id,
          filePath: source.path,
          name: boundName(bound.name.text),
          kind: 'function',
          range: anchor.range,
          declarationEvidenceId: anchor.id,
          evidenceIds: [anchor.id],
        };
        constCallables.set(bound.declaration, symbol);
        callableOwners.set(bound.callable, symbol);
        symbols.push(symbol);
      } else if (
        ts.isMethodDeclaration(node) &&
        ts.isClassLike(node.parent) &&
        ts.isIdentifier(node.name) &&
        node.body
      ) {
        const start = node.getStart(file),
          end = node.end;
        const anchor = evidence(file, start, end);
        const key =
          'symbol:v1:' +
          hash(JSON.stringify([source.path, start, end, 'method']));
        const symbol: CodeSymbol = {
          snapshotId: base.snapshotId,
          id: identity('symbol', [base.snapshotId, key]),
          key,
          fileId: source.id,
          filePath: source.path,
          name: boundName(node.name.text),
          kind: 'method',
          range: anchor.range,
          declarationEvidenceId: anchor.id,
          evidenceIds: [anchor.id],
        };
        methods.set(node, symbol);
        symbols.push(symbol);
      }
      ts.forEachChild(node, visit);
    }
    visit(file);
  }
  if (symbols.length > limits.maxDeclarations)
    return {
      ok: false,
      code: 'RESOURCE_LIMIT',
      message: 'Declaration limit exceeded',
    };
  for (const file of sourceFiles) {
    const source = files.get(file.fileName)!;
    function addReference(
      node: ReferenceArgument,
      owner: CodeSymbol | undefined,
    ): void {
      const site = evidence(file, node.getStart(file), node.end);
      let target: CodeSymbol | undefined;
      let status: 'exact' | 'unresolved' | 'ambiguous' | 'unsupported' =
        'unsupported';
      let code = 'REFERENCE_TARGET_UNSUPPORTED';
      let relationCandidate = true;
      let member: ts.Symbol | undefined;
      let methodDeclarations: ts.MethodDeclaration[] = [];
      if (ts.isElementAccessExpression(node)) {
        code = 'REFERENCE_COMPUTED_UNSUPPORTED';
      } else if (ts.isPropertyAccessChain(node)) {
        code = 'REFERENCE_OPTIONAL_UNSUPPORTED';
      } else {
        member = checker.getSymbolAtLocation(node.name);
        const memberDeclarations = member?.declarations ?? [];
        methodDeclarations = memberDeclarations.filter(
          (declaration): declaration is ts.MethodDeclaration =>
            ts.isMethodDeclaration(declaration) &&
            ts.isClassLike(declaration.parent),
        );
        const hasAccessor = memberDeclarations.some(
          (declaration) =>
            ts.isGetAccessorDeclaration(declaration) ||
            ts.isSetAccessorDeclaration(declaration),
        );
        if (hasAccessor) {
          code = 'REFERENCE_ACCESSOR_UNSUPPORTED';
        } else if (methodDeclarations.length > 1) {
          const sameOwner = methodDeclarations.every(
            (declaration) =>
              declaration.parent === methodDeclarations[0]!.parent,
          );
          if (sameOwner) {
            code = 'REFERENCE_OVERLOAD_UNSUPPORTED';
          } else {
            status = 'ambiguous';
            code = 'REFERENCE_TARGET_AMBIGUOUS';
          }
        } else if (
          methodDeclarations.length === 1 &&
          memberDeclarations.length === 1
        ) {
          const declaration = methodDeclarations[0]!;
          if (!declaration.body || !ts.isIdentifier(declaration.name)) {
            code = 'REFERENCE_TARGET_UNSUPPORTED';
          } else if (hasErrors(node) || hasErrors(declaration)) {
            status = 'unresolved';
            code = 'INVALID_BINDING';
          } else {
            target = methods.get(declaration);
            if (target) status = 'exact';
            else code = 'REFERENCE_TARGET_UNAVAILABLE';
          }
        } else if (methodDeclarations.length === 1) {
          const sameOwner = memberDeclarations.every(
            (declaration) =>
              declaration.parent === methodDeclarations[0]!.parent,
          );
          if (sameOwner) {
            code = 'REFERENCE_OVERLOAD_UNSUPPORTED';
          } else {
            status = 'ambiguous';
            code = 'REFERENCE_TARGET_AMBIGUOUS';
          }
        } else if (memberDeclarations.length > 0) {
          code = 'REFERENCE_TARGET_UNSUPPORTED';
          relationCandidate = false;
        } else {
          status = 'unresolved';
          code = hasErrors(node)
            ? 'REFERENCE_TARGET_UNRESOLVED'
            : 'REFERENCE_BINDING_UNAVAILABLE';
        }
      }
      if (!owner) {
        status = 'unsupported';
        code = 'OWNER_UNSUPPORTED';
      }
      let diagnostic: Diagnostic | undefined;
      if (status !== 'exact') {
        diagnostic = {
          snapshotId: base.snapshotId,
          id: identity('diagnostic', [
            base.snapshotId,
            source.id,
            site.range.start.offset,
            site.range.end.offset,
            code,
          ]),
          code,
          severity: 'warning',
          message: code,
          fileId: source.id,
          filePath: source.path,
          range: site.range,
        };
        diagnostics.push(diagnostic);
      }
      if (!owner || !relationCandidate) return;
      const key =
        'relation:v1:' +
        hash(
          JSON.stringify([
            owner.key,
            source.path,
            site.range.start.offset,
            site.range.end.offset,
            'references',
          ]),
        );
      const support = [
        ...new Set([
          site.id,
          owner.declarationEvidenceId,
          ...(target ? [target.declarationEvidenceId] : []),
        ]),
      ];
      relations.push({
        snapshotId: base.snapshotId,
        id: identity('relation', [base.snapshotId, key]),
        key,
        sourceSymbolId: owner.id,
        kind: 'references',
        siteEvidenceId: site.id,
        resolution:
          status === 'exact'
            ? { status, targetId: target!.id, evidenceIds: support }
            : {
                status,
                targetId: null,
                evidenceIds: support,
                diagnosticIds: [diagnostic!.id],
              },
      });
    }
    function visit(
      node: ts.Node,
      inheritedOwner?: CodeSymbol,
      inheritedReferenceOwner?: CodeSymbol,
    ): void {
      if (ts.isDecorator(node)) {
        const anchor = evidence(file, node.getStart(file), node.end);
        const code = 'DECORATOR_UNSUPPORTED';
        diagnostics.push({
          snapshotId: base.snapshotId,
          id: identity('diagnostic', [
            base.snapshotId,
            source.id,
            anchor.range.start.offset,
            anchor.range.end.offset,
            code,
          ]),
          code,
          severity: 'warning',
          message: code,
          fileId: source.id,
          filePath: source.path,
          range: anchor.range,
        });
      }
      if (ts.isCallExpression(node)) {
        const site = evidence(file, node.getStart(file), node.end);
        const owner = inheritedOwner;
        let unsupportedReason: string | undefined = node.questionDotToken
          ? 'CALL_EXPRESSION_UNSUPPORTED'
          : undefined;
        let target: CodeSymbol | undefined;
        let unresolvedReason: string | undefined;
        let ambiguous = false;
        let supportedCallExpression = false;

        if (ts.isIdentifier(node.expression)) {
          supportedCallExpression = true;
          let symbol = checker.getSymbolAtLocation(node.expression);
          let importedFile: ts.SourceFile | undefined;
          let importBinding: ts.ImportSpecifier | undefined;
          if (!symbol) {
            const typeSymbol = checker.resolveName(
              node.expression.text,
              node.expression,
              ts.SymbolFlags.Type,
              false,
            );
            if (typeSymbol && !(typeSymbol.flags & ts.SymbolFlags.Value))
              unsupportedReason = 'TYPE_ONLY_BINDING';
          }
          if (symbol && symbol.flags & ts.SymbolFlags.Alias) {
            const binding = symbol.declarations?.[0];
            if (binding && ts.isImportSpecifier(binding))
              importBinding = binding;
            if (
              binding &&
              ts.isImportSpecifier(binding) &&
              (binding.isTypeOnly || binding.parent.parent.isTypeOnly)
            )
              unsupportedReason = 'TYPE_ONLY_BINDING';
            else if (
              binding &&
              ts.isImportSpecifier(binding) &&
              ts.isStringLiteral(
                binding.parent.parent.parent.moduleSpecifier,
              ) &&
              !/^\.\.?\//.test(
                binding.parent.parent.parent.moduleSpecifier.text,
              ) &&
              !projectContext
            )
              unsupportedReason = 'EXTERNAL_MODULE';
            else if (binding && !ts.isImportSpecifier(binding))
              unsupportedReason = 'IMPORT_BINDING_UNSUPPORTED';
            if (
              binding &&
              ts.isImportSpecifier(binding) &&
              !binding.isTypeOnly &&
              !binding.parent.parent.isTypeOnly &&
              ts.isStringLiteral(
                binding.parent.parent.parent.moduleSpecifier,
              ) &&
              (projectContext ||
                /^\.\.?\//.test(
                  binding.parent.parent.parent.moduleSpecifier.text,
                ))
            ) {
              importedFile = checker
                .getSymbolAtLocation(
                  binding.parent.parent.parent.moduleSpecifier,
                )
                ?.declarations?.find(ts.isSourceFile);
              symbol = importedFile
                ? checker.getAliasedSymbol(symbol)
                : undefined;
            } else symbol = undefined;
          }
          const allDeclarations = symbol?.declarations ?? [];
          const functionDeclarations = allDeclarations.filter(
            ts.isFunctionDeclaration,
          );
          const constCallableDeclaration =
            allDeclarations.length === 1 &&
            ts.isVariableDeclaration(allDeclarations[0]!) &&
            constCallables.has(allDeclarations[0]!)
              ? allDeclarations[0]!
              : undefined;
          if (constCallableDeclaration) {
            if (
              importedFile &&
              constCallableDeclaration.getSourceFile() !== importedFile
            )
              unsupportedReason = 'REEXPORT_UNSUPPORTED';
            target =
              !importedFile ||
              constCallableDeclaration.getSourceFile() === importedFile
                ? constCallables.get(constCallableDeclaration)
                : undefined;
            unresolvedReason =
              symbol && written.has(symbol)
                ? 'MUTATED_BINDING'
                : target &&
                    (hasErrors(node) ||
                      hasBindingErrors(constCallableDeclaration) ||
                      (importBinding && hasErrors(importBinding)))
                  ? 'INVALID_BINDING'
                  : undefined;
          } else {
            if (
              symbol &&
              allDeclarations.length &&
              functionDeclarations.length === 0
            )
              unsupportedReason ??=
                symbol.flags & ts.SymbolFlags.Value
                  ? 'CALL_TARGET_UNSUPPORTED'
                  : 'TYPE_ONLY_BINDING';
            if (
              symbol &&
              functionDeclarations.length &&
              allDeclarations.length !== functionDeclarations.length
            )
              unsupportedReason ??= 'MERGED_DECLARATION_UNSUPPORTED';
            if (
              functionDeclarations.length > 1 &&
              functionDeclarations.filter((entry) => entry.body).length === 1 &&
              functionDeclarations.some((entry) => !entry.body)
            )
              unsupportedReason = 'OVERLOAD_UNSUPPORTED';
            if (
              functionDeclarations.length > 0 &&
              functionDeclarations.every((entry) => !entry.body)
            )
              unsupportedReason ??= 'CALL_TARGET_UNSUPPORTED';
            const declaration =
              allDeclarations.length === 1 &&
              ts.isFunctionDeclaration(allDeclarations[0]!)
                ? allDeclarations[0]
                : undefined;
            if (
              importedFile &&
              declaration &&
              declaration.getSourceFile() !== importedFile
            )
              unsupportedReason = 'REEXPORT_UNSUPPORTED';
            target =
              declaration &&
              (!importedFile || declaration.getSourceFile() === importedFile)
                ? declarations.get(declaration)
                : undefined;
            unresolvedReason =
              symbol && written.has(symbol)
                ? 'MUTATED_BINDING'
                : target &&
                    (hasErrors(node) ||
                      (declaration && hasBindingErrors(declaration)) ||
                      (importBinding && hasErrors(importBinding)))
                  ? 'INVALID_BINDING'
                  : undefined;
            ambiguous =
              functionDeclarations.filter((entry) => entry.body).length > 1;
          }
        } else if (
          ts.isPropertyAccessExpression(node.expression) &&
          !ts.isPropertyAccessChain(node.expression) &&
          !node.questionDotToken
        ) {
          const member = checker.getSymbolAtLocation(node.expression.name);
          const memberDeclarations = member?.declarations ?? [];
          const hasAccessor = memberDeclarations.some(
            (declaration) =>
              ts.isGetAccessorDeclaration(declaration) ||
              ts.isSetAccessorDeclaration(declaration),
          );
          const classMethods = memberDeclarations.filter(
            (declaration): declaration is ts.MethodDeclaration =>
              ts.isMethodDeclaration(declaration) &&
              ts.isClassLike(declaration.parent),
          );
          if (hasAccessor) {
            unsupportedReason = 'CALL_EXPRESSION_UNSUPPORTED';
          } else if (classMethods.length > 1) {
            const sameClass = classMethods.every(
              (declaration) => declaration.parent === classMethods[0]!.parent,
            );
            if (sameClass) {
              unsupportedReason = 'OVERLOAD_UNSUPPORTED';
            } else {
              supportedCallExpression = true;
              ambiguous = true;
            }
          } else if (
            classMethods.length === 1 &&
            memberDeclarations.length === 1
          ) {
            const declaration = classMethods[0]!;
            const resolvedMethod =
              declaration.body && ts.isIdentifier(declaration.name)
                ? methods.get(declaration)
                : undefined;
            if (resolvedMethod) {
              supportedCallExpression = true;
              target = resolvedMethod;
              if (hasErrors(node) || hasBindingErrors(declaration)) {
                unresolvedReason = 'INVALID_BINDING';
              }
            } else {
              unsupportedReason = 'CALL_EXPRESSION_UNSUPPORTED';
            }
          } else if (classMethods.length === 1) {
            const sameClass = memberDeclarations.every(
              (declaration) => declaration.parent === classMethods[0]!.parent,
            );
            if (sameClass) {
              unsupportedReason = 'OVERLOAD_UNSUPPORTED';
            } else {
              supportedCallExpression = true;
              ambiguous = true;
            }
          } else {
            unsupportedReason = 'CALL_EXPRESSION_UNSUPPORTED';
          }
        }

        const status =
          !owner || !supportedCallExpression || unsupportedReason
            ? 'unsupported'
            : ambiguous
              ? 'ambiguous'
              : target && !unresolvedReason
                ? 'exact'
                : 'unresolved';
        let diagnostic: Diagnostic | undefined;
        if (status !== 'exact') {
          const code = !owner
            ? 'OWNER_UNSUPPORTED'
            : status === 'ambiguous'
              ? 'TARGET_AMBIGUOUS'
              : status === 'unsupported'
                ? (unsupportedReason ?? 'CALL_EXPRESSION_UNSUPPORTED')
                : (unresolvedReason ?? 'TARGET_UNRESOLVED');
          diagnostic = {
            snapshotId: base.snapshotId,
            id: identity('diagnostic', [
              base.snapshotId,
              source.id,
              site.range.start.offset,
              site.range.end.offset,
              code,
            ]),
            code,
            severity: 'warning',
            message: code,
            fileId: source.id,
            filePath: source.path,
            range: site.range,
          };
          diagnostics.push(diagnostic);
        }
        let relation: CodeRelation | undefined;
        if (owner) {
          const key =
            'relation:v1:' +
            hash(
              JSON.stringify([
                owner.key,
                source.path,
                site.range.start.offset,
                site.range.end.offset,
                'calls',
              ]),
            );
          const support = [
            ...new Set([
              site.id,
              owner.declarationEvidenceId,
              ...(target && status === 'exact'
                ? [target.declarationEvidenceId]
                : []),
            ]),
          ];
          relation = {
            snapshotId: base.snapshotId,
            id: identity('relation', [base.snapshotId, key]),
            key,
            sourceSymbolId: owner.id,
            kind: 'calls',
            siteEvidenceId: site.id,
            resolution:
              status === 'exact'
                ? { status, targetId: target!.id, evidenceIds: support }
                : {
                    status,
                    targetId: null,
                    evidenceIds: support,
                    diagnosticIds: [diagnostic!.id],
                  },
          };
          relations.push(relation);
        }
        observations.push({
          fileId: source.id,
          evidenceId: site.id,
          ownerId: owner?.id ?? null,
          relationId: relation?.id ?? null,
          diagnosticId: diagnostic?.id ?? null,
          status,
          eligible: status !== 'unsupported',
        });
        for (const argument of node.arguments) {
          const access = referenceArgument(argument);
          if (access) addReference(access, inheritedReferenceOwner);
        }
      }
      if (ts.isFunctionLike(node)) {
        const functionOwner = ts.isFunctionDeclaration(node)
          ? declarations.get(node)
          : ts.isArrowFunction(node) || ts.isFunctionExpression(node)
            ? callableOwners.get(node)
            : undefined;
        const methodOwner =
          ts.isMethodDeclaration(node) && ts.isClassLike(node.parent)
            ? methods.get(node)
            : undefined;
        const callOwner = functionOwner ?? methodOwner;
        const referenceOwner = functionOwner ?? methodOwner;
        const body = 'body' in node ? node.body : undefined;
        ts.forEachChild(node, (child) => {
          visit(
            child,
            child === body ? callOwner : undefined,
            child === body ? referenceOwner : undefined,
          );
        });
      } else if (
        ts.isClassLike(node) ||
        ts.isPropertyDeclaration(node) ||
        ts.isClassStaticBlockDeclaration(node)
      ) {
        ts.forEachChild(node, (child) => {
          visit(child, undefined, undefined);
        });
      } else
        ts.forEachChild(node, (child) => {
          visit(child, inheritedOwner, inheritedReferenceOwner);
        });
    }
    visit(file);
  }
  if (observations.length > limits.maxCallSites)
    return {
      ok: false,
      code: 'RESOURCE_LIMIT',
      message: 'Relationship site limit exceeded',
    };
  const extractedTests = extractTests({
    snapshotId: base.snapshotId,
    checker,
    sourceFiles,
    files,
    declarations,
    methods,
    constCallables,
    written,
    evidence,
    hasErrors,
    hasBindingErrors,
    diagnostics,
    limits: {
      maxTests: limits.maxDeclarations,
      maxSteps: limits.maxRelations,
      maxLinks: limits.maxRelations,
      maxEvidence: limits.maxEvidence,
      maxDiagnostics: limits.maxDiagnostics,
    },
    currentEvidenceCount: () => evidenceRefs.length,
  });
  if (
    extractedTests.exceeded ||
    extractedTests.tests.length > limits.maxDeclarations ||
    extractedTests.testSteps.length > limits.maxRelations ||
    extractedTests.testLinks.length > limits.maxRelations
  )
    return {
      ok: false,
      code: 'RESOURCE_LIMIT',
      message: 'Test extraction output exceeded declared limits',
    };
  const counts = {
    files: base.files.length,
    declarations: symbols.length,
    callSites: observations.length,
    exact: observations.filter((item) => item.status === 'exact').length,
    unresolved: observations.filter((item) => item.status === 'unresolved')
      .length,
    ambiguous: observations.filter((item) => item.status === 'ambiguous')
      .length,
    unsupported: observations.filter((item) => item.status === 'unsupported')
      .length,
    notAnalyzedInputs: 0,
  };
  const pathById = new Map(base.files.map((file) => [file.id, file.path]));
  const textOrder = (left: string, right: string) =>
    Buffer.compare(Buffer.from(left), Buffer.from(right));
  const locationOrder = (left: SourceEvidence, right: SourceEvidence) =>
    textOrder(pathById.get(left.fileId)!, pathById.get(right.fileId)!) ||
    left.range.start.offset - right.range.start.offset ||
    left.range.end.offset - right.range.end.offset ||
    textOrder(left.id, right.id);
  symbols.sort(
    (a, b) =>
      textOrder(a.filePath, b.filePath) ||
      a.range.start.offset - b.range.start.offset ||
      textOrder(a.key, b.key),
  );
  relations.sort(
    (a, b) =>
      locationOrder(
        evidences.get(a.siteEvidenceId)!,
        evidences.get(b.siteEvidenceId)!,
      ) || textOrder(a.key, b.key),
  );
  evidenceRefs.sort(locationOrder);
  observations.sort((a, b) =>
    locationOrder(evidences.get(a.evidenceId)!, evidences.get(b.evidenceId)!),
  );
  diagnostics.sort(
    (a, b) =>
      textOrder(a.filePath ?? '', b.filePath ?? '') ||
      (a.range?.start.offset ?? 0) - (b.range?.start.offset ?? 0) ||
      textOrder(a.id, b.id),
  );
  if (
    evidenceRefs.length > limits.maxEvidence ||
    diagnostics.length > limits.maxDiagnostics
  )
    return {
      ok: false,
      code: 'RESOURCE_LIMIT',
      message: 'Analysis output exceeded declared evidence or diagnostic limit',
    };
  return {
    ok: true,
    facts: {
      ...base,
      symbols,
      relations,
      evidenceRefs,
      diagnostics,
      observations,
      counts,
      coverageByCapability: {
        'declarations.v1': 'partial',
        'relationships.v1': 'partial',
        'named_functions.v1': 'complete',
        'direct_calls.v1':
          [...errors.values()].some((entry) => entry.starts.length > 0) ||
          (semanticDiagnosticFiles.length < sourceFiles.length &&
            counts.unresolved + counts.ambiguous > 0)
            ? 'partial'
            : counts.unsupported > 0
              ? counts.exact + counts.unresolved + counts.ambiguous > 0
                ? 'partial'
                : 'unsupported'
              : 'complete',
        'imports.v1': 'not_analyzed',
        'references.v1': 'partial',
        'property_calls.v1': 'partial',
        'arrow_functions.v1': 'partial',
        'test_behavior.v1':
          extractedTests.tests.length > 0 ? 'partial' : 'not_analyzed',
        'decorators.v1': decoratorCount > 0 ? 'unsupported' : 'not_analyzed',
        'framework_wiring.v1': 'not_analyzed',
        'constructors.v1': 'not_analyzed',
      },
      ...(extractedTests.tests.length > 0
        ? {
            tests: extractedTests.tests,
            testSteps: extractedTests.testSteps,
            testLinks: extractedTests.testLinks,
          }
        : {}),
    },
    ...(contextDiagnostics === undefined ? {} : { contextDiagnostics }),
  };
}

function collectSemanticDiagnosticFiles(
  sourceFiles: readonly ts.SourceFile[],
  checker: ts.TypeChecker,
): ts.SourceFile[] {
  const sourceSet = new Set(sourceFiles),
    selected = new Set<ts.SourceFile>();
  const add = (file: ts.SourceFile) => {
    if (sourceSet.has(file)) selected.add(file);
  };
  function addDirectTarget(file: ts.SourceFile, expression: ts.Expression) {
    if (
      ts.isPropertyAccessExpression(expression) &&
      !ts.isPropertyAccessChain(expression)
    ) {
      const declarations =
        checker.getSymbolAtLocation(expression.name)?.declarations ?? [];
      const methods = declarations.filter(
        (declaration): declaration is ts.MethodDeclaration =>
          ts.isMethodDeclaration(declaration) &&
          ts.isClassLike(declaration.parent),
      );
      if (
        declarations.length === 1 &&
        methods.length === 1 &&
        methods[0]!.body &&
        ts.isIdentifier(methods[0]!.name)
      ) {
        add(file);
        add(methods[0]!.getSourceFile());
      }
      return;
    }
    if (!ts.isIdentifier(expression)) return;
    let symbol = checker.getSymbolAtLocation(expression),
      importedFile: ts.SourceFile | undefined;
    if (symbol && symbol.flags & ts.SymbolFlags.Alias) {
      const binding = symbol.declarations?.[0];
      if (
        binding &&
        ts.isImportSpecifier(binding) &&
        !binding.isTypeOnly &&
        !binding.parent.parent.isTypeOnly &&
        ts.isStringLiteral(binding.parent.parent.parent.moduleSpecifier)
      ) {
        importedFile = checker
          .getSymbolAtLocation(binding.parent.parent.parent.moduleSpecifier)
          ?.declarations?.find(ts.isSourceFile);
        symbol = importedFile ? checker.getAliasedSymbol(symbol) : undefined;
      } else symbol = undefined;
    }
    const declarations = symbol?.declarations ?? [],
      functions = declarations.filter(ts.isFunctionDeclaration);
    if (
      declarations.length === 1 &&
      functions.length === 1 &&
      functions[0]!.body &&
      (!importedFile || functions[0]!.getSourceFile() === importedFile)
    ) {
      add(file);
      add(functions[0]!.getSourceFile());
      return;
    }
    if (
      declarations.length === 1 &&
      topLevelConstCallable(declarations[0]!) &&
      (!importedFile || declarations[0]!.getSourceFile() === importedFile)
    ) {
      add(file);
      add(declarations[0]!.getSourceFile());
    }
  }
  function addReferenceTarget(file: ts.SourceFile, expression: ts.Expression) {
    if (
      !ts.isPropertyAccessExpression(expression) ||
      ts.isPropertyAccessChain(expression)
    )
      return;
    const declarations =
      checker.getSymbolAtLocation(expression.name)?.declarations ?? [];
    const methods = declarations.filter(
      (declaration): declaration is ts.MethodDeclaration =>
        ts.isMethodDeclaration(declaration) &&
        ts.isClassLike(declaration.parent),
    );
    if (
      declarations.length === 1 &&
      methods.length === 1 &&
      methods[0]!.body &&
      ts.isIdentifier(methods[0]!.name)
    ) {
      add(file);
      add(methods[0]!.getSourceFile());
    }
  }
  function addTestTarget(file: ts.SourceFile, rawExpression: ts.Expression) {
    let expr = rawExpression;
    while (ts.isParenthesizedExpression(expr)) expr = expr.expression;
    if (
      ts.isPropertyAccessExpression(expr) &&
      !ts.isPropertyAccessChain(expr)
    ) {
      addDirectTarget(file, expr);
      return;
    }
    if (!ts.isIdentifier(expr)) return;
    let symbol = checker.getSymbolAtLocation(expr);
    if (!symbol) return;
    if (symbol.flags & ts.SymbolFlags.Alias) {
      symbol = checker.getAliasedSymbol(symbol);
    }
    const decls = symbol.declarations ?? [];
    if (decls.length !== 1) return;
    const decl = decls[0]!;
    if (
      (ts.isFunctionDeclaration(decl) && decl.body) ||
      topLevelConstCallable(decl)
    ) {
      add(file);
      add(decl.getSourceFile());
    }
  }
  const testMacroNames = new Set([
    'describe',
    'it',
    'test',
    'beforeEach',
    'afterEach',
    'beforeAll',
    'afterAll',
  ]);
  function isTestMacroCallee(expr: ts.Expression): boolean {
    let cur = expr;
    while (ts.isParenthesizedExpression(cur)) cur = cur.expression;
    if (ts.isIdentifier(cur)) return testMacroNames.has(cur.text);
    if (ts.isPropertyAccessExpression(cur))
      return isTestMacroCallee(cur.expression);
    if (ts.isCallExpression(cur)) return isTestMacroCallee(cur.expression);
    return false;
  }
  for (const file of sourceFiles) {
    function visit(
      node: ts.Node,
      callOwner = false,
      referenceOwner = false,
      inTestMacro = false,
    ): void {
      if (ts.isCallExpression(node)) {
        const isTestCall = isTestMacroCallee(node.expression);
        if (isTestCall) add(file);
        if (callOwner) addDirectTarget(file, node.expression);
        if (inTestMacro) addTestTarget(file, node.expression);
        let spyExpr: ts.Expression = node.expression;
        while (ts.isParenthesizedExpression(spyExpr))
          spyExpr = spyExpr.expression;
        if (
          inTestMacro &&
          !node.questionDotToken &&
          ts.isPropertyAccessExpression(spyExpr) &&
          !ts.isPropertyAccessChain(spyExpr) &&
          spyExpr.name.text === 'spyOn' &&
          node.arguments.length >= 2 &&
          ts.isStringLiteralLike(node.arguments[1]!)
        ) {
          const objType = checker.getTypeAtLocation(node.arguments[0]!);
          const prop = objType.getProperty(node.arguments[1]!.text);
          const targetFile = prop?.declarations?.[0]?.getSourceFile();
          if (targetFile) {
            add(file);
            add(targetFile);
          }
        }
        if (referenceOwner)
          for (const argument of node.arguments) {
            const access = referenceArgument(argument);
            if (access) {
              add(file);
              addReferenceTarget(file, access);
            }
          }
        if (isTestCall) {
          ts.forEachChild(node, (child) =>
            visit(child, callOwner, referenceOwner, true),
          );
          return;
        }
      }
      if (ts.isFunctionLike(node)) {
        let constParent: ts.Node | undefined = node.parent;
        while (constParent && ts.isParenthesizedExpression(constParent))
          constParent = constParent.parent;
        const functionOwner =
            (ts.isFunctionDeclaration(node) && node.name && node.body) ||
            ((ts.isArrowFunction(node) || ts.isFunctionExpression(node)) &&
              constParent !== undefined &&
              topLevelConstCallable(constParent) !== undefined),
          methodOwner =
            ts.isMethodDeclaration(node) &&
            ts.isIdentifier(node.name) &&
            node.body,
          body = 'body' in node ? node.body : undefined,
          ownsCalls =
            functionOwner ||
            (methodOwner &&
              ts.isMethodDeclaration(node) &&
              ts.isClassLike(node.parent));
        ts.forEachChild(node, (child) => {
          visit(
            child,
            child === body && !!ownsCalls,
            child === body && !!ownsCalls,
            child === body && inTestMacro,
          );
        });
      } else if (
        ts.isClassLike(node) ||
        ts.isPropertyDeclaration(node) ||
        ts.isClassStaticBlockDeclaration(node)
      ) {
        ts.forEachChild(node, (child) =>
          visit(child, false, false, inTestMacro),
        );
      } else
        ts.forEachChild(node, (child) =>
          visit(child, callOwner, referenceOwner, inTestMacro),
        );
    }
    visit(file);
  }
  return sourceFiles.filter((file) => selected.has(file));
}
