import { useId, useState, type ReactNode } from 'react';
import type { Translate } from './api';

export function WorkspaceNavigation({ label, t, children }: {
  label: string; t: Translate; children: ReactNode;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);

  return <div className="workspace-navigation" data-open={open}>
    <button className="workspace-menu-toggle" type="button" aria-controls={id}
      aria-expanded={open} onClick={() => setOpen(!open)}>
      <span aria-hidden="true">☰</span> {t('Menu', 'మెనూ')}
    </button>
    <nav id={id} aria-label={label} onClick={event => {
      if (event.target instanceof Element && event.target.closest('a')) setOpen(false);
    }}>{children}</nav>
  </div>;
}
