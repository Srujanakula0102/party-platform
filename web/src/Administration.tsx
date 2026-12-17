import { useEffect, useState, type FormEvent } from 'react';
import { api, errorText, minimumPasswordLength, nameInLanguage, roleName, roles, type Language, type Role, type Translate } from './api';
import { LoadingSkeleton } from './LoadingSkeleton';
import { schemeHeading, type SchemeHeadingMode } from './PartyBrand';

type Kind = 'district' | 'mandal' | 'village';
interface Area { id: number; name: string; teluguName?: string | null; districtId?: number; mandalId?: number }
interface Account { id: string; displayName: string; phoneNumber: string; role: Role; isEnabled: boolean;
  districtId?: number; mandalId?: number; villageId?: number }
interface Scheme { id: number; name: string; teluguName?: string | null; active: boolean }
interface Setup { districts: Area[]; mandals: Area[]; villages: Area[]; accounts: Account[] }
interface Props { t: Translate; language: Language; schemeMode: SchemeHeadingMode }

export function Administration({ t, language, schemeMode }: Props) {
  const [tab, setTab] = useState<'areas' | 'accounts' | 'schemes'>('areas');
  const [setup, setSetup] = useState<Setup | null>(null);
  const [schemes, setSchemes] = useState<Scheme[]>([]);
  const [kind, setKind] = useState<Kind>('district');
  const [districtFilter, setDistrictFilter] = useState('');
  const [mandalFilter, setMandalFilter] = useState('');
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
  const parents = kind === 'mandal' ? setup?.districts : setup?.mandals;
  const visibleMandals = setup?.mandals.filter(row => !districtFilter || String(row.districtId) === districtFilter) ?? [];
  const visibleVillages = setup?.villages.filter(row => (!districtFilter || String(row.districtId) === districtFilter ||
    visibleMandals.some(mandal => mandal.id === row.mandalId)) && (!mandalFilter || String(row.mandalId) === mandalFilter)) ?? [];
  const scopedAreas = draftRole === 'DistrictHead' ? setup?.districts : draftRole === 'MandalHead' ? setup?.mandals : setup?.villages;
  const needsScope = draftRole !== '' && draftRole !== 'Admin' && draftRole !== 'PartyChief';
  const activeSchemes = schemes.filter(row => row.active).length;
  const newRecord = () => { chooseArea(); chooseAccount(); selectScheme(undefined); };
  const sectionLabels = { areas: t('Areas', 'ప్రాంతాలు'), accounts: t('Accounts', 'ఖాతాలు'), schemes: schemeHeading(t, schemeMode) };

  return (
    <section className="admin-management" data-screen={'administration-' + tab}>
      <header className="admin-page-title admin-progress-heading">
        <div><p>{t('Administration', 'నిర్వహణ')}</p><h1>{sectionLabels[tab]}</h1></div>
        <button type="button" className="button primary" disabled={busy} onClick={newRecord}>
          {tab === 'areas' ? t('Add area', 'ప్రాంతం జోడించండి') : tab === 'accounts'
            ? t('Create account', 'ఖాతా సృష్టించండి') : t('Add scheme', 'పథకం జోడించండి')}
        </button>
      </header>
      <div className="tabs secondary-tabs">
        <button className={tab === 'areas' ? 'active' : ''} disabled={busy} onClick={() => openTab('areas')}>{t('Areas', 'ప్రాంతాలు')}</button>
        <button className={tab === 'accounts' ? 'active' : ''} disabled={busy} onClick={() => openTab('accounts')}>{t('Accounts', 'ఖాతాలు')}</button>
        <button className={tab === 'schemes' ? 'active' : ''} disabled={busy} onClick={() => openTab('schemes')}>{sectionLabels.schemes}</button>
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      {message && <p className="notice" role="status">{message}</p>}
      {busy && <LoadingSkeleton variant="progress" label={t('Saving settings…', 'సెట్టింగులు సేవ్ అవుతున్నాయి…')} />}
      {!setup ? (!error && <LoadingSkeleton variant="settings" label={t('Loading settings…', 'సెట్టింగులు లోడ్ అవుతున్నాయి…')} />) :
        <>
            {tab === 'areas' && <>
              <div className="area-directory">
                {([
                  ['district', setup.districts, districtFilter],
                  ['mandal', visibleMandals, mandalFilter],
                  ['village', visibleVillages, kind === 'village' ? area?.id : undefined],
                ] as const).map(([level, rows, selected]) =>
                  <section key={level} className="panel area-level">
                    <h2>{names[level]}</h2>
                    <div className="record-list">
                      {rows.map(row => <button type="button" key={row.id} disabled={busy}
                        className={String(row.id) === String(selected) ? 'selected' : ''} onClick={() => {
                          setKind(level);
                          if (level === 'district') { setDistrictFilter(String(row.id)); setMandalFilter(''); }
                          if (level === 'mandal') setMandalFilter(String(row.id));
                          chooseArea(row);
                        }}>{nameInLanguage(row, language)}</button>)}
                      {!rows.length && <p className="muted">{t('No areas to show.', 'చూపించడానికి ప్రాంతాలు లేవు.')}</p>}
                    </div>
                  </section>)}
              </div>
              {(districtFilter || mandalFilter) && <button type="button" className="button secondary area-clear"
                disabled={busy} onClick={() => { setDistrictFilter(''); setMandalFilter(''); chooseArea(); }}>
                {t('Show all areas', 'అన్ని ప్రాంతాలను చూపించండి')}
              </button>}
            </>}
          {tab === 'schemes' && <dl className="directory-metrics">
            <div><dt>{t('Total schemes', 'మొత్తం పథకాలు')}</dt><dd>{schemes.length}</dd></div>
            <div><dt>{t('Active', 'క్రియాశీలం')}</dt><dd>{activeSchemes}</dd></div>
            <div><dt>{t('Inactive', 'నిష్క్రియం')}</dt><dd>{schemes.length - activeSchemes}</dd></div>
          </dl>}
          <div className={tab === 'areas' ? 'admin-area-editor' : 'split admin-directory-split'}>
            {tab === 'accounts' && (
              <section className="panel admin-directory">
                <h2>{t('Account directory', 'ఖాతాల జాబితా')}</h2>
                <div className="directory-scroll"><table>
                  <thead><tr><th scope="col">{t('Name', 'పేరు')}</th><th scope="col">{t('Role', 'పాత్ర')}</th>
                    <th scope="col">{t('Status', 'స్థితి')}</th></tr></thead>
                  <tbody>{setup.accounts.map(row => <tr key={row.id} data-selected={account?.id === row.id}>
                    <th scope="row"><button type="button" className="directory-link" onClick={() => chooseAccount(row)}>{row.displayName}</button></th>
                    <td>{roleName(row.role, t)}</td><td><span className="directory-status" data-active={row.isEnabled}>
                      {row.isEnabled ? t('Enabled', 'సక్రియం') : t('Disabled', 'నిలిపివేయబడింది')}</span></td>
                  </tr>)}</tbody>
                </table></div>
              </section>
            )}
            {tab === 'schemes' && (
              <section className="panel admin-directory">
                <h2>{schemeHeading(t, schemeMode, t('Welfare schemes directory', 'సంక్షేమ పథకాల జాబితా'))}</h2>
                <div className="directory-scroll"><table>
                  <thead><tr><th scope="col">{t('Name', 'పేరు')}</th><th scope="col">{t('Telugu name', 'తెలుగు పేరు')}</th>
                    <th scope="col">{t('Status', 'స్థితి')}</th></tr></thead>
                  <tbody>{schemes.map(row => <tr key={row.id} data-selected={scheme?.id === row.id}>
                    <th scope="row"><button type="button" className="directory-link" onClick={() => selectScheme(row)}>{row.name}</button></th>
                    <td>{row.teluguName || '—'}</td><td><span className="directory-status" data-active={row.active}>
                      {row.active ? t('Active', 'క్రియాశీలం') : t('Inactive', 'నిష్క్రియం')}</span></td>
                  </tr>)}</tbody>
                </table></div>
              </section>
            )}
          {tab === 'areas' && area && confirmAreaDeletion ? <form key={`${kind}-${area.id}-delete`} className="panel form-stack admin-directory-danger" onSubmit={deleteArea}>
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
          </form> : <form key={tab + kind + (area?.id ?? '') + (account?.id ?? '') + (scheme?.id ?? '') + reset} className="panel form-stack admin-edit-panel" onSubmit={save}>
            {tab !== 'accounts' && <>
              <h2>{tab === 'areas' ? t('Area details', 'ప్రాంత వివరాలు') : schemeHeading(t, schemeMode,
                t('Scheme details', 'పథకం వివరాలు'))}</h2>
              {tab === 'areas' && !area && <label>{t('Area type', 'ప్రాంతం రకం')}
                <select value={kind} disabled={busy} onChange={event => setKind(event.target.value as Kind)}>
                  {Object.entries(names).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
              </label>}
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
        </div></>}
    </section>
  );
}
