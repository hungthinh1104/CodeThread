'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import type { ScanRecord } from '../shared/admin-api.ts';
import {
  formatActivationResult,
  formatDateTime,
  useI18n,
} from '../shared/i18n/index.tsx';
import { ScanStateBadge } from '../shared/StatusChrome.tsx';

type Props = {
  scan: ScanRecord;
  repoLabel: string | null;
  isActiveState: boolean;
  pollPaused: boolean;
};

export function ScanMetadataPanel({
  scan,
  repoLabel,
  isActiveState,
  pollPaused,
}: Props) {
  const { locale, m, format } = useI18n();
  const [copiedField, setCopiedField] = useState<'scanId' | 'commit' | null>(
    null,
  );
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    },
    [],
  );

  function copyValue(field: 'scanId' | 'commit', value: string) {
    if (!navigator.clipboard?.writeText) return;
    void navigator.clipboard
      .writeText(value)
      .then(() => {
        setCopiedField(field);
        if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
        copyTimerRef.current = setTimeout(() => setCopiedField(null), 1800);
      })
      .catch(() => {});
  }

  return (
    <>
      <div className="scan-status-banner">
        <ScanStateBadge state={scan.state} />
        {scan.activation_result ? (
          <span className="muted small" title={scan.activation_result}>
            {m.scan.activationLabel}{' '}
            <strong>{formatActivationResult(m, scan.activation_result)}</strong>
          </span>
        ) : null}
      </div>
      {scan.activation_result === 'stale' ? (
        <p className="notice warning" role="status">
          {m.scan.staleNotice}
        </p>
      ) : null}
      {isActiveState ? (
        <div className="scan-actions">
          <span className="muted small" role="status">
            {pollPaused ? m.scan.pollingPausedMsg : m.scan.pollingActive}
          </span>
        </div>
      ) : null}
      {scan.error_code || scan.error_message ? (
        <div className="notice error" role="alert">
          <span>
            <strong>{scan.error_code ?? 'SCAN_FAILED'}:</strong>{' '}
            {scan.error_message ?? 'Scan did not complete.'}
          </span>
        </div>
      ) : null}
      <dl className="evidence-meta">
        {repoLabel ? (
          <div>
            <dt>{m.scan.metaRepository}</dt>
            <dd>
              <Link href="/repositories">
                <strong>{repoLabel}</strong>
              </Link>
            </dd>
          </div>
        ) : null}
        <div>
          <dt>{m.scan.metaScanId}</dt>
          <dd className="meta-copy-row">
            <code>{scan.id}</code>
            <button
              type="button"
              className="btn-ghost small-btn"
              onClick={() => copyValue('scanId', scan.id)}
            >
              {copiedField === 'scanId'
                ? m.comprehension.copiedValueBtn
                : m.comprehension.copyValueBtn}
            </button>
          </dd>
        </div>
        <div>
          <dt>{m.scan.metaRepoId}</dt>
          <dd>
            <code>{scan.repository_id}</code>
          </dd>
        </div>
        <div>
          <dt>{m.scan.metaRevision}</dt>
          <dd>
            <code>{scan.revision_selector}</code>
          </dd>
        </div>
        <div>
          <dt>{m.comprehension.metaScope}</dt>
          <dd>
            {scan.path_prefixes && scan.path_prefixes.length > 0 ? (
              <code>{scan.path_prefixes.join(', ')}</code>
            ) : (
              <span>{m.comprehension.scopeWholeRepo}</span>
            )}
          </dd>
        </div>
        <div>
          <dt>{m.scan.metaCommit}</dt>
          <dd className="meta-copy-row">
            <code>{scan.git_commit_oid ?? m.scan.notPinnedYet}</code>
            {scan.git_commit_oid ? (
              <button
                type="button"
                className="btn-ghost small-btn"
                onClick={() => copyValue('commit', scan.git_commit_oid!)}
              >
                {copiedField === 'commit'
                  ? m.comprehension.copiedValueBtn
                  : m.comprehension.copyValueBtn}
              </button>
            ) : null}
          </dd>
        </div>
        <div>
          <dt>{m.scan.metaTree}</dt>
          <dd>
            <code>{scan.git_tree_oid ?? '—'}</code>
          </dd>
        </div>
        <div>
          <dt>{m.scan.metaGeneration}</dt>
          <dd>
            {format(m.scan.generationAttempt, {
              generation: scan.generation,
              attempt: scan.attempt,
            })}
          </dd>
        </div>
        <div>
          <dt>{m.scan.metaCreated}</dt>
          <dd>{formatDateTime(scan.created_at, locale)}</dd>
        </div>
        <div>
          <dt>{m.scan.metaUpdated}</dt>
          <dd>{formatDateTime(scan.updated_at, locale)}</dd>
        </div>
      </dl>
    </>
  );
}
