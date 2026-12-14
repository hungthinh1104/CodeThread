import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { analyzeManifest, COMPILER_PROFILE } from '@codethread/symbol-indexer';
import { createInvestigation } from '@codethread/trace-engine';
import {
  AI_PROMPT_VERSION,
  buildAiContextPacketFromProjection,
  buildAiPrompt,
  createAiSynthesizer,
  createMockProvider,
  decodeAiModelAliases,
  encodePacketForPrompt,
} from '../scripts/ai/index.ts';

function sha256(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex');
}

async function buildFixturePacket() {
  const source = [
    'class Controller { handle(x: string) { return helper(x); } }',
    'function register(cb: (x: string) => string) { return cb; }',
    'function helper(x: string) { return x.trim(); }',
    'export function entry(ctrl: Controller, dyn: unknown, x: string) {',
    '  helper(x);',
    '  register(ctrl.handle);',
    '  (dyn as (v: string) => void)(x);',
    '}',
  ].join('\n');

  const analysis = await analyzeManifest({
    repositoryId: '00000000-0000-4000-8000-0000000000d1',
    compilerOptions: COMPILER_PROFILE,
    files: [
      {
        path: 'src/app.ts',
        bytes: Buffer.from(source, 'utf8'),
        sha256: sha256(source),
      },
    ],
  });
  const investigation = createInvestigation(analysis.facts, analysis.source);
  const entry = analysis.facts.symbols.find((sym) => sym.name === 'entry')!;
  const graph = investigation.neighbors({
    snapshotId: analysis.facts.snapshotId,
    symbolId: entry.id,
    direction: 'outgoing',
    relationKinds: ['calls', 'references'],
    depth: 1,
  });
  const evidenceIds = [
    ...new Set([
      ...graph.symbols.map((sym) => sym.declarationEvidenceId),
      ...graph.relations.flatMap((rel) => rel.resolution.evidenceIds),
    ]),
  ];
  const evidenceBatch = investigation.sourceEvidence({
    snapshotId: analysis.facts.snapshotId,
    evidenceIds,
  });
  return buildAiContextPacketFromProjection(graph, evidenceBatch);
}

describe('CT-AI-001 prompt alias codec (token & accuracy optimization)', () => {
  it('encodes packets with compact S#/R#/E#/D# aliases and strips contentHash/UUID bloat', async () => {
    const packet = await buildFixturePacket();
    const encoded = encodePacketForPrompt(packet);
    const prompt = buildAiPrompt({
      task: 'explain_trace',
      packet,
      maxClaims: 5,
      maxNextSteps: 3,
    });

    expect(prompt.promptVersion).toBe(AI_PROMPT_VERSION);
    const rawBytes = Buffer.byteLength(JSON.stringify(packet), 'utf8');
    const encodedBytes = Buffer.byteLength(
      JSON.stringify(encoded.payload),
      'utf8',
    );
    expect(encodedBytes).toBeLessThan(rawBytes * 0.6);

    // Neither snapshotId nor 64-char SHA-256 contentHash leaks into the prompt wire text.
    expect(prompt.userPrompt).not.toContain(packet.snapshotId);
    for (const excerpt of packet.excerpts) {
      expect(prompt.userPrompt).not.toContain(excerpt.contentHash);
      expect(prompt.userPrompt).not.toContain(excerpt.evidenceId);
    }
    for (const sym of packet.symbols) {
      expect(prompt.userPrompt).not.toContain(sym.id);
    }
    expect(encoded.aliases.symbolToUuid.get('S1')).toBe(packet.rootSymbolId);
  });

  it('decodes short aliases back to exact packet UUIDs and isolates hallucinated or cross-namespace aliases', async () => {
    const packet = await buildFixturePacket();
    const encoded = encodePacketForPrompt(packet);
    const payload = encoded.payload as {
      relations: {
        id: string;
        from: string;
        to: string | null;
        kind: string;
        res: string;
        siteEv?: string;
        diag?: string[];
      }[];
    };
    const exactCall = payload.relations.find(
      (r) => r.kind === 'calls' && r.res === 'exact',
    )!;
    const unresolved = payload.relations.find((r) => r.res !== 'exact')!;

    const provider = createMockProvider(() => ({
      summary: 'entry statically calls helper and has one unresolved call.',
      claims: [
        {
          text: 'entry calls helper at src/app.ts:5.',
          claimType: 'observed_fact',
          assertedRelation: 'exact_call',
          evidenceIds: [exactCall.siteEv!],
          symbolIds: [exactCall.from, exactCall.to!],
          relationIds: [exactCall.id],
          diagnosticIds: [],
        },
        {
          // Hallucinated cross-namespace D1 placed inside evidenceIds must be rejected cleanly
          // without breaking sibling verified claims.
          text: 'entry has an unresolved call with a diagnostic mixed into evidenceIds.',
          claimType: 'observed_fact',
          assertedRelation: 'non_exact',
          evidenceIds: [unresolved.siteEv!, unresolved.diag![0]!],
          symbolIds: [unresolved.from],
          relationIds: [unresolved.id],
          diagnosticIds: unresolved.diag!,
        },
        {
          // Out-of-range hallucinated alias E99 must be rejected as UNKNOWN_EVIDENCE_ID.
          text: 'entry cites nonexistent E99.',
          claimType: 'observed_fact',
          assertedRelation: 'exact_call',
          evidenceIds: ['E99'],
          symbolIds: [exactCall.from, exactCall.to!],
          relationIds: [exactCall.id],
          diagnosticIds: [],
        },
      ],
      nextSteps: [
        {
          symbolId: exactCall.to!,
          reason: 'Inspect helper implementation.',
          supportingEvidenceIds: [exactCall.siteEv!],
        },
      ],
      uncertainties: [],
    }));

    const synthesizer = createAiSynthesizer(
      {
        enabled: true,
        provider: 'openai_compatible',
        locality: 'local',
        apiKey: null,
        model: 'local',
        baseUrl: 'http://127.0.0.1:11434/v1',
        timeoutMs: 5_000,
        maxResponseBytes: 65_536,
      },
      { provider },
    );

    const result = await synthesizer.synthesize({
      task: 'explain_trace',
      packet,
      maxClaims: 5,
      maxNextSteps: 3,
    });

    expect(result.verification.verifiedClaims).toBe(1);
    expect(result.verification.rejectedClaims).toBe(2);
    expect(result.verification.rejectedItems).toEqual([
      { kind: 'claim', index: 1, reasons: ['UNKNOWN_EVIDENCE_ID'] },
      { kind: 'claim', index: 2, reasons: ['UNKNOWN_EVIDENCE_ID'] },
    ]);

    // Decoded verified claim carries exact full packet UUIDs, never short aliases.
    const realCallRelId = encoded.aliases.relationToUuid.get(exactCall.id)!;
    const realSiteEvId = encoded.aliases.evidenceToUuid.get(exactCall.siteEv!)!;
    const realToSymId = encoded.aliases.symbolToUuid.get(exactCall.to!)!;
    expect(result.claims[0]!.relationIds).toEqual([realCallRelId]);
    expect(result.claims[0]!.evidenceIds).toEqual([realSiteEvId]);
    expect(result.nextSteps[0]!.symbolId).toBe(realToSymId);
    expect(result.nextSteps[0]!.supportingEvidenceIds).toEqual([realSiteEvId]);

    // Unknown non-alias malformed strings remain untouched so strict schema validation rejects them.
    const untouched = decodeAiModelAliases(
      { claims: [{ evidenceIds: ['not-an-alias-or-uuid'] }] },
      encoded.aliases,
    ) as { claims: { evidenceIds: string[] }[] };
    expect(untouched.claims[0]!.evidenceIds).toEqual(['not-an-alias-or-uuid']);
  });
});
