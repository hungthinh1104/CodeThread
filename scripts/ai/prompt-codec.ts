import type { AiContextPacket } from '@codethread/contracts';

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHORT_ALIAS_PATTERN = /^[SRED][0-9]+$/i;

export interface AiPromptAliasMap {
  readonly symbolToUuid: ReadonlyMap<string, string>;
  readonly relationToUuid: ReadonlyMap<string, string>;
  readonly evidenceToUuid: ReadonlyMap<string, string>;
  readonly diagnosticToUuid: ReadonlyMap<string, string>;
  readonly knownUuids: ReadonlySet<string>;
}

export interface EncodedPromptPacket {
  readonly aliases: AiPromptAliasMap;
  readonly payload: Record<string, unknown>;
}

/**
 * Encodes an `AiContextPacket` into a compact, token-efficient wire view using
 * short deterministic aliases (`S1..`, `R1..`, `E1..`, `D1..`) instead of
 * repeating 36-char UUIDs and 64-char SHA-256 `contentHash` strings.
 *
 * All verification still runs against the original full-UUID `AiContextPacket`
 * after `decodeAiModelAliases` maps model output aliases back to real UUIDs.
 */
export function encodePacketForPrompt(
  packet: AiContextPacket,
): EncodedPromptPacket {
  const symbolUuidToAlias = new Map<string, string>();
  const symbolToUuid = new Map<string, string>();
  const relationToUuid = new Map<string, string>();
  const evidenceUuidToAlias = new Map<string, string>();
  const evidenceToUuid = new Map<string, string>();
  const diagnosticUuidToAlias = new Map<string, string>();
  const diagnosticToUuid = new Map<string, string>();
  const knownUuids = new Set<string>([packet.snapshotId, packet.rootSymbolId]);

  packet.excerpts.forEach((excerpt, index) => {
    const alias = `E${index + 1}`;
    evidenceUuidToAlias.set(excerpt.evidenceId, alias);
    evidenceToUuid.set(alias, excerpt.evidenceId);
    knownUuids.add(excerpt.evidenceId);
  });

  packet.symbols.forEach((sym, index) => {
    const alias = `S${index + 1}`;
    symbolUuidToAlias.set(sym.id, alias);
    symbolToUuid.set(alias, sym.id);
    knownUuids.add(sym.id);
    knownUuids.add(sym.declarationEvidenceId);
  });

  packet.diagnostics.forEach((diag, index) => {
    const alias = `D${index + 1}`;
    diagnosticUuidToAlias.set(diag.id, alias);
    diagnosticToUuid.set(alias, diag.id);
    knownUuids.add(diag.id);
  });

  const symbolDeclAliasByUuid = new Map<string, string | undefined>(
    packet.symbols.map((sym) => [
      sym.id,
      evidenceUuidToAlias.get(sym.declarationEvidenceId),
    ]),
  );

  const symbols = packet.symbols.map((sym, index) => {
    const declEv = evidenceUuidToAlias.get(sym.declarationEvidenceId);
    return {
      id: `S${index + 1}`,
      name: sym.name,
      kind: sym.kind,
      loc: `${sym.filePath}:${sym.line}`,
      ...(declEv ? { declEv } : {}),
    };
  });

  const relations = packet.relations.map((rel, index) => {
    const alias = `R${index + 1}`;
    relationToUuid.set(alias, rel.id);
    knownUuids.add(rel.id);
    knownUuids.add(rel.siteEvidenceId);

    const siteEv = evidenceUuidToAlias.get(rel.siteEvidenceId);
    const srcDeclEv = symbolDeclAliasByUuid.get(rel.sourceSymbolId);
    const dstDeclEv = rel.targetSymbolId
      ? symbolDeclAliasByUuid.get(rel.targetSymbolId)
      : undefined;

    // Only list extra evidence aliases beyond siteEv and endpoint declEvs to avoid token duplication.
    const extraEv = rel.evidenceIds
      .map((id) => evidenceUuidToAlias.get(id))
      .filter(
        (ev): ev is string =>
          ev !== undefined &&
          ev !== siteEv &&
          ev !== srcDeclEv &&
          ev !== dstDeclEv,
      );

    const diag = rel.diagnosticIds
      .map((id) => diagnosticUuidToAlias.get(id))
      .filter((d): d is string => d !== undefined);

    return {
      id: alias,
      from: symbolUuidToAlias.get(rel.sourceSymbolId) ?? rel.sourceSymbolId,
      to:
        rel.targetSymbolId === null
          ? null
          : (symbolUuidToAlias.get(rel.targetSymbolId) ?? rel.targetSymbolId),
      kind: rel.kind,
      res: rel.resolution,
      ...(siteEv ? { siteEv } : {}),
      ...(extraEv.length > 0 ? { extraEv } : {}),
      ...(diag.length > 0 ? { diag } : {}),
    };
  });

  const excerpts = packet.excerpts.map((excerpt, index) => ({
    id: `E${index + 1}`,
    loc:
      excerpt.startLine === excerpt.endLine
        ? `${excerpt.filePath}:${excerpt.startLine}`
        : `${excerpt.filePath}:${excerpt.startLine}-${excerpt.endLine}`,
    ...(excerpt.redacted ? { redacted: true } : {}),
    text: excerpt.text,
  }));

  const diagnostics = packet.diagnostics.map((diag, index) => ({
    id: `D${index + 1}`,
    code: diag.code,
    sev: diag.severity,
    loc: diag.line !== null ? `${diag.filePath}:${diag.line}` : diag.filePath,
    msg: diag.message,
  }));

  const nonCompleteCaps = Object.entries(packet.coverageByCapability).filter(
    ([, value]) => value !== 'complete',
  );

  const payload: Record<string, unknown> = {
    root: symbolUuidToAlias.get(packet.rootSymbolId) ?? packet.rootSymbolId,
    coverage: packet.coverage,
    ...(nonCompleteCaps.length > 0
      ? { partialCaps: Object.fromEntries(nonCompleteCaps) }
      : {}),
    truncated: packet.truncated,
    ...(packet.truncationReasons.length > 0
      ? { truncationReasons: packet.truncationReasons }
      : {}),
    omitted: packet.omitted,
    symbols,
    relations,
    excerpts,
    ...(diagnostics.length > 0 ? { diagnostics } : {}),
  };

  return {
    aliases: {
      symbolToUuid,
      relationToUuid,
      evidenceToUuid,
      diagnosticToUuid,
      knownUuids,
    },
    payload,
  };
}

function makeUnmatchedSentinelUuid(
  index: number,
  knownUuids: ReadonlySet<string>,
): string {
  let candidate = index;
  while (true) {
    const suffix = candidate.toString(16).padStart(12, '0');
    const uuid = `00000000-0000-4000-8000-${suffix}`;
    if (!knownUuids.has(uuid)) return uuid;
    candidate++;
  }
}

function decodeId(
  value: unknown,
  map: ReadonlyMap<string, string>,
  knownUuids: ReadonlySet<string>,
  unknownCache: Map<string, string>,
  nextSentinel: { value: number },
): unknown {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  const mapped = map.get(trimmed) ?? map.get(trimmed.toUpperCase());
  if (mapped !== undefined) return mapped;
  // Pass real UUIDs through unchanged (preserves mock providers & direct UUID checks).
  if (UUID_PATTERN.test(trimmed)) return trimmed;
  // Map hallucinated or wrong-namespace short aliases (e.g. E99, S1 in evidenceIds)
  // to a deterministic non-existent sentinel UUID so only that item is rejected
  // with UNKNOWN_*_ID rather than aborting the whole response.
  if (SHORT_ALIAS_PATTERN.test(trimmed)) {
    const cacheKey = trimmed.toUpperCase();
    const existing = unknownCache.get(cacheKey);
    if (existing !== undefined) return existing;
    const sentinel = makeUnmatchedSentinelUuid(
      nextSentinel.value++,
      knownUuids,
    );
    unknownCache.set(cacheKey, sentinel);
    return sentinel;
  }
  return value;
}

function decodeIdArray(
  value: unknown,
  map: ReadonlyMap<string, string>,
  knownUuids: ReadonlySet<string>,
  unknownCache: Map<string, string>,
  nextSentinel: { value: number },
): unknown {
  if (!Array.isArray(value)) return value;
  return value.map((item) =>
    decodeId(item, map, knownUuids, unknownCache, nextSentinel),
  );
}

/**
 * Deterministically decodes short prompt aliases (`S#`, `R#`, `E#`, `D#`) in a
 * raw provider response back to full packet UUIDs prior to strict schema and
 * citation verification.
 */
export function decodeAiModelAliases(
  rawOutput: unknown,
  aliases: AiPromptAliasMap,
): unknown {
  if (
    rawOutput === null ||
    typeof rawOutput !== 'object' ||
    Array.isArray(rawOutput)
  ) {
    return rawOutput;
  }
  const obj = rawOutput as Record<string, unknown>;
  const unknownCache = new Map<string, string>();
  const nextSentinel = { value: 1 };

  const claims = Array.isArray(obj['claims'])
    ? obj['claims'].map((item) => {
        if (item === null || typeof item !== 'object' || Array.isArray(item)) {
          return item;
        }
        const claim = item as Record<string, unknown>;
        return {
          ...claim,
          ...('evidenceIds' in claim
            ? {
                evidenceIds: decodeIdArray(
                  claim['evidenceIds'],
                  aliases.evidenceToUuid,
                  aliases.knownUuids,
                  unknownCache,
                  nextSentinel,
                ),
              }
            : {}),
          ...('symbolIds' in claim
            ? {
                symbolIds: decodeIdArray(
                  claim['symbolIds'],
                  aliases.symbolToUuid,
                  aliases.knownUuids,
                  unknownCache,
                  nextSentinel,
                ),
              }
            : {}),
          ...('relationIds' in claim
            ? {
                relationIds: decodeIdArray(
                  claim['relationIds'],
                  aliases.relationToUuid,
                  aliases.knownUuids,
                  unknownCache,
                  nextSentinel,
                ),
              }
            : {}),
          ...('diagnosticIds' in claim
            ? {
                diagnosticIds: decodeIdArray(
                  claim['diagnosticIds'],
                  aliases.diagnosticToUuid,
                  aliases.knownUuids,
                  unknownCache,
                  nextSentinel,
                ),
              }
            : {}),
        };
      })
    : obj['claims'];

  const nextSteps = Array.isArray(obj['nextSteps'])
    ? obj['nextSteps'].map((item) => {
        if (item === null || typeof item !== 'object' || Array.isArray(item)) {
          return item;
        }
        const step = item as Record<string, unknown>;
        return {
          ...step,
          ...('symbolId' in step
            ? {
                symbolId: decodeId(
                  step['symbolId'],
                  aliases.symbolToUuid,
                  aliases.knownUuids,
                  unknownCache,
                  nextSentinel,
                ),
              }
            : {}),
          ...('supportingEvidenceIds' in step
            ? {
                supportingEvidenceIds: decodeIdArray(
                  step['supportingEvidenceIds'],
                  aliases.evidenceToUuid,
                  aliases.knownUuids,
                  unknownCache,
                  nextSentinel,
                ),
              }
            : {}),
        };
      })
    : obj['nextSteps'];

  return {
    ...obj,
    ...('claims' in obj ? { claims } : {}),
    ...('nextSteps' in obj ? { nextSteps } : {}),
  };
}
