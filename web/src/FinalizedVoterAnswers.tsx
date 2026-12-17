import { useEffect, useState, type FormEvent } from 'react';
import { api, ApiError, errorText, nameInLanguage, type Language, type Translate } from './api';
import { LoadingSkeleton } from './LoadingSkeleton';
import { schemeHeading, type SchemeHeadingMode } from './PartyBrand';

interface PublishedAnswer { id: number; value: string | null }
interface PublishedVoter {
  id: number;
  name: string;
  address: string;
  serialNo: string;
  party: PublishedAnswer | null;
  schemes: (PublishedAnswer & { name: string; teluguName: string | null })[];
}
interface AnswerPage { reviewId: number; pageCount: number; voters: PublishedVoter[] }

const partyValues = ['Green', 'Red', 'Neutral'];
const schemeValues = ['Yes', 'No', 'Unknown'];

interface Props {
  villageId: number;
  language: Language;
  t: Translate;
  schemeMode: SchemeHeadingMode;
  onSaved?: () => void;
  initiallyOpen?: boolean;
}

export function FinalizedVoterAnswers(props: Props) {
  const [open, setOpen] = useState(props.initiallyOpen ?? false);
  const { t, onSaved } = props;
  return <details className="panel finalized-answer-section" open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{onSaved ? t('Edit finalized voter answers', 'ఖరారైన ఓటరు సమాధానాలను మార్చండి')
      : t('View finalized voter answers', 'ఖరారైన ఓటరు సమాధానాలను చూడండి')}</summary>
    {open && <FinalizedAnswerPage {...props} />}
  </details>;
}

function FinalizedAnswerPage({ villageId, language, t, schemeMode, onSaved }: Props) {
  const path = `/api/villages/${villageId}/finalized-answers`;
  const [page, setPage] = useState(1);
  const [data, setData] = useState<AnswerPage | null>(null);
  const [edits, setEdits] = useState<Record<number, string>>({});
  const [reload, setReload] = useState(0);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    const request = new AbortController();
    api<AnswerPage>(`${path}?page=${page}`, undefined, request.signal).then(result => {
      if (!request.signal.aborted) setData(result);
    }).catch(problem => { if (!request.signal.aborted) setError(problem); });
    return () => request.abort();
  }, [path, page, reload]);

  const originals = new Map<number, string | null>();
  for (const voter of data?.voters ?? []) {
    if (voter.party) originals.set(voter.party.id, voter.party.value);
    for (const scheme of voter.schemes) originals.set(scheme.id, scheme.value);
  }
  const changes = Object.entries(edits).flatMap(([key, value]) => {
    const itemId = Number(key);
    return originals.has(itemId) && originals.get(itemId) !== value ? [{ itemId, value, previousValue: originals.get(itemId) }] : [];
  });

  function loadPage(nextPage: number) {
    setPage(nextPage);
    setData(null);
    setEdits({});
    setError(null);
    setConfirmed(false);
    setReload(value => value + 1);
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!data || !confirmed || changes.length === 0 || busy || !onSaved) return;
    const password = event.currentTarget.elements.namedItem('currentPassword') as HTMLInputElement;
    const currentPassword = password.value;
    if (!currentPassword) return;
    password.value = '';
    setBusy(true);
    setSaved(false);
    setError(null);
    try {
      await api(path, { reviewId: data.reviewId, changes, currentPassword, confirmed });
      setSaved(true);
      loadPage(page);
      onSaved();
    } catch (problem) { setError(problem); }
    finally { setBusy(false); }
  }

  const labels: Record<string, string> = {
    Green: t('Green', 'ఆకుపచ్చ'), Red: t('Red', 'ఎరుపు'), Neutral: t('Neutral', 'తటస్థం'),
    Yes: t('Yes', 'అవును'), No: t('No', 'కాదు'), Unknown: t('Unknown', 'తెలియదు'),
  };
  const notRecorded = t('Not recorded', 'నమోదు కాలేదు');
  const conflict = error instanceof ApiError && error.status === 409;

  function answerField(answer: PublishedAnswer, label: string, options: string[], accessibleLabel: string) {
    if (!onSaved) return <p>{label} <strong data-party={answer.value ?? undefined}>{answer.value ? labels[answer.value] : notRecorded}</strong></p>;
    return <label>{label}
      <select aria-label={accessibleLabel} data-party={edits[answer.id] ?? answer.value ?? undefined}
        value={edits[answer.id] ?? answer.value ?? ''} disabled={busy || conflict}
        onChange={event => {
          const value = event.target.value;
          setEdits(current => ({ ...current, [answer.id]: value }));
          setSaved(false);
        }}>
        <option value="" disabled>{notRecorded}</option>
        {options.map(option => <option key={option} value={option}>{labels[option]}</option>)}
      </select>
    </label>;
  }

  return <form className="form-stack" onSubmit={save}>
    {saved && <p className="notice" role="status">{t('Changes saved. The published village totals have been updated.',
      'మార్పులు సేవ్ అయ్యాయి. గ్రామానికి ప్రచురించిన మొత్తాలు నవీకరించబడ్డాయి.')}</p>}
    {error !== null && <div className="error" role="alert">
      <p>{errorText(error, t)}</p>
      {(!data || conflict) && <button type="button" className="button secondary" onClick={() => loadPage(page)}>
        {t('Reload answers', 'సమాధానాలను మళ్లీ లోడ్ చేయండి')}
      </button>}
    </div>}
    {!data && error === null && <LoadingSkeleton variant="voters" label={t('Loading finalized answers…', 'ఖరారైన సమాధానాలు లోడ్ అవుతున్నాయి…')} />}
    {data?.voters.map(voter => <article key={voter.id} className="voter-card">
      <header className="voter-card-heading">
        <span className="voter-initial" aria-hidden="true">{Array.from(voter.name)[0]}</span><h3>{voter.name}</h3>
      </header>
      <p className="muted">{[voter.serialNo, voter.address].filter(Boolean).join(' · ')}</p>
      <div className="voter-fields">
        {voter.party && answerField(voter.party, t('Party status', 'పార్టీ స్థితి'),
          voter.party.value === 'Unknown' ? [...partyValues, 'Unknown'] : partyValues,
          t('Party status for ', 'పార్టీ స్థితి: ') + voter.name)}
        {voter.schemes.length > 0 && <details className="scheme-dropdown">
          <summary>{schemeHeading(t, schemeMode, t('Household schemes', 'కుటుంబ పథకాలు'))}</summary>
          <div className="scheme-options form-stack">
            {onSaved && <p className="muted">{t('These choices apply to everyone in this household.',
              'ఈ ఎంపికలు ఈ కుటుంబంలోని అందరికీ వర్తిస్తాయి.')}</p>}
            {voter.schemes.map(scheme => <div key={scheme.id}>
              {answerField(scheme, nameInLanguage(scheme, language), schemeValues, `${nameInLanguage(scheme, language)} · ${voter.name}`)}
            </div>)}
            {onSaved && <button type="button" className="button secondary" disabled={busy || conflict}
              onClick={() => {
                setEdits(current => ({ ...current, ...Object.fromEntries(voter.schemes.map(scheme => [scheme.id, 'No'])) }));
                setSaved(false);
              }}>{t('No scheme for this household', 'ఈ కుటుంబానికి ఏ పథకం లేదు')}</button>}
          </div>
        </details>}
      </div>
    </article>)}
    {onSaved && changes.length > 0 && <fieldset className="inset form-stack" disabled={busy || conflict}>
      <legend>{t('Confirm changes', 'మార్పులను నిర్ధారించండి')}</legend>
      <label><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} />
        {' '}{t('I confirm these changes to the finalized list.', 'ఖరారైన జాబితాలో ఈ మార్పులను నేను నిర్ధారిస్తున్నాను.')}</label>
      <label>{t('Current password', 'ప్రస్తుత పాస్‌వర్డ్')}
        <input name="currentPassword" type="password" autoComplete="current-password" required />
      </label>
      <div className="actions">
        <button type="submit" className="button primary" disabled={!confirmed}>{t('Save finalized changes', 'ఖరారైన మార్పులను సేవ్ చేయండి')}</button>
        <button type="button" className="button secondary" onClick={() => loadPage(page)}>{t('Discard changes', 'మార్పులను విస్మరించండి')}</button>
      </div>
    </fieldset>}
    {busy && <LoadingSkeleton variant="progress" label={t('Saving finalized changes…', 'ఖరారైన మార్పులు సేవ్ అవుతున్నాయి…')} />}
    {data && data.pageCount > 1 && <div className="actions">
      <button type="button" className="button secondary" disabled={busy || changes.length > 0 || page <= 1}
        onClick={() => { setSaved(false); loadPage(page - 1); }}>{t('Previous page', 'మునుపటి పేజీ')}</button>
      <span>{page} / {data.pageCount}</span>
      <button type="button" className="button secondary" disabled={busy || changes.length > 0 || page >= data.pageCount}
        onClick={() => { setSaved(false); loadPage(page + 1); }}>{t('Next page', 'తదుపరి పేజీ')}</button>
    </div>}
  </form>;
}
