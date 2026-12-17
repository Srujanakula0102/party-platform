import { useEffect, useRef, useState, type FormEvent } from 'react';
import { hasNoScheme, marksToSave } from './validationAnswers';
import { api, errorText, nameInLanguage, type Language, type Profile, type Translate, type Village } from './api';
import { FinalizedPhones, VoterPhoneField } from './VoterPhones';
import { LoadingSkeleton } from './LoadingSkeleton';
import { FinalizedVoterAnswers } from './FinalizedVoterAnswers';
import { schemeHeading, type SchemeHeadingMode } from './PartyBrand';

interface Props { t: Translate; language: Language; profile: Profile; schemeMode: SchemeHeadingMode }
interface WorkspaceProps extends Props { village: Village; refresh: () => Promise<void> }
interface Answer { id: number; value: string | null }
interface SchemeAnswer extends Answer { name: string; teluguName?: string | null }
interface VoterWork {
  id: number;
  name: string;
  serialNo: string;
  relativeName: string;
  address: string;
  phoneNumber: string | null;
  party: Answer | null;
  schemes: SchemeAnswer[];
}
interface Work { round: number; submitted?: boolean; total: number; marked?: number; pageCount?: number; unansweredPartyCount?: number; unansweredSchemeCount?: number; voters?: VoterWork[] }
interface Summary { finalized: boolean; voterCount: number; householdCount: number; party: { value: string; count: number }[];
  schemes: { name: string; teluguName?: string; households: number; voters: number }[] }
interface Preview { voters: number; households: number; errorCount: number; warningCount: number; errors: string[]; warnings: string[] }

function stateName(state: Village['state'], t: Translate) {
  switch (state) {
    case 'Ready': return t('Ready to assign', 'కేటాయించడానికి సిద్ధం');
    case 'Validating': return t('Validation in progress', 'ధృవీకరణ జరుగుతోంది');
    case 'Finalized': return t('Finalized', 'ఖరారు అయింది');
    default: return t('Awaiting import', 'దిగుమతి కోసం వేచి ఉంది');
  }
}

export function VillageWorkspace({ t, language, profile, schemeMode, initialVillageId }: Props & { initialVillageId?: number }) {
  const [villages, setVillages] = useState<Village[] | null>(null);
  const [selected, select] = useState(initialVillageId);
  const [error, setError] = useState('');

  async function refresh() {
    const data = await api<Village[]>('/api/villages');
    setVillages(data);
    select(current => data.some(village => village.id === current) ? current : data[0]?.id);
  }

  useEffect(() => { refresh().catch(problem => setError(errorText(problem, t))); }, []);
  const village = villages?.find(row => row.id === selected);
  return (
    <>
      {error && <p role="alert" className="error">{error}</p>}
      <div className={'workspace village-workspace ' + (profile.role === 'Admin' ? 'village-import-workspace' : 'village-field-workspace')}>
        <section className="panel village-picker">
          <h2>{t('Villages', 'గ్రామాలు')}</h2>
          {!villages ? (!error && <LoadingSkeleton variant="list" label={t('Loading villages…', 'గ్రామాలు లోడ్ అవుతున్నాయి…')} />)
          : villages.length === 0 ? <p className="muted">{t('No villages in your area yet.', 'మీ ప్రాంతంలో ఇంకా గ్రామాలు లేవు.')}</p>
          : <div className="record-list">
            {villages.map(row => <button key={row.id} className={row.id === selected ? 'selected' : ''} onClick={() => select(row.id)}>
              {nameInLanguage(row, language)}<span>{row.district} / {row.mandal}</span>
            </button>)}
          </div>}
        </section>
        {village && <VillageDetails key={village.id} village={village} refresh={refresh} language={language} t={t}
          profile={profile} schemeMode={schemeMode} />}
      </div>
    </>
  );
}

function VillageDetails({ village, t, language, profile, refresh, schemeMode }: WorkspaceProps) {
  const [summary, setSummary] = useState<Summary | null>(null);
  const [work, setWork] = useState<Work | null>(null);
  const [answers, setAnswers] = useState<Record<number, string>>({});
  const [phoneEdits, setPhoneEdits] = useState<Record<number, string>>({});
  const [preview, setPreview] = useState<Preview | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [page, setPage] = useState(1);
  const [unansweredOnly, setUnansweredOnly] = useState(false);
  const loadRequest = useRef(0);
  const [busy, setBusy] = useState(false);
  const [loadingDetails, setLoadingDetails] = useState(true);
  const [previewing, setPreviewing] = useState(false);
  const [confirmFinalize, setConfirmFinalize] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const admin = profile.role === 'Admin';
  const validator = profile.role === 'VillageHead';
  const adminPath = '/api/admin/villages/' + village.id;
  const path = '/api/villages/' + village.id;
  const voters = work?.voters ?? [];
  const defaultSchemesOnSave = !unansweredOnly;
  const unansweredCount = (work?.total ?? 0) - (work?.marked ?? 0);
  const allAnswersSaved = (work?.total ?? 0) > 0 && unansweredCount === 0;
  const unansweredBreakdownReady =
    typeof work?.unansweredPartyCount === 'number' && work.unansweredPartyCount >= 0 &&
    typeof work.unansweredSchemeCount === 'number' && work.unansweredSchemeCount >= 0 &&
    work.unansweredPartyCount + work.unansweredSchemeCount === unansweredCount &&
    (unansweredCount === 0 ? voters.length === 0 : voters.length > 0);
  const pageCount = unansweredOnly && !unansweredBreakdownReady ? 0 : work?.pageCount ?? 0;

  const phones = voters.flatMap(voter => phoneEdits[voter.id] !== undefined && phoneEdits[voter.id] !== (voter.phoneNumber ?? '')
    ? [{ voterId: voter.id, phoneNumber: phoneEdits[voter.id] }] : []);
  const hasUnsavedAnswers = phones.length > 0 || voters.some(voter =>
    (voter.party !== null && (answers[voter.party.id] ?? '') !== (voter.party.value ?? '')) ||
    voter.schemes.some(scheme => (answers[scheme.id] ?? '') !== (scheme.value ?? '')));

  function navigate(nextPage: number, nextUnansweredOnly = unansweredOnly) {
    if (hasUnsavedAnswers) {
      setError(t('Save your changes on this page before leaving.', 'ఈ పేజీని వదిలే ముందు మీ మార్పులను సేవ్ చేయండి.'));
      return;
    }
    ++loadRequest.current;
    setError('');
    setNotice('');
    setConfirmFinalize(false);
    setWork(null);
    setLoadingDetails(true);
    setPage(nextPage);
    setUnansweredOnly(nextUnansweredOnly);
  }

  async function load() {
    const request = ++loadRequest.current;
    setLoadingDetails(true);
    try {
      const [nextSummary, nextWork] = await Promise.all([
        api<Summary>(path + '/summary'),
        validator && village.state ? api<Work>(path + '/work?page=' + page + (unansweredOnly ? '&unansweredOnly=true' : '')) : Promise.resolve(null),
      ]);
      if (request !== loadRequest.current) return;
      setSummary(nextSummary);
      setWork(nextWork);
      setPhoneEdits({});
      const pageAnswers = (nextWork?.voters ?? []).flatMap(voter =>
        voter.party ? [voter.party, ...voter.schemes] : voter.schemes);
      setAnswers(Object.fromEntries(pageAnswers.map(answer => [answer.id, answer.value ?? ''])));
      const lastPage = nextWork?.pageCount ?? 0;
      if (lastPage > 0 && page > lastPage) setPage(lastPage);
    } catch (problem) {
      if (request === loadRequest.current) throw problem;
    } finally {
      if (request === loadRequest.current) setLoadingDetails(false);
    }
  }

  useEffect(() => { load().catch(problem => setError(errorText(problem, t))); }, [village.state, village.round, page, unansweredOnly]);

  async function action(run: () => Promise<void>, success?: string) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await run();
      if (success) setNotice(success);
    } catch (problem) {
      setError(errorText(problem, t));
    } finally {
      setBusy(false);
    }
  }

  async function upload(commit: boolean) {
    if (!file) return;
    if (!commit) {
      setPreview(null);
      setPreviewing(true);
    }
    await action(async () => {
      const body = new FormData();
      body.append('file', file);
      if (commit) {
        await api(adminPath + '/import', body);
        setPreview(null);
        setFile(null);
        await refresh();
      } else {
        setPreview(await api<Preview>(adminPath + '/preview', body));
      }
    }, commit ? t('Voter list imported.', 'ఓటరు జాబితా దిగుమతి అయింది.') : undefined);
    setPreviewing(false);
  }

  async function changeState(state: 'start' | 'delete-import', body: object = {}) {
    await action(async () => {
      await api(adminPath + '/' + state, body);
      setPage(1);
      await refresh();
    }, t('Village updated.', 'గ్రామం నవీకరించబడింది.'));
  }

  function valueName(value: string) {
    return ({ Yes: t('Yes', 'అవును'), No: t('No', 'కాదు'), Unknown: t('Unknown', 'తెలియదు'),
      Green: t('Green · With party', 'ఆకుపచ్చ · పార్టీకి మద్దతు'), Red: t('Red · Against party', 'ఎరుపు · పార్టీకి వ్యతిరేకం'),
      Neutral: t('Neutral', 'తటస్థం') } as Record<string, string>)[value] ?? value;
  }

  function markSchemesNo(schemes: SchemeAnswer[], onlyUnanswered: boolean) {
    setAnswers(current => {
      const next = { ...current };
      for (const scheme of schemes) {
        if (!onlyUnanswered || !next[scheme.id]) next[scheme.id] = 'No';
      }
      return next;
    });
  }

  async function submitMarks(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const marks = marksToSave(answers, defaultSchemesOnSave ? voters.flatMap(voter => voter.schemes) : []);
    if (!work || (marks.length === 0 && phones.length === 0)) return;
    await action(async () => {
      if (marks.length === 0) await api(path + '/phones', { phones });
      for (let offset = 0; offset < marks.length; offset += 100) {
        await api(path + '/marks', { round: work.round, marks: marks.slice(offset, offset + 100),
          phones: offset === 0 && phones.length ? phones : undefined });
      }
      await load();
    }, t('Page saved.', 'పేజీ సేవ్ అయింది.'));
  }

  const summaryCards = summary?.finalized ? <section className="village-finalized-summary" aria-labelledby="village-summary-heading">
    <h3 id="village-summary-heading">{t('Finalized summary', 'ఖరారైన సమీక్ష')}</h3>
    <div className="metric-grid">
      <div className="metric"><span>{t('Voters', 'ఓటర్లు')}</span><strong>{summary.voterCount}</strong></div>
      <div className="metric"><span>{t('Households', 'కుటుంబాలు')}</span><strong>{summary.householdCount}</strong></div>
    </div>
    <div className="village-summary-grid">
      <section className="panel">
        <h3>{t('Party counts breakdown', 'పార్టీ లెక్కల వివరాలు')}</h3>
        <div className="village-party-bar" aria-hidden="true">{summary.party.map(group => group.count > 0 &&
          <span key={group.value} data-party={group.value} style={{ flexGrow: group.count }} />)}</div>
        <dl className="village-breakdown">{summary.party.map(group =>
          <div key={group.value}><dt><i data-party={group.value} aria-hidden="true" />{valueName(group.value)}</dt><dd>{group.count}</dd></div>)}</dl>
      </section>
    {summary.schemes.length > 0 && <section className="panel">
      <h3>{schemeHeading(t, schemeMode, t('Scheme beneficiaries', 'పథక లబ్ధిదారులు'))}</h3>
      {summary.schemes.map(scheme => <p className="summary-row" key={scheme.name}>
        <strong>{nameInLanguage(scheme, language)}</strong>
        <span>{scheme.households} {t('households', 'కుటుంబాలు')} · {scheme.voters} {t('voters', 'ఓటర్లు')}</span>
      </p>)}
    </section>}
    </div>
  </section> : null;

  return (
    <section className="detail village-detail" data-screen={admin ? 'village-import' : validator
      ? village.state === 'Finalized' ? 'finalized-answers' : unansweredOnly ? 'unanswered-list' : 'village-validation'
      : 'village-summary'}>
      <div className="section-head village-overview">
        <div><p className="muted">{village.district} / {village.mandal}</p><h2>{nameInLanguage(village, language)}</h2>
          <span className="state" data-review-state={village.state ?? 'Awaiting'}>{stateName(village.state, t)}</span></div>
        <button className="button secondary" disabled={busy} onClick={() => action(async () => { await refresh(); await load(); })}>
          {t('Refresh', 'రిఫ్రెష్')}
        </button>
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      {notice && <p className="notice" role="status">{notice}</p>}
      {busy && !previewing && <LoadingSkeleton variant="progress" label={t('Updating village…', 'గ్రామం నవీకరించబడుతోంది…')} />}
      {village.state === 'Finalized' && loadingDetails && !summary && <LoadingSkeleton variant="metrics"
        label={t('Loading village totals…', 'గ్రామ మొత్తాలు లోడ్ అవుతున్నాయి…')} />}
      {summaryCards}
      {village.state === 'Finalized' && <FinalizedVoterAnswers villageId={village.id} language={language} t={t} schemeMode={schemeMode}
        initiallyOpen={validator}
        onSaved={validator ? () => { void load().catch(problem => setError(errorText(problem, t))); } : undefined} />}
      {validator && village.state === 'Finalized' && <section className="panel finalized-phones-panel">
        <h3>{t('Authorized phone updates', 'అధీకృత ఫోన్ నవీకరణలు')}</h3><FinalizedPhones path={path} t={t} />
      </section>}

      {admin && !village.state && <div className="panel form-stack workbook-upload">
        <h3>{t('Import voter workbook', 'ఓటరు వర్క్‌బుక్ దిగుమతి')}</h3>
        <div className="actions"><a href="/api/admin/template">{t('English template', 'ఇంగ్లీష్ టెంప్లేట్')}</a>
          <a href="/api/admin/template?telugu=true">{t('Telugu template', 'తెలుగు టెంప్లేట్')}</a></div>
        <label>{t('Excel workbook', 'ఎక్సెల్ వర్క్‌బుక్')}
          <input type="file" accept=".xlsx" disabled={busy} onChange={event => { setFile(event.target.files?.[0] ?? null); setPreview(null); }} />
        </label>
        <button className="button secondary" disabled={!file || busy} onClick={() => upload(false)}>
          {t('Preview import', 'దిగుమతి ప్రివ్యూ')}
        </button>
        {previewing && <LoadingSkeleton variant="metrics" label={t('Reading workbook preview…', 'వర్క్‌బుక్ ప్రివ్యూ చదువుతోంది…')} />}
        {preview && <div className="inset workbook-preview">
          <h3>{t('Workbook preview', 'వర్క్‌బుక్ ప్రివ్యూ')}</h3>
          <dl className="directory-metrics">
            <div><dt>{t('Voters', 'ఓటర్లు')}</dt><dd>{preview.voters}</dd></div>
            <div><dt>{t('Households', 'కుటుంబాలు')}</dt><dd>{preview.households}</dd></div>
            <div><dt>{t('Errors', 'తప్పులు')}</dt><dd>{preview.errorCount}</dd></div>
            <div><dt>{t('Warnings', 'హెచ్చరికలు')}</dt><dd>{preview.warningCount}</dd></div>
          </dl>
          {[...preview.errors, ...preview.warnings].map((warning, index) => <p key={index} className="muted">{warning}</p>)}
          <button className="button primary" disabled={busy || preview.errorCount > 0} onClick={() => upload(true)}>
            {t('Confirm import', 'దిగుమతి నిర్ధారించండి')}
          </button>
        </div>}
      </div>}

      {admin && village.state === 'Ready' && <button className="button primary" disabled={busy} onClick={() => changeState('start')}>
        {t('Start validation', 'ధృవీకరణ ప్రారంభించండి')}
      </button>}

      {validator && village.state === 'Validating' && !work && loadingDetails &&
        <LoadingSkeleton variant="voters" label={t('Loading validation…', 'ధృవీకరణ లోడ్ అవుతోంది…')} />}
      {validator && village.state === 'Validating' && work && (work.submitted
        ? <p className="notice">{t('Submitted and finalized. Refresh to see the totals.', 'సమర్పించి ఖరారు చేశారు. మొత్తాలను చూడటానికి రిఫ్రెష్ చేయండి.')}</p>
        : <>
          <div className="panel section-head validation-header">
            <div>
              <h3>{unansweredOnly ? t('Unanswered list', 'సమాధానం ఇవ్వనివి') : t('Validate voters', 'ఓటర్లను ధృవీకరించండి')}</h3>
              <p className="muted">{work.marked ?? 0}/{work.total} {t('saved', 'సేవ్ అయ్యాయి')}</p>
            </div>
            {unansweredOnly ? (
              <button type="button" className="button secondary" disabled={busy} onClick={() => navigate(1, false)}>
                {t('Back to full list', 'పూర్తి జాబితాకు తిరిగి వెళ్లండి')}
              </button>
            ) : unansweredCount > 0 ? (
              <button type="button" className="button secondary" disabled={busy} onClick={() => navigate(1, true)}>
                {t('View unanswered', 'సమాధానం ఇవ్వనివి చూడండి')} ({unansweredCount})
              </button>
            ) : allAnswersSaved && (
              <button type="button" className="button primary" disabled={busy || hasUnsavedAnswers}
                onClick={() => setConfirmFinalize(true)}>{t('Submit and finalize', 'సమర్పించి ఖరారు చేయండి')}</button>
            )}
          </div>
          {!unansweredOnly && allAnswersSaved && <p className="notice" role="status">{hasUnsavedAnswers
            ? t('Save your changes before finalizing.', 'ఖరారు చేసే ముందు మీ మార్పులను సేవ్ చేయండి.')
            : t('All answers saved. Ready to finalize.', 'అన్ని సమాధానాలు సేవ్ అయ్యాయి. ఖరారు చేయడానికి సిద్ధం.')}</p>}
          {confirmFinalize && !unansweredOnly && allAnswersSaved && <div className="inset form-stack">
            <p>{t('Finalizing publishes the village totals. Later changes require your current password.',
              'ఖరారు చేసినప్పుడు గ్రామ మొత్తాలు ప్రచురించబడతాయి. తర్వాత మార్పులకు మీ ప్రస్తుత పాస్‌వర్డ్ అవసరం.')}</p>
            <div className="actions">
              <button type="button" className="button primary" disabled={busy || hasUnsavedAnswers}
                onClick={() => action(async () => {
                  await api(path + '/submit', { round: work.round });
                  setConfirmFinalize(false);
                  await refresh();
                  await load();
                }, t('Village finalized.', 'గ్రామం ఖరారు అయింది.'))}>{t('Finalize village', 'గ్రామాన్ని ఖరారు చేయండి')}</button>
              <button type="button" className="button secondary" disabled={busy}
                onClick={() => setConfirmFinalize(false)}>{t('Cancel', 'రద్దు')}</button>
            </div>
          </div>}
          {unansweredOnly && !unansweredBreakdownReady && <p className="error" role="alert">
            {t('The API did not return a matching unanswered list. Restart the server project in Visual Studio, then refresh.',
              'సమాధానం లేని జాబితా సరిగ్గా రాలేదు. విజువల్ స్టూడియోలో సర్వర్ ప్రాజెక్ట్‌ను పునఃప్రారంభించి రిఫ్రెష్ చేయండి.')}
          </p>}
          {unansweredOnly && unansweredBreakdownReady && <div className="inset form-stack unanswered-guide">
            <p>{t('Unanswered means you haven’t saved a required choice for this village. Neutral, No, and Unknown count as answers once saved.',
              'ఈ రౌండ్‌లో అవసరమైన ఎంపికను ఇంకా సేవ్ చేయకపోతే అది సమాధానం ఇవ్వనిదిగా ఉంటుంది. తటస్థం, కాదు, తెలియదు సేవ్ చేసిన తర్వాత సమాధానాలుగా లెక్కిస్తారు.')}</p>
            <p><strong>{work.unansweredPartyCount}</strong> {t('party statuses missing', 'పార్టీ స్థితులు నమోదు కాలేదు')} ·
              {' '}<strong>{work.unansweredSchemeCount}</strong> {t('household scheme answers missing', 'కుటుంబ పథకాల సమాధానాలు నమోదు కాలేదు')}</p>
            <p className="muted">{t('Each missing household scheme counts once, even when it appears under several family members.',
              'ఒక కుటుంబ పథకం పలువురు కుటుంబ సభ్యుల వద్ద కనిపించినా ఒకసారి మాత్రమే లెక్కిస్తారు.')}</p>
          </div>}
          {unansweredOnly && unansweredBreakdownReady && unansweredCount === 0 &&
            <p className="notice" role="status">{t('Every required answer is saved. Go back to the full list to finalize.', 'అవసరమైన అన్ని సమాధానాలు సేవ్ అయ్యాయి. సమర్పించడానికి పూర్తి రౌండ్‌కు తిరిగి వెళ్లండి.')}</p>}
          {voters.length > 0 && (!unansweredOnly || unansweredBreakdownReady) && <form className="form-stack" onSubmit={submitMarks}>
            {voters.map(voter => {
              const party = voter.party;
              const selectedSchemes = voter.schemes.filter(scheme => answers[scheme.id] === 'Yes').length;
              const unansweredSchemes = voter.schemes.filter(scheme => !answers[scheme.id]);
              const showNoScheme = defaultSchemesOnSave && voter.schemes.length > 0;
              const noSchemeSelected = showNoScheme && hasNoScheme(voter.schemes, answers);

              return <article className="voter-card" key={voter.id}>
                <header className="voter-card-heading">
                  <span className="voter-initial" aria-hidden="true">{Array.from(voter.name)[0]}</span><h3>{voter.name}</h3>
                </header>
                {((party && !answers[party.id]) || unansweredSchemes.length > 0) &&
                  <p className="muted">
                    {party && !answers[party.id] ? t('Party status unanswered.', 'పార్టీ స్థితికి సమాధానం ఇవ్వలేదు.') : ''}
                    {unansweredSchemes.length > 0 && (' ' + (showNoScheme
                      ? t('Scheme defaults will be saved with this page.', 'ఈ పేజీని సేవ్ చేసినప్పుడు పథకాల ఎంపికలు సేవ్ అవుతాయి.')
                      : t('Scheme answers missing.', 'పథకాల సమాధానాలు లేవు.')))}
                  </p>}
                <p className="muted">{[voter.serialNo, voter.relativeName, voter.address].filter(Boolean).join(' · ')}</p>
                <div className="voter-fields">
                  {(party || !unansweredOnly) && <label>{t('Party status', 'పార్టీ స్థితి')}
                    {party ? (
                      <select aria-label={t('Party status for ', 'పార్టీ స్థితి: ') + voter.name}
                        data-party={answers[party.id]}
                        value={answers[party.id] ?? ''} disabled={busy}
                        onChange={event => setAnswers(current => ({ ...current, [party.id]: event.target.value }))}>
                        <option value="" disabled>{t('Select party status', 'పార్టీ స్థితిని ఎంచుకోండి')}</option>
                        {['Green', 'Red', 'Neutral'].map(value => <option key={value} value={value}>{valueName(value)}</option>)}
                        {answers[party.id] === 'Unknown' && <option value="Unknown">{valueName('Unknown')}</option>}
                      </select>
                    ) : <span className="muted">{t('No party answer needed this round', 'ఈ రౌండ్‌లో పార్టీ సమాధానం అవసరం లేదు')}</span>}
                  </label>}
                  {(voter.schemes.length > 0 || !unansweredOnly) && <div className="scheme-field">
                    <strong>{schemeHeading(t, schemeMode)}</strong>
                    {voter.schemes.length > 0 ? <details className="scheme-dropdown" open={unansweredOnly || undefined}>
                      <summary aria-label={schemeMode === 'Required' ? `${schemeHeading(t, schemeMode)} · ${voter.name}`
                        : t('Schemes for ', 'పథకాలు: ') + voter.name}>
                        {t('Select schemes', 'పథకాలను ఎంచుకోండి')}
                        <span className="muted"> · {noSchemeSelected ? t('No scheme', 'పథకం లేదు')
                          : selectedSchemes + ' ' + t('selected', 'ఎంచుకున్నవి')}</span>
                      </summary>
                      <div className="scheme-options">
                        <p className="muted">{schemeMode === 'Required'
                          ? t('Select the schemes this household needs.', 'ఈ కుటుంబానికి అవసరమైన పథకాలను ఎంచుకోండి.')
                          : t('Select the schemes this household receives.', 'ఈ కుటుంబానికి అందుతున్న పథకాలను ఎంచుకోండి.')}</p>
                        <ul className="scheme-tiles">
                          {showNoScheme && <li className="scheme-tile scheme-tile-single" data-answer={noSchemeSelected ? 'Yes' : 'unanswered'}>
                            <button type="button" className="scheme-select" disabled={busy} aria-pressed={noSchemeSelected}
                              onClick={() => markSchemesNo(voter.schemes, false)}>
                              <span className="scheme-check" aria-hidden="true">{noSchemeSelected ? '✓' : ''}</span>
                              <span className="scheme-name">{t('No scheme', 'పథకం లేదు')}</span>
                              <span className="scheme-status">{noSchemeSelected && unansweredSchemes.length > 0
                                ? t('Default. Saved when you save this page.', 'డిఫాల్ట్. ఈ పేజీని సేవ్ చేసినప్పుడు నమోదు అవుతుంది.')
                                : t('Mark all schemes No for this household',
                                'ఈ కుటుంబానికి అన్ని పథకాలను కాదు అని గుర్తించండి')}</span>
                            </button>
                          </li>}
                          {voter.schemes.map(scheme => {
                            const value = answers[scheme.id] ?? '';
                            const selected = value === 'Yes';
                            const title = nameInLanguage(scheme, language);
                            return (
                              <li key={scheme.id} className="scheme-tile" data-answer={value || 'unanswered'}>
                                <button type="button" className="scheme-select" disabled={busy} aria-pressed={selected}
                                  onClick={() => setAnswers(current => ({ ...current, [scheme.id]: current[scheme.id] === 'Yes' ? 'No' : 'Yes' }))}>
                                  <span className="scheme-check" aria-hidden="true">{selected ? '✓' : ''}</span>
                                  <span className="scheme-name">{title}</span>
                                  <span className="scheme-status">{value ? valueName(value) : showNoScheme
                                    ? t('No (default)', 'కాదు (డిఫాల్ట్)') : t('Unanswered', 'సమాధానం లేదు')}</span>
                                </button>
                                <button type="button" className="scheme-unknown" disabled={busy || value === 'Unknown'}
                                  aria-label={t('Mark unknown for ', 'తెలియదని గుర్తించండి: ') + title}
                                  onClick={() => setAnswers(current => ({ ...current, [scheme.id]: 'Unknown' }))}>
                                  {t('Mark unknown', 'తెలియదని గుర్తించండి')}
                                </button>
                              </li>
                            );
                          })}
                        </ul>
                        {!showNoScheme && unansweredSchemes.length > 0 && (
                          <button type="button" className="button secondary" disabled={busy}
                            onClick={() => markSchemesNo(voter.schemes, true)}>
                            {t('Mark remaining as No', 'మిగిలినవాటిని కాదని గుర్తించండి')}
                          </button>
                        )}
                      </div>
                    </details> : <p className="muted">{t('No scheme answers needed this round', 'ఈ రౌండ్‌లో పథకాల సమాధానాలు అవసరం లేదు')}</p>}
                  </div>}
                </div>
                <VoterPhoneField name={voter.name} value={phoneEdits[voter.id] ?? voter.phoneNumber ?? ''} savedPhone={voter.phoneNumber}
                  disabled={busy} t={t} onChange={value => setPhoneEdits(current => ({ ...current, [voter.id]: value }))} />
              </article>;
            })}
            <footer className="validation-actions">
              <button className="button primary" disabled={busy || voters.length === 0}>{t('Save this page', 'ఈ పేజీ సేవ్ చేయండి')}</button>
            </footer>
          </form>}
        </>)}

      {pageCount > 1 && <div className="actions">
        <button className="button secondary" disabled={busy || page <= 1} onClick={() => navigate(page - 1)}>{t('Previous page', 'మునుపటి పేజీ')}</button>
        <span>{page} / {pageCount}</span>
        <button className="button secondary" disabled={busy || page >= pageCount} onClick={() => navigate(page + 1)}>{t('Next page', 'తదుపరి పేజీ')}</button>
      </div>}

      {admin && village.state && <details className="panel guarded-import">
        <summary>{t('Remove imported batch', 'దిగుమతి బ్యాచ్ తొలగించండి')}</summary>
        <form className="form-stack" onSubmit={event => {
          event.preventDefault();
          const villageName = new FormData(event.currentTarget).get('villageName');
          void changeState('delete-import', { villageName });
        }}>
          <p>{t('This removes the voter list, answers, and finalized totals for this village.', 'ఇది ఈ గ్రామం ఓటరు జాబితా, సమాధానాలు, తుది మొత్తాలను తొలగిస్తుంది.')}</p>
          <label>{t('Type the village name', 'గ్రామం పేరు టైప్ చేయండి')}<input required name="villageName" placeholder={village.name} /></label>
          <button className="button danger" disabled={busy}>{t('Remove batch', 'బ్యాచ్ తొలగించండి')}</button>
        </form>
      </details>}
    </section>
  );
}
