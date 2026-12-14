import { formatSymbolKind, useI18n } from '../shared/i18n/index.tsx';
import type { CodeSymbol, SessionProjection } from './types.ts';

type Props = {
  session: SessionProjection;
  onSelectSymbol: (symbol: CodeSymbol) => void;
  onFilterModule: (directory: string) => void;
};

export function ProjectOverview({
  session,
  onSelectSymbol,
  onFilterModule,
}: Props) {
  const { m, format } = useI18n();
  const c = m.comprehension;
  const overview = session.overview;
  const { counts } = session;
  const resolvedLabel =
    counts.callSites > 0
      ? `${Math.round((counts.exact / counts.callSites) * 100)}%`
      : '—';

  return (
    <div
      className="project-overview"
      aria-labelledby="project-overview-heading"
    >
      <div className="project-overview-header">
        <h3 id="project-overview-heading">{c.overviewHeading}</h3>
        <p className="muted small">{c.overviewLead}</p>
      </div>

      <dl className="overview-stats">
        <div className="overview-stat">
          <dt>{c.statFiles}</dt>
          <dd>{counts.files}</dd>
        </div>
        <div className="overview-stat">
          <dt>{c.statSymbols}</dt>
          <dd>{counts.declarations}</dd>
        </div>
        <div className="overview-stat">
          <dt>{c.statExactCalls}</dt>
          <dd>
            {counts.exact}
            <span className="overview-stat-sub">/{counts.callSites}</span>
          </dd>
        </div>
        <div className="overview-stat">
          <dt>{c.statResolutionRate}</dt>
          <dd>{resolvedLabel}</dd>
        </div>
      </dl>

      {overview ? (
        <div className="overview-grid">
          <section
            className="overview-card"
            aria-labelledby="overview-entries-heading"
          >
            <h4 id="overview-entries-heading">{c.entryPointsHeading}</h4>
            <p className="muted small">{c.entryPointsHint}</p>
            {overview.entryPoints.length > 0 ? (
              <ul className="overview-symbol-list">
                {overview.entryPoints.map((item) => (
                  <li key={item.symbol.id}>
                    <button
                      type="button"
                      className="overview-symbol-btn"
                      aria-label={`${item.symbol.name} — ${item.symbol.filePath}:${item.symbol.range.start.line}`}
                      onClick={() => onSelectSymbol(item.symbol)}
                    >
                      <span className="overview-symbol-top">
                        <strong>{item.symbol.name}</strong>
                        <span className="symbol-kind-pill">
                          {formatSymbolKind(m, item.symbol.kind)}
                        </span>
                      </span>
                      <span className="overview-symbol-meta">
                        <span className="overview-degree">
                          {format(c.degreeMeta, {
                            out: item.outgoingCount,
                            in: item.incomingCount,
                          })}
                        </span>
                        <code>
                          {item.symbol.filePath}:{item.symbol.range.start.line}
                        </code>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="muted small">{c.noEntryPoints}</p>
            )}
          </section>

          <section
            className="overview-card"
            aria-labelledby="overview-hotspots-heading"
          >
            <h4 id="overview-hotspots-heading">{c.hotspotsHeading}</h4>
            <p className="muted small">{c.hotspotsHint}</p>
            {overview.hotspots.length > 0 ? (
              <ul className="overview-symbol-list">
                {overview.hotspots.map((item) => (
                  <li key={item.symbol.id}>
                    <button
                      type="button"
                      className="overview-symbol-btn"
                      aria-label={`${item.symbol.name} — ${item.symbol.filePath}:${item.symbol.range.start.line}`}
                      onClick={() => onSelectSymbol(item.symbol)}
                    >
                      <span className="overview-symbol-top">
                        <strong>{item.symbol.name}</strong>
                        <span className="symbol-kind-pill">
                          {formatSymbolKind(m, item.symbol.kind)}
                        </span>
                      </span>
                      <span className="overview-symbol-meta">
                        <span className="overview-degree">
                          {format(c.degreeMeta, {
                            out: item.outgoingCount,
                            in: item.incomingCount,
                          })}
                        </span>
                        <code>
                          {item.symbol.filePath}:{item.symbol.range.start.line}
                        </code>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="muted small">{c.noHotspots}</p>
            )}
          </section>
        </div>
      ) : null}

      {overview && overview.modules.length > 0 ? (
        <section
          className="overview-modules"
          aria-labelledby="overview-modules-heading"
        >
          <div className="overview-modules-head">
            <h4 id="overview-modules-heading">{c.modulesHeading}</h4>
            <span className="muted small">{c.modulesHint}</span>
          </div>
          <div className="overview-module-chips">
            {overview.modules.map((mod) => (
              <button
                key={mod.directory}
                type="button"
                className="btn-subtle overview-module-chip"
                onClick={() =>
                  onFilterModule(
                    mod.directory === '.' ? '' : `${mod.directory}/`,
                  )
                }
              >
                <code>{mod.directory}/</code>
                <span className="muted small">
                  {format(c.moduleMeta, {
                    files: mod.fileCount,
                    symbols: mod.symbolCount,
                  })}
                </span>
              </button>
            ))}
          </div>
        </section>
      ) : null}
    </div>
  );
}
