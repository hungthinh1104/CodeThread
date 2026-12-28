'use client';

import { useEffect, useRef } from 'react';
import { useI18n } from '../shared/i18n/index.tsx';

type Props = {
  open: boolean;
  aiEnabled: boolean;
  onClose: () => void;
};

export function ShortcutsDialog({ open, aiEnabled, onClose }: Props) {
  const { m } = useI18n();
  const c = m.comprehension;
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) {
      const prev = previousFocusRef.current;
      previousFocusRef.current = null;
      if (prev?.isConnected) prev.focus();
      return;
    }
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    window.requestAnimationFrame(() => closeButtonRef.current?.focus());
  }, [open]);

  if (!open) return null;

  const rows: readonly { keys: readonly string[]; label: string }[] = [
    { keys: ['Ctrl+K', '/'], label: c.shortcutQuickJump },
    { keys: ['Alt+←', 'Alt+→'], label: c.shortcutHistory },
    {
      keys: [aiEnabled ? '1–5' : '1–4'],
      label: c.shortcutSwitchTabs,
    },
    { keys: ['['], label: c.shortcutToggleExplorer },
    { keys: [']'], label: c.shortcutToggleInspector },
    { keys: ['?'], label: c.shortcutToggleHelp },
    { keys: ['Esc'], label: c.shortcutCloseDialog },
  ];

  return (
    <div
      className="quick-jump-backdrop"
      role="presentation"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        id="shortcuts-dialog"
        className="quick-jump-dialog shortcuts-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="shortcuts-dialog-heading"
        onKeyDown={(event) => {
          if (event.key === 'Escape' || event.key === '?') {
            event.preventDefault();
            onClose();
          } else if (event.key === 'Tab' && dialogRef.current) {
            const focusables = Array.from(
              dialogRef.current.querySelectorAll<HTMLElement>(
                'button:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])',
              ),
            );
            if (focusables.length > 0) {
              const first = focusables[0]!;
              const last = focusables[focusables.length - 1]!;
              if (event.shiftKey && document.activeElement === first) {
                event.preventDefault();
                last.focus();
              } else if (!event.shiftKey && document.activeElement === last) {
                event.preventDefault();
                first.focus();
              }
            }
          }
        }}
      >
        <div className="shortcuts-dialog-head">
          <h2 id="shortcuts-dialog-heading">{c.shortcutsHeading}</h2>
          <button
            ref={closeButtonRef}
            type="button"
            className="btn-ghost small-btn"
            onClick={onClose}
          >
            {m.common.done}
          </button>
        </div>
        <dl className="shortcuts-list">
          {rows.map((row) => (
            <div className="shortcuts-row" key={row.label}>
              <dt className="shortcuts-keys">
                {row.keys.map((key) => (
                  <kbd className="kbd-hint" key={key}>
                    {key}
                  </kbd>
                ))}
              </dt>
              <dd>{row.label}</dd>
            </div>
          ))}
        </dl>
      </div>
    </div>
  );
}
