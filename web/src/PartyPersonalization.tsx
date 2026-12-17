import { useEffect, useState, type FormEvent } from 'react';
import { api, ApiError, errorText, type Translate } from './api';
import { LoadingSkeleton } from './LoadingSkeleton';
import { PartyBrand, schemeHeading, type Branding, type SchemeHeadingMode } from './PartyBrand';
import { brandTheme, defaultThemeColor } from './brandingTheme';

const imageLimit = 1024 * 1024;

export function PartyPersonalization({ branding, t, onChanged }: {
  branding: Branding | null; t: Translate; onChanged: (branding: Branding) => void;
}) {
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  async function refresh() {
    setError('');
    setLoading(true);
    try { onChanged(await api<Branding>('/api/branding')); }
    catch (problem) { setError(errorText(problem, t)); }
    finally { setLoading(false); }
  }

  useEffect(() => { if (!branding) void refresh(); }, []);

  return <section className="admin-personalization" data-screen="personalization">
    <header className="admin-page-title">
      <h1>{t('Personalization', 'వ్యక్తిగతీకరణ')}</h1>
      <p>{t('Set the party name, logo, theme color, and shared scheme heading.',
        'పార్టీ పేరు, లోగో, థీమ్ రంగు, అన్ని కార్యస్థలాలకు పథకాల శీర్షికను సెట్ చేయండి.')}</p>
    </header>
    {error && <div className="error" role="alert">
      <p>{error}</p><button className="button secondary" type="button" onClick={refresh}>{t('Try again', 'మళ్లీ ప్రయత్నించండి')}</button>
    </div>}
    {loading ? <LoadingSkeleton variant="settings" label={t('Loading party branding…', 'పార్టీ బ్రాండింగ్ లోడ్ అవుతోంది…')} />
      : branding && <BrandingForm branding={branding} t={t} onChanged={onChanged} refresh={refresh} />}
  </section>;
}

function BrandingForm({ branding, t, onChanged, refresh }: {
  branding: Branding; t: Translate; onChanged: (branding: Branding) => void; refresh: () => Promise<void>;
}) {
  const [editing, setEditing] = useState(!branding.partyName && !branding.logoUrl);
  const [name, setName] = useState(branding.partyName ?? '');
  const [themeColor, setThemeColor] = useState(branding.themeColor ?? defaultThemeColor);
  const savedSchemeMode = branding.schemeHeadingMode ?? 'General';
  const [schemeMode, setSchemeMode] = useState<SchemeHeadingMode>(savedSchemeMode);
  const [revision, setRevision] = useState(branding.revision);
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [remove, setRemove] = useState(false);
  const [removeName, setRemoveName] = useState(false);
  const [busy, setBusy] = useState(false);
  const [fileError, setFileError] = useState('');
  const [problem, setProblem] = useState<unknown>(null);
  const [saved, setSaved] = useState(false);
  const stale = editing && (revision !== branding.revision || (problem instanceof ApiError && problem.status === 409));
  const trimmedName = name.trim();
  const missingName = Boolean(branding.partyName) && !removeName && !trimmedName;
  const changed = removeName || (Boolean(trimmedName) && trimmedName !== branding.partyName) || Boolean(file) || remove ||
    themeColor !== (branding.themeColor ?? defaultThemeColor) || schemeMode !== savedSchemeMode;

  useEffect(() => {
    if (!file) { setPreview(null); return; }
    const source = URL.createObjectURL(file);
    const image = new Image();
    let active = true;
    image.src = source;
    image.decode().then(() => { if (active) setPreview(source); }).catch(() => {
      if (active) setFileError(t('The selected image could not be opened.', 'ఎంచుకున్న చిత్రాన్ని తెరవలేకపోయాము.'));
    });
    return () => { active = false; URL.revokeObjectURL(source); };
  }, [file]);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || stale || missingName || !changed || fileError || (file && !preview)) return;
    const data = new FormData();
    data.set('revision', revision);
    if (themeColor !== (branding.themeColor ?? defaultThemeColor)) data.set('themeColor', themeColor);
    if (schemeMode !== savedSchemeMode) data.set('schemeHeadingMode', schemeMode);
    if (removeName) data.set('removePartyName', 'true');
    else if (trimmedName) data.set('partyName', trimmedName);
    if (file) data.set('logo', file);
    if (remove) data.set('removeLogo', 'true');
    setBusy(true);
    setSaved(false);
    setProblem(null);
    try {
      const next = await api<Branding>('/api/admin/branding', data);
      onChanged(next);
      discardDraft(next);
      setSaved(true);
    } catch (error) { setProblem(error); }
    finally { setBusy(false); }
  }

  function discardDraft(current: Branding) {
    setEditing(false);
    setName(current.partyName ?? '');
    setThemeColor(current.themeColor ?? defaultThemeColor);
    setSchemeMode(current.schemeHeadingMode ?? 'General');
    setRevision(current.revision);
    setFile(null);
    setPreview(null);
    setRemove(false);
    setRemoveName(false);
    setFileError('');
    setProblem(null);
  }

  const previewBrand = editing ? { partyName: removeName ? null : trimmedName || branding.partyName,
    logoUrl: remove ? null : preview ?? branding.logoUrl } : branding;
  return <div className="personalization-grid">
    {editing ? <form className="admin-surface form-stack personalization-form" onSubmit={save}>
      <h2>{t('Party identity', 'పార్టీ గుర్తింపు')}</h2>
      <label>{t('Party name', 'పార్టీ పేరు')}<input value={removeName ? '' : name} maxLength={120}
        required={Boolean(branding.partyName) && !removeName} disabled={busy || removeName}
        autoFocus={Boolean(branding.partyName)} placeholder={t('Party Platform', 'పార్టీ ప్లాట్‌ఫారమ్')}
        onChange={event => setName(event.target.value)} /></label>
      {branding.partyName && <label className="check">
        <input type="checkbox" checked={removeName} disabled={busy} onChange={event => setRemoveName(event.target.checked)} />
        {t('Remove custom party name', 'కస్టమ్ పార్టీ పేరును తొలగించండి')}
      </label>}
      <label>{branding.logoUrl ? t('Replace party logo', 'పార్టీ లోగో మార్చండి') : t('Party logo', 'పార్టీ లోగో')}
        <input type="file" accept="image/png,image/jpeg,image/webp" disabled={busy} onChange={event => {
          const next = event.target.files?.[0] ?? null;
          setRemove(false);
          setPreview(null);
          setFileError(next && next.size > imageLimit ? t('Choose an image up to 1 MB.', '1 MB వరకు ఉన్న చిత్రాన్ని ఎంచుకోండి.') : '');
          setFile(next && next.size <= imageLimit ? next : null);
        }} />
      </label>
      <p className="admin-help">{t('PNG, JPEG or WebP · Up to 1 MB', 'PNG, JPEG లేదా WebP · 1 MB వరకు')}</p>
      {branding.logoUrl && !file && <label className="check">
        <input type="checkbox" checked={remove} disabled={busy} onChange={event => setRemove(event.target.checked)} />
        {t('Remove current logo', 'ప్రస్తుత లోగోను తొలగించండి')}
      </label>}
      <div className="branding-color-field">
        <label>{t('Theme color', 'థీమ్ రంగు')}
          <input type="color" value={themeColor} disabled={busy}
            onChange={event => setThemeColor(event.target.value)} />
        </label>
        <output>{themeColor.toUpperCase()}</output>
        <button className="button secondary" type="button" disabled={busy || themeColor === defaultThemeColor}
          onClick={() => setThemeColor(defaultThemeColor)}>{t('Use default color', 'డిఫాల్ట్ రంగు వాడండి')}</button>
      </div>
      <label>{t('Scheme heading', 'పథకాల శీర్షిక')}
        <select value={schemeMode} disabled={busy} onChange={event => setSchemeMode(event.target.value as SchemeHeadingMode)}>
          <option value="General">{t('General', 'సాధారణం')}</option>
          <option value="Required">{t('Required', 'అవసరమైనవి')}</option>
        </select>
      </label>
      <p className="admin-help">{schemeHeading(t, schemeMode)}</p>
      {fileError && <p className="error" role="alert">{fileError}</p>}
      {problem !== null && <div className="error" role="alert">
        <p>{errorText(problem, t)}</p>
        {stale && <button type="button" className="button secondary" onClick={refresh}>{t('Reload settings', 'సెట్టింగులను మళ్లీ లోడ్ చేయండి')}</button>}
      </div>}
      {stale && problem === null && <p className="error" role="alert">
        {t('Branding changed elsewhere. Cancel and reopen the editor to continue.',
          'బ్రాండింగ్ వేరే చోట మార్చబడింది. కొనసాగించడానికి రద్దు చేసి మళ్లీ తెరవండి.')}
      </p>}
      <div className="actions">
        <button className="button primary" disabled={busy || stale || !changed || missingName || Boolean(fileError) || Boolean(file && !preview)}>
          {busy ? t('Saving…', 'సేవ్ అవుతోంది…') : t('Save branding', 'బ్రాండింగ్ సేవ్ చేయండి')}
        </button>
        <button className="button secondary" type="button" disabled={busy} onClick={() => discardDraft(branding)}>
          {t('Cancel', 'రద్దు')}
        </button>
      </div>
    </form> : <section className="admin-surface form-stack personalization-form">
      <h2>{t('Party identity', 'పార్టీ గుర్తింపు')}</h2>
      <p>{branding.partyName || t('Party Platform', 'పార్టీ ప్లాట్‌ఫారమ్')}</p>
      <p>{t('Scheme heading', 'పథకాల శీర్షిక')} · {savedSchemeMode === 'Required'
        ? t('Required', 'అవసరమైనవి') : t('General', 'సాధారణం')}</p>
      {saved && <p className="notice" role="status">{t('Party branding saved.', 'పార్టీ బ్రాండింగ్ సేవ్ అయింది.')}</p>}
      <button className="button primary" type="button" onClick={() => {
        discardDraft(branding);
        setSaved(false);
        setEditing(true);
      }}>
        {t('Edit branding', 'బ్రాండింగ్ మార్చండి')}
      </button>
    </section>}
    <aside className="admin-surface personalization-preview">
      <h2>{t('Live header preview', 'లైవ్ హెడర్ ప్రివ్యూ')}</h2>
      <div className="personalization-header" style={brandTheme(editing ? themeColor : branding.themeColor)}>
        <PartyBrand branding={previewBrand} t={t} />
      </div>
    </aside>
  </div>;
}
