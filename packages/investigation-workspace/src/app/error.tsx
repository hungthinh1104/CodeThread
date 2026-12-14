'use client';

import { useI18n } from '../features/shared/i18n/index.tsx';

export default function WorkspaceError({
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const { m } = useI18n();
  return (
    <main className="page-shell">
      <section className="region" role="alert">
        <h1>{m.comprehension.errorBoundaryTitle}</h1>
        <p className="muted">{m.comprehension.errorBoundaryBody}</p>
        <button type="button" onClick={reset}>
          {m.comprehension.errorBoundaryReload}
        </button>
      </section>
    </main>
  );
}
