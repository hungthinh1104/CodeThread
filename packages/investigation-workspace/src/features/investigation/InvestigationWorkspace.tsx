'use client';

import { useState } from 'react';
import { AppHeader, AppStatusBar } from '../shared/AppChrome.tsx';
import { useI18n } from '../shared/i18n/index.tsx';
import { EvidenceInspector } from './EvidenceInspector.tsx';
import { ExplorerRegion } from './ExplorerRegion.tsx';
import { MainRegion } from './MainRegion.tsx';
import { QuickJumpDialog } from './QuickJumpDialog.tsx';
import { ShortcutsDialog } from './ShortcutsDialog.tsx';
import { useWorkbenchLayout } from './useWorkbenchLayout.ts';
import { useWorkspaceController } from './useWorkspaceController.ts';
import { useWorkspaceShortcuts } from './useWorkspaceShortcuts.ts';

function formatExpiry(expiresAt: string, locale: 'en' | 'vi'): string {
  const date = new Date(expiresAt);
  if (Number.isNaN(date.getTime())) return expiresAt;
  return new Intl.DateTimeFormat(locale === 'vi' ? 'vi-VN' : undefined, {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    ...(locale === 'vi' ? { hour12: false } : {}),
  }).format(date);
}

export function InvestigationWorkspace() {
  const { locale, m, format } = useI18n();
  const {
    history,
    inspector,
    workspace,
    sessionExpired,
    onReconnectSession,
    explorerModel,
    mainModel,
    inspectorModel,
  } = useWorkspaceController();
  const layout = useWorkbenchLayout();
  const [quickJumpOpen, setQuickJumpOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);

  useWorkspaceShortcuts({
    enabled: Boolean(workspace && explorerModel.projects),
    quickJumpOpen,
    shortcutsOpen,
    inspectorModal: inspector.inspectorModal,
    aiEnabled: mainModel.ai.aiStatus.enabled,
    canBack: history.canBack,
    canForward: history.canForward,
    onToggleQuickJump: () => {
      setShortcutsOpen(false);
      setQuickJumpOpen((prev) => !prev);
    },
    onToggleShortcuts: () => {
      setQuickJumpOpen(false);
      setShortcutsOpen((prev) => !prev);
    },
    onMoveHistory: history.move,
    onSelectView: mainModel.onViewChange,
    onToggleExplorer: layout.toggleExplorer,
    onToggleInspector: layout.toggleInspector,
  });

  const activeRepo = explorerModel.repositories.find(
    (item) => item.id === explorerModel.selectedRepositoryId,
  );
  const handleSelectEvidence = (
    id: string,
    trigger: HTMLElement | null,
    relationId?: string,
    verifiedFromPath?: boolean,
  ) => {
    layout.expandInspector();
    mainModel.onSelectEvidence(id, trigger, relationId, verifiedFromPath);
  };

  const modalOpen = inspector.inspectorModal || quickJumpOpen || shortcutsOpen;
  const handleFilterModule = (directory: string) => {
    layout.expandExplorer();
    mainModel.onFilterModule(directory);
  };

  return (
    <div className="page-shell">
      <AppHeader
        screen="investigate"
        title="Investigation Workspace"
        activeScanId={workspace?.scanId ?? null}
        inert={modalOpen}
        context={
          workspace && activeRepo ? (
            <>
              <span className="header-context-repo">{activeRepo.label}</span>
              <span aria-hidden="true">·</span>
              <code>{workspace.revision}</code>
            </>
          ) : null
        }
        actions={
          <>
            {workspace && explorerModel.projects ? (
              <button
                id="quick-jump-trigger"
                type="button"
                className="btn-subtle quick-jump-trigger"
                onClick={() => setQuickJumpOpen(true)}
                title={`${m.comprehension.quickJumpHeading} (Ctrl+K)`}
              >
                <span>{m.comprehension.quickJumpBtn}</span>
                <kbd className="kbd-hint">Ctrl+K</kbd>
              </button>
            ) : null}
            <nav className="history-controls" aria-label={m.nav.historyLabel}>
              <button
                type="button"
                onClick={() => history.move(-1)}
                disabled={!history.canBack}
                title={m.nav.backTitle}
              >
                {m.nav.back}
              </button>
              <button
                type="button"
                onClick={() => history.move(1)}
                disabled={!history.canForward}
                title={m.nav.forwardTitle}
              >
                {m.nav.forward}
              </button>
              {history.total > 1 ? (
                <span
                  className="history-position"
                  aria-live="polite"
                  aria-label={format(m.nav.historyStepLabel, {
                    step: history.step,
                    total: history.total,
                  })}
                >
                  {history.step}/{history.total}
                </span>
              ) : null}
            </nav>
            <button
              id="inspector-toggle"
              ref={inspector.inspectorTriggerRef}
              type="button"
              hidden={!inspector.compactViewport}
              aria-expanded={inspector.inspectorModal}
              aria-controls="evidence-inspector"
              aria-haspopup="dialog"
              onClick={(event) => inspector.openInspector(event.currentTarget)}
            >
              {m.nav.evidence}
            </button>
          </>
        }
      />
      <div className="workspace-grid">
        <ExplorerRegion
          inert={modalOpen}
          compact={inspector.compactViewport}
          collapsed={!inspector.compactViewport && layout.explorerCollapsed}
          width={layout.explorerWidth}
          onToggleCollapse={layout.toggleExplorer}
          onResizePointerDown={(event) => layout.startResize('explorer', event)}
          onResizeKeyDown={(event) =>
            layout.handleResizeKeyDown('explorer', event)
          }
          onResetWidth={layout.resetExplorerWidth}
          model={explorerModel}
        />
        <MainRegion
          inert={modalOpen}
          headingRef={inspector.workspaceHeadingRef}
          model={{
            ...mainModel,
            onSelectEvidence: handleSelectEvidence,
            onFilterModule: handleFilterModule,
          }}
        />
        <EvidenceInspector
          item={inspectorModel.item}
          evidenceRole={inspectorModel.evidenceRole}
          loading={inspectorModel.loading}
          error={inspectorModel.error}
          onRetry={inspectorModel.onRetry}
          compact={inspector.compactViewport}
          open={inspector.inspectorOpen}
          collapsed={layout.inspectorCollapsed}
          dockPosition={layout.isMediumDock ? 'bottom' : 'right'}
          dockSize={
            layout.isMediumDock ? layout.inspectorHeight : layout.inspectorWidth
          }
          onToggleCollapse={layout.toggleInspector}
          onResizePointerDown={(event) =>
            layout.startResize(
              layout.isMediumDock ? 'inspector-y' : 'inspector-x',
              event,
            )
          }
          onResizeKeyDown={(event) =>
            layout.handleResizeKeyDown(
              layout.isMediumDock ? 'inspector-y' : 'inspector-x',
              event,
            )
          }
          onResetSize={layout.resetInspectorSize}
          onClose={inspector.closeInspector}
          closeButtonRef={inspector.inspectorCloseRef}
        />
      </div>
      <AppStatusBar
        summary={
          workspace ? m.comprehension.shortcutsHint : m.status.pinnedStatic
        }
        inert={modalOpen}
        leftExtra={
          <>
            <button
              id="shortcuts-help-trigger"
              className="status-btn shortcuts-help-btn"
              type="button"
              aria-label={m.comprehension.shortcutsBtnLabel}
              title={m.comprehension.shortcutsBtnLabel}
              onClick={() => {
                setQuickJumpOpen(false);
                setShortcutsOpen(true);
              }}
            >
              ?
            </button>
            {!inspector.compactViewport && layout.isCustomized ? (
              <button
                className="status-btn"
                type="button"
                onClick={layout.resetLayout}
              >
                {m.status.resetLayout}
              </button>
            ) : null}
          </>
        }
        rightExtra={
          workspace ? (
            sessionExpired ? (
              <span role="status">
                <button
                  type="button"
                  className="status-btn status-expired"
                  onClick={onReconnectSession}
                >
                  {m.status.sessionExpired}
                </button>
              </span>
            ) : (
              <span className="status-expiry">
                {format(m.status.expiresAt, {
                  time: formatExpiry(workspace.expiresAt, locale),
                })}
              </span>
            )
          ) : null
        }
        theme={layout.theme}
        onThemeChange={layout.setTheme}
      />
      <QuickJumpDialog
        open={quickJumpOpen}
        workspace={workspace}
        projects={explorerModel.projects}
        scope={mainModel.scope}
        onClose={() => setQuickJumpOpen(false)}
        onChooseSymbol={explorerModel.onChooseSymbol}
      />
      <ShortcutsDialog
        open={shortcutsOpen}
        aiEnabled={mainModel.ai.aiStatus.enabled}
        onClose={() => setShortcutsOpen(false)}
      />
    </div>
  );
}
