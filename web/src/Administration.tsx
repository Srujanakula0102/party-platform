import { useEffect, useState, type FormEvent } from 'react';
import { api, errorText, minimumPasswordLength, nameInLanguage, roleName, roles, type Language, type Role, type Translate } from './api';
import { LoadingSkeleton } from './LoadingSkeleton';

type Kind = 'district' | 'mandal' | 'village';
interface Area { id: number; name: string; teluguName?: string | null; districtId?: number; mandalId?: number }
interface Account { id: string; displayName: string; phoneNumber: string; role: Role; isEnabled: boolean;
  districtId?: number; mandalId?: number; villageId?: number }
interface Scheme { id: number; name: string; teluguName?: string | null; active: boolean }
interface Setup { districts: Area[]; mandals: Area[]; villages: Area[]; accounts: Account[] }
interface Props { t: Translate; language: Language }

export function Administration({ t, language }: Props) {
  const [tab, setTab] = useState<'areas' | 'accounts' | 'schemes'>('areas');
  const [setup, setSetup] = useState<Setup | null>(null);
  const [schemes, setSchemes] = useState<Scheme[]>([]);
  const [kind, setKind] = useState<Kind>('district');
  const [area, selectArea] = useState<Area | undefined>();
  const [confirmAreaDeletion, setConfirmAreaDeletion] = useState(false);
  const [account, selectAccount] = useState<Account | undefined>();
  const [scheme, selectScheme] = useState<Scheme | undefined>();
  const [reset, setReset] = useState(false);
  const [draftRole, setDraftRole] = useState<Role | ''>('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function load() {
    const [nextSetup, nextSchemes] = await Promise.all([api<Setup>('/api/admin/setup'), api<Scheme[]>('/api/admin/schemes')]);
    setSetup(nextSetup);
    setSchemes(nextSchemes);
  }

  useEffect(() => { load().catch(problem => setError(errorText(problem, t))); }, []);

  function chooseAccount(next?: Account) {
    setReset(false);
    selectAccount(next);
    setDraftRole(next?.role ?? '');
  }

  function chooseArea(next?: Area) {
    selectArea(next);
    setConfirmAreaDeletion(false);
    setError('');
  }

  function openTab(next: typeof tab) {
    setTab(next);
    setConfirmAreaDeletion(false);
    setError('');
  }

  async function deleteArea(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!area || !confirmAreaDeletion || busy) return;
    const confirmation = String(new FormData(event.currentTarget).get('confirmationName') ?? '').trim();
    if (confirmation !== area.name && confirmation !== area.teluguName) {
      setError(t('Type the exact area name to confirm deletion.', 'తొలగించడాన్ని నిర్ధారించడానికి ప్రాంతం పేరు యథాతథంగా టైప్ చేయండి.'));
      return;
    }
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await api(`/api/admin/areas/${kind}/${area.id}/delete`, { name: confirmation });
      chooseArea();
      setMessage(t('Area deleted.', 'ప్రాంతం తొలగించబడింది.'));
      await load();
    } catch (problem) { setError(errorText(problem, t)); }
    finally { setBusy(false); }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const text = (name: string) => String(data.get(name) ?? '');
    const number = (name: string) => text(name) ? Number(text(name)) : null;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      if (tab === 'areas') {
        await api('/api/admin/areas/' + kind + (area ? '/' + area.id : ''), {
          name: text('name'), teluguName: text('teluguName'), parentId: number('parent'),
        });
        selectArea(undefined);
      } else if (tab === 'accounts') {
        if (reset && account) {
          await api('/api/admin/accounts/' + account.id + '/reset', {
            temporaryPassword: text('temporaryPassword'), adminPassword: text('adminPassword'),
          });
        } else {
          await api('/api/admin/accounts' + (account ? '/' + account.id : ''), {
            displayName: text('displayName'), phone: text('phone'), role: draftRole, areaId: number('area'),
            isEnabled: data.has('enabled'), temporaryPassword: text('temporaryPassword'), adminPassword: text('adminPassword'),
          });
        }
        chooseAccount();
      } else {
        await api('/api/admin/schemes' + (scheme ? '/' + scheme.id : ''), {
          name: text('name'), teluguName: text('teluguName'), active: data.has('active'),
        });
        selectScheme(undefined);
      }
      form.reset();
      setMessage(t('Saved.', 'సేవ్ అయింది.'));
      await load();
    } catch (problem) {
      setError(errorText(problem, t));
    } finally {
      setBusy(false);
    }
  }

  const names: Record<Kind, string> = { district: t('District', 'జిల్లా'), mandal: t('Mandal', 'మండలం'), village: t('Village', 'గ్రామం') };
  const areas = kind === 'district' ? setup?.districts : kind === 'mandal' ? setup?.mandals : setup?.villages;
  const parents = kind === 'mandal' ? setup?.districts : setup?.mandals;
  const scopedAreas = draftRole === 'DistrictHead' ? setup?.districts : draftRole === 'MandalHead' ? setup?.mandals : setup?.villages;
  const needsScope = draftRole !== '' && draftRole !== 'Admin' && draftRole !== 'PartyChief';

  return (
    <section className="panel">
      <div className="tabs secondary-tabs">
        <button className={tab === 'areas' ? 'active' : ''} disabled={busy} onClick={() => openTab('areas')}>{t('Areas', 'ప్రాంతాలు')}</button>
        <button className={tab === 'accounts' ? 'active' : ''} disabled={busy} onClick={() => openTab('accounts')}>{t('Accounts', 'ఖాతాలు')}</button>
        <button className={tab === 'schemes' ? 'active' : ''} disabled={busy} onClick={() => openTab('schemes')}>{t('Schemes', 'పథకాలు')}</button>
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      {message && <p className="notice" role="status">{message}</p>}
      {busy && <LoadingSkeleton variant="progress" label={t('Saving settings…', 'సెట్టింగులు సేవ్ అవుతున్నాయి…')} />}
      {!setup ? (!error && <LoadingSkeleton variant="settings" label={t('Loading settings…', 'సెట్టింగులు లోడ్ అవుతున్నాయి…')} />) :
        <div className="split">
          <div>
            {tab === 'areas' && <>
              <label>{t('Area type', 'ప్రాంతం రకం')}
                <select value={kind} disabled={busy} onChange={e => { setKind(e.target.value as Kind); chooseArea(); }}>
                  {Object.entries(names).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
              </label>
              <div className="record-list">
                {areas?.map(row => <button key={row.id} className={area?.id === row.id ? 'selected' : ''} disabled={busy}
                  onClick={() => chooseArea(row)}>{nameInLanguage(row, language)}</button>)}
              </div>
            </>}
            {tab === 'accounts' && (
              <div className="record-list">
                {setup.accounts.map(row => <button key={row.id} className={account?.id === row.id ? 'selected' : ''}
                  onClick={() => chooseAccount(row)}>{row.displayName}<span>{roleName(row.role, t)}{row.isEnabled ? '' : t(' · Disabled', ' · నిలిపివేయబడింది')}</span></button>)}
              </div>
            )}
            {tab === 'schemes' && (
              <div className="record-list">
                {schemes.map(row => <button key={row.id} className={scheme?.id === row.id ? 'selected' : ''}
                  onClick={() => selectScheme(row)}>{nameInLanguage(row, language)}<span>{row.active ? '' : t('Inactive', 'నిష్క్రియం')}</span></button>)}
              </div>
            )}
            <button className="button secondary" disabled={busy} onClick={() => { chooseArea(); chooseAccount(); selectScheme(undefined); }}>
              {t('New record', 'కొత్త రికార్డు')}
            </button>
          </div>
          {tab === 'areas' && area && confirmAreaDeletion ? <form key={`${kind}-${area.id}-delete`} className="inset form-stack" onSubmit={deleteArea}>
            <h2>{t('Delete area', 'ప్రాంతాన్ని తొలగించండి')}</h2>
            <p>{t('This permanently deletes the selected area.', 'ఇది ఎంచుకున్న ప్రాంతాన్ని శాశ్వతంగా తొలగిస్తుంది.')}</p>
            <label>{t('Type the exact area name', 'ప్రాంతం పేరు యథాతథంగా టైప్ చేయండి')}
              <span>{nameInLanguage(area, language)}</span>
              <input name="confirmationName" required maxLength={120} autoFocus disabled={busy} />
            </label>
            <div className="actions">
              <button className="button danger" disabled={busy}>{t('Confirm delete', 'తొలగింపును నిర్ధారించండి')}</button>
              <button className="button secondary" type="button" disabled={busy} onClick={() => { setConfirmAreaDeletion(false); setError(''); }}>
                {t('Cancel', 'రద్దు')}
              </button>
            </div>
          </form> : <form key={tab + kind + (area?.id ?? '') + (account?.id ?? '') + (scheme?.id ?? '') + reset} className="form-stack" onSubmit={save}>
            {tab !== 'accounts' && <>
              <h2>{tab === 'areas' ? names[kind] : t('Scheme details', 'పథకం వివరాలు')}</h2>
              <label>{t('Name', 'పేరు')}<input required name="name" maxLength={120} defaultValue={tab === 'areas' ? area?.name : scheme?.name} /></label>
              <label>{t('Telugu name', 'తెలుగు పేరు')}<input name="teluguName" maxLength={120} defaultValue={(tab === 'areas' ? area?.teluguName : scheme?.teluguName) ?? ''} /></label>
              {tab === 'areas' && kind !== 'district' && (
                <label>{kind === 'mandal' ? names.district : names.mandal}
                  <select name="parent" required defaultValue={(kind === 'mandal' ? area?.districtId : area?.mandalId) ?? ''}>
                    <option value="">{t('Select an area', 'ప్రాంతాన్ని ఎంచుకోండి')}</option>
                    {parents?.map(row => <option key={row.id} value={row.id}>{nameInLanguage(row, language)}</option>)}
                  </select>
                </label>
              )}
              {tab === 'schemes' && <label className="check"><input type="checkbox" name="active" defaultChecked={scheme?.active ?? true} />{t('Active', 'క్రియాశీలం')}</label>}
            </>}
            {tab === 'accounts' && <>
              <h2>{reset ? t('Reset password', 'పాస్‌వర్డ్ రీసెట్') : t('Account details', 'ఖాతా వివరాలు')}</h2>
              {!reset && <>
                <label>{t('Display name', 'ప్రదర్శన పేరు')}<input name="displayName" defaultValue={account?.displayName} maxLength={120} required /></label>
                <label>{t('Mobile number', 'మొబైల్ నంబర్')}<input name="phone" type="tel" defaultValue={account?.phoneNumber} required /></label>
                <label>{t('Role', 'పాత్ర')}<select value={draftRole} required onChange={e => setDraftRole(e.target.value as Role | '')}>
                  <option value="">{t('Select a role', 'పాత్రను ఎంచుకోండి')}</option>
                  {roles.map(role => <option key={role} value={role}>{roleName(role, t)}</option>)}
                </select></label>
                {needsScope && <label>{t('Assigned area', 'కేటాయించిన ప్రాంతం')}<select key={draftRole} name="area" required
                  defaultValue={draftRole === account?.role ? account?.districtId ?? account?.mandalId ?? account?.villageId ?? '' : ''}>
                  <option value="">{t('Select an area', 'ప్రాంతాన్ని ఎంచుకోండి')}</option>
                  {scopedAreas?.map(row => <option key={row.id} value={row.id}>{nameInLanguage(row, language)}</option>)}
                </select></label>}
                <label className="check"><input type="checkbox" name="enabled" defaultChecked={account?.isEnabled ?? true} />{t('Enabled', 'సక్రియం')}</label>
              </>}
              {(!account || reset) && <label>{t('Temporary password', 'తాత్కాలిక పాస్‌వర్డ్')}
                <input name="temporaryPassword" type="password" autoComplete="new-password" required minLength={minimumPasswordLength} /></label>}
              {(account?.role === 'Admin' || draftRole === 'Admin') && <label>{t('Your Admin password', 'మీ నిర్వాహక పాస్‌వర్డ్')}
                <input name="adminPassword" type="password" autoComplete="current-password" required /></label>}
            </>}
            <div className="actions">
              <button className="button primary" disabled={busy}>{t('Save', 'సేవ్')}</button>
              {tab === 'areas' && area && <button className="button danger" type="button" disabled={busy}
                onClick={() => { setConfirmAreaDeletion(true); setMessage(''); setError(''); }}>
                {t('Delete area', 'ప్రాంతాన్ని తొలగించండి')}
              </button>}
              {tab === 'accounts' && account && <button className="button secondary" type="button" onClick={() => setReset(!reset)}>
                {reset ? t('Cancel', 'రద్దు') : t('Reset password', 'పాస్‌వర్డ్ రీసెట్')}
              </button>}
            </div>
          </form>}
        </div>}
    </section>
  );
}
