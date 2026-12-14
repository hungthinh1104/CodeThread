'use client';

import { useI18n } from '../shared/i18n/index.tsx';
import type { CodeSymbol } from './types.ts';

type Connections = {
  callers: CodeSymbol[];
  calls: CodeSymbol[];
  references: CodeSymbol[];
  nonExactCount: number;
  hasAny: boolean;
};

type Props = {
  connections: Connections;
  onFollowSymbol: (symbol: CodeSymbol) => void;
  onOpenTrace: () => void;
};

export function DirectConnectionsCard({
  connections,
  onFollowSymbol,
  onOpenTrace,
}: Props) {
  const { m, format } = useI18n();
  return (
    <section
      className="source-connections-card"
      aria-labelledby="source-connections-heading"
    >
      <div className="source-connections-header">
        <h3 id="source-connections-heading">{m.source.directConnections}</h3>
        <button
          type="button"
          className="btn-subtle small-btn"
          onClick={onOpenTrace}
        >
          {m.source.openInTrace}
        </button>
      </div>
      {connections.hasAny ? (
        <div className="source-connections-groups">
          {connections.callers.length > 0 ? (
            <div className="source-connections-row">
              <span className="source-connections-label">
                {m.source.calledBy}
              </span>
              <div className="source-connections-chips">
                {connections.callers.slice(0, 6).map((sym) => (
                  <button
                    key={sym.id}
                    type="button"
                    className="btn-subtle source-link-chip"
                    onClick={() => onFollowSymbol(sym)}
                  >
                    {sym.name}
                  </button>
                ))}
                {connections.callers.length > 6 ? (
                  <button
                    type="button"
                    className="btn-ghost small-btn"
                    onClick={onOpenTrace}
                  >
                    {format(m.comprehension.moreConnections, {
                      count: connections.callers.length - 6,
                    })}
                  </button>
                ) : null}
              </div>
            </div>
          ) : null}
          {connections.calls.length > 0 ? (
            <div className="source-connections-row">
              <span className="source-connections-label">{m.source.calls}</span>
              <div className="source-connections-chips">
                {connections.calls.slice(0, 8).map((sym) => (
                  <button
                    key={sym.id}
                    type="button"
                    className="btn-subtle source-link-chip"
                    onClick={() => onFollowSymbol(sym)}
                  >
                    {sym.name}
                  </button>
                ))}
                {connections.calls.length > 8 ? (
                  <button
                    type="button"
                    className="btn-ghost small-btn"
                    onClick={onOpenTrace}
                  >
                    {format(m.comprehension.moreConnections, {
                      count: connections.calls.length - 8,
                    })}
                  </button>
                ) : null}
              </div>
            </div>
          ) : null}
          {connections.references.length > 0 ? (
            <div className="source-connections-row">
              <span className="source-connections-label">
                {m.source.references}
              </span>
              <div className="source-connections-chips">
                {connections.references.slice(0, 8).map((sym) => (
                  <button
                    key={sym.id}
                    type="button"
                    className="btn-subtle source-link-chip source-link-chip-ref"
                    onClick={() => onFollowSymbol(sym)}
                  >
                    {sym.name}
                  </button>
                ))}
                {connections.references.length > 8 ? (
                  <button
                    type="button"
                    className="btn-ghost small-btn"
                    onClick={onOpenTrace}
                  >
                    {format(m.comprehension.moreConnections, {
                      count: connections.references.length - 8,
                    })}
                  </button>
                ) : null}
              </div>
            </div>
          ) : null}
          {connections.nonExactCount > 0 ? (
            <p className="source-connections-unknowns">
              {format(m.source.unknownsNotice, {
                count: connections.nonExactCount,
              })}
            </p>
          ) : null}
        </div>
      ) : (
        <p className="muted small source-connections-empty">
          {m.source.noDirectRelations}
        </p>
      )}
    </section>
  );
}
