import { useState } from 'react';
import type { Translate } from './api';

export interface Branding {
  partyName: string | null;
  logoUrl: string | null;
  revision: string;
}

export function PartyBrand({ branding, t, className = 'brand' }: {
  branding: Pick<Branding, 'partyName' | 'logoUrl'> | null; t: Translate; className?: string;
}) {
  const [failedLogo, setFailedLogo] = useState<string | null>(null);
  const name = branding?.partyName || t('Party Platform', 'పార్టీ ప్లాట్‌ఫారమ్');
  const logo = branding?.logoUrl;
  return <div className={className + ' party-brand'}>
    {logo && logo !== failedLogo ? <img className="brand-icon party-logo" src={logo} alt="" onError={() => setFailedLogo(logo)} />
      : <span className="brand-icon" aria-hidden="true">{Array.from(branding?.partyName || 'P')[0]?.toLocaleUpperCase()}</span>}
    <span className="party-brand-name">{name}</span>
  </div>;
}
