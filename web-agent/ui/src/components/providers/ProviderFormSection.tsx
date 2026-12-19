import type { ReactNode } from 'react';

export function ProviderFormSection({ index, title, children }: { index: string; title: string; children: ReactNode }) {
  return (
    <section className="settings-form-section">
      <header className="settings-form-section-head">
        <span className="settings-form-index" aria-hidden="true">
          {index}
        </span>
        <span className="settings-form-section-title">{title}</span>
      </header>
      {children}
    </section>
  );
}
