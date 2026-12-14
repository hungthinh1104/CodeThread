import {
  useEffect,
  useLayoutEffect,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent,
  type RefObject,
} from 'react';
import { useI18n } from '../shared/i18n/index.tsx';
import { CodeExcerpt } from './CodeExcerpt.tsx';
import type { EvidenceProjection } from './types.ts';

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? useLayoutEffect : useEffect;

type EvidenceItem = EvidenceProjection['items'][number];

type EvidenceRole = 'declaration' | 'occurrence' | 'observation';

type Props = {
  item: EvidenceItem | null;
  evidenceRole?: EvidenceRole | null;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  compact: boolean;
  open: boolean;
  collapsed: boolean;
  dockPosition: 'right' | 'bottom';
  dockSize: number;
  onToggleCollapse: () => void;
  onResizePointerDown: (event: PointerEvent<HTMLDivElement>) => void;
  onResizeKeyDown: (event: ReactKeyboardEvent<HTMLDivElement>) => void;
  onResetSize: () => void;
  onClose: () => void;
  closeButtonRef: RefObject<HTMLButtonElement | null>;
};

export function EvidenceInspector(props: Props) {
  const { m, format } = useI18n();
  const [copyStatus, setCopyStatus] = useState<
    'idle' | 'copied' | 'unavailable'
  >('idle');
  const evidenceRoleLabel: Record<EvidenceRole, string> = {
    declaration: m.evidence.roleDeclaration,
    occurrence: m.evidence.roleOccurrence,
    observation: m.evidence.roleObservation,
  };

  useEffect(() => {
    setCopyStatus('idle');
  }, [props.item]);

  useEffect(() => {
    if (copyStatus === 'idle') return;
    const timer = setTimeout(() => setCopyStatus('idle'), 1800);
    return () => clearTimeout(timer);
  }, [copyStatus]);

  useIsomorphicLayoutEffect(() => {
    if (!props.compact || !props.open) return;
    props.closeButtonRef.current?.focus();
  }, [props.compact, props.open, props.closeButtonRef]);

  useEffect(() => {
    if (!props.compact || !props.open) return;
    const close = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        props.onClose();
        return;
      }
      if (event.key !== 'Tab') return;
      const panel = document.getElementById('evidence-inspector');
      const focusable = panel?.querySelectorAll<HTMLElement>(
        'button:not(:disabled):not([hidden]), a[href], input:not(:disabled), select:not(:disabled), [tabindex]:not([tabindex="-1"])',
      );
      if (!focusable?.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last?.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first?.focus();
      }
    };
    document.addEventListener('keydown', close);
    return () => document.removeEventListener('keydown', close);
  }, [props.compact, props.open, props.onClose]);

  return (
    <>
      {props.compact && props.open ? (
        <button
          className="inspector-backdrop"
          type="button"
          aria-hidden="true"
          tabIndex={-1}
          onClick={props.onClose}
        />
      ) : null}
      <aside
        id="evidence-inspector"
        className={`region inspector${props.compact ? ' inspector-drawer' : ''}${props.open ? ' is-open' : ''}${!props.compact && props.collapsed ? ' is-collapsed' : ''}`}
        aria-labelledby="evidence-heading"
        aria-hidden={props.compact ? !props.open : undefined}
        aria-modal={props.compact ? props.open : undefined}
        role={props.compact ? 'dialog' : undefined}
        hidden={props.compact && !props.open}
        inert={props.compact && !props.open}
      >
        {!props.compact && !props.collapsed ? (
          <div
            className={`pane-resizer ${props.dockPosition === 'bottom' ? 'resizer-top' : 'resizer-left'}`}
            role="separator"
            aria-orientation={
              props.dockPosition === 'bottom' ? 'horizontal' : 'vertical'
            }
            aria-label="Resize evidence inspector"
            aria-valuenow={props.dockSize}
            aria-valuemin={props.dockPosition === 'bottom' ? 150 : 260}
            aria-valuemax={props.dockPosition === 'bottom' ? 480 : 540}
            tabIndex={0}
            title="Drag to resize evidence dock (double-click to reset)"
            onPointerDown={props.onResizePointerDown}
            onKeyDown={props.onResizeKeyDown}
            onDoubleClick={props.onResetSize}
          />
        ) : null}
        <div className="inspector-header pane-header">
          <div className="pane-header-text">
            <h2 id="evidence-heading">{m.evidence.heading}</h2>
          </div>
          {!props.compact ? (
            <button
              className={`btn-ghost dock-collapse-btn${props.collapsed && props.dockPosition === 'right' ? ' pane-rail-btn' : ''}`}
              type="button"
              aria-expanded={!props.collapsed}
              aria-label={
                props.collapsed
                  ? m.evidence.expandTitle
                  : m.evidence.collapseTitle
              }
              title={
                props.collapsed
                  ? m.evidence.expandTitle
                  : m.evidence.collapseTitle
              }
              onClick={props.onToggleCollapse}
            >
              {props.collapsed
                ? props.dockPosition === 'right'
                  ? m.evidence.heading
                  : m.common.expand
                : m.common.collapse}
            </button>
          ) : null}
          <button
            id="close-inspector"
            ref={props.closeButtonRef}
            className="inspector-close"
            type="button"
            hidden={!props.compact}
            onClick={props.onClose}
          >
            {m.evidence.closeEvidence}
          </button>
        </div>
        <div className="pane-body" hidden={!props.compact && props.collapsed}>
          {props.loading ? <p role="status">{m.evidence.loading}</p> : null}
          {props.error ? (
            <div className="notice error" role="alert">
              <span>{props.error}</span>
              <button type="button" onClick={props.onRetry}>
                {m.evidence.retryEvidence}
              </button>
            </div>
          ) : null}
          {!props.item && !props.loading && !props.error ? (
            <p className="inspector-empty">{m.evidence.empty}</p>
          ) : null}
          {props.item?.status === 'available' ? (
            <div className="evidence-card">
              <div className="evidence-details">
                <div className="evidence-role-row">
                  {props.evidenceRole ? (
                    <p className={`evidence-role role-${props.evidenceRole}`}>
                      {evidenceRoleLabel[props.evidenceRole]}
                    </p>
                  ) : (
                    <span />
                  )}
                  <button
                    className="btn-ghost copy-ref-btn"
                    type="button"
                    aria-label={
                      copyStatus === 'copied'
                        ? m.evidence.copied
                        : copyStatus === 'unavailable'
                          ? m.evidence.copyUnavailable
                          : m.evidence.copyRef
                    }
                    onClick={() => {
                      const refText =
                        props.item?.status === 'available'
                          ? `${props.item.filePath}:${props.item.evidence.range.start.line}`
                          : '';
                      if (!refText || !navigator.clipboard?.writeText) {
                        setCopyStatus('unavailable');
                        return;
                      }
                      void navigator.clipboard.writeText(refText).then(
                        () => setCopyStatus('copied'),
                        () => setCopyStatus('unavailable'),
                      );
                    }}
                  >
                    {copyStatus === 'copied'
                      ? m.evidence.copied
                      : copyStatus === 'unavailable'
                        ? m.evidence.copyUnavailable
                        : m.evidence.copyRef}
                  </button>
                  <span className="sr-only" role="status" aria-live="polite">
                    {copyStatus === 'copied'
                      ? `${m.evidence.copied} ${props.item.filePath}:${props.item.evidence.range.start.line}`
                      : copyStatus === 'unavailable'
                        ? m.evidence.copyUnavailable
                        : ''}
                  </span>
                </div>
                <p className="evidence-hint">
                  {props.evidenceRole === 'declaration'
                    ? m.evidence.hintDeclaration
                    : props.evidenceRole === 'observation'
                      ? m.evidence.hintObservation
                      : m.evidence.hintOccurrence}
                </p>
                <dl className="evidence-meta">
                  <div>
                    <dt>{m.evidence.labelSource}</dt>
                    <dd>
                      <code>
                        {props.item.filePath}:
                        {props.item.evidence.range.start.line}:
                        {props.item.evidence.range.start.column}
                      </code>
                    </dd>
                  </div>
                  <div>
                    <dt>{m.evidence.labelSha256}</dt>
                    <dd>
                      <code
                        className="hash"
                        title={props.item.evidence.contentHash}
                      >
                        {props.item.evidence.contentHash}
                      </code>
                    </dd>
                  </div>
                  <div>
                    <dt>{m.evidence.labelExtractor}</dt>
                    <dd>
                      {props.item.evidence.extractor.name}{' '}
                      {props.item.evidence.extractor.version}
                    </dd>
                  </div>
                </dl>
              </div>
              <div className="evidence-code-col">
                <CodeExcerpt
                  text={props.item.text}
                  startLine={props.item.evidence.range.start.line}
                  focusable
                />
                <p className="caption">{m.evidence.caption}</p>
              </div>
            </div>
          ) : null}
          {props.item?.status === 'unavailable' ? (
            <p className="notice warning" role="status">
              {format(m.evidence.unavailable, { code: props.item.code })}
            </p>
          ) : null}
        </div>
      </aside>
    </>
  );
}
