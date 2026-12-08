import { useEffect } from 'react';
import type { NavigationEntry } from './useWorkspaceHistory.ts';

type ShortcutsInput = {
  enabled: boolean;
  quickJumpOpen: boolean;
  inspectorModal: boolean;
  aiEnabled: boolean;
  canBack: boolean;
  canForward: boolean;
  onToggleQuickJump: () => void;
  onMoveHistory: (step: -1 | 1) => void;
  onSelectView: (view: NavigationEntry['view']) => void;
  onToggleExplorer: () => void;
  onToggleInspector: () => void;
};

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return target.isContentEditable;
}

export function useWorkspaceShortcuts(input: ShortcutsInput) {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (input.inspectorModal) return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        if (!input.enabled) return;
        event.preventDefault();
        input.onToggleQuickJump();
        return;
      }
      if (input.quickJumpOpen) return;
      if (event.altKey && !event.ctrlKey && !event.metaKey) {
        if (event.key === 'ArrowLeft' && input.canBack) {
          event.preventDefault();
          input.onMoveHistory(-1);
        } else if (event.key === 'ArrowRight' && input.canForward) {
          event.preventDefault();
          input.onMoveHistory(1);
        }
        return;
      }
      if (
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        isTypingTarget(event.target)
      )
        return;

      if (event.key === '/' && input.enabled) {
        event.preventDefault();
        input.onToggleQuickJump();
      } else if (event.key === '[') {
        event.preventDefault();
        input.onToggleExplorer();
      } else if (event.key === ']') {
        event.preventDefault();
        input.onToggleInspector();
      } else if (event.key === '1') {
        input.onSelectView('source');
      } else if (event.key === '2') {
        input.onSelectView('trace');
      } else if (event.key === '3') {
        input.onSelectView('paths');
      } else if (event.key === '4') {
        input.onSelectView('tests');
      } else if (event.key === '5' && input.aiEnabled) {
        input.onSelectView('notes');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    input.enabled,
    input.quickJumpOpen,
    input.inspectorModal,
    input.aiEnabled,
    input.canBack,
    input.canForward,
    input.onToggleQuickJump,
    input.onMoveHistory,
    input.onSelectView,
    input.onToggleExplorer,
    input.onToggleInspector,
  ]);
}
