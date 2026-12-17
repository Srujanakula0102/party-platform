import { useEffect, useState, type ChangeEvent } from 'react';
import { api, ApiError, errorText, nameInLanguage, type Language, type Translate } from './api';
import { LoadingSkeleton } from './LoadingSkeleton';
import { ChiefTrialCall } from './ChiefTrialCall';
import { schemeHeading, type SchemeHeadingMode } from './PartyBrand';

type Scope = Record<'district' | 'mandal' | 'village' | 'scheme', { name: string; teluguName: string | null } | null>;
interface Preview {
  matchingVoters: number;
  withPhone: number;
  missingPhone: number;
  uniquePhones: number;
  token: string;
  page: number;
  pageCount: number;
  scope: Scope;
  people: { id: number; name: string; phoneNumber: string | null; village: string; teluguName: string | null;
    canTestCall: boolean; eligibleForCalls: boolean }[];
}
type Outcome = 'Queued' | 'Completed' | 'Busy' | 'NoAnswer' | 'Failed';
interface Receipt {
  id: string;
  createdAt?: string;
  simulatedCalls: number | null;
  simulatedMessages: number | null;
  matchingVoters: number;
  status: 'Simulating' | 'Simulated';
  totalCalls: number | null;
  progress: { pending: number; page: number; pageCount: number; outcomes: { position: number; lastFour: string; status: Outcome }[] } | null;
  applied?: { filters: Record<string, string | number | boolean | null>; scope: Scope } | null;
}

const audioLimit = 10 * 1024 * 1024;
const messageLimit = 4096;
const filterKeys = ['districtId', 'mandalId', 'villageId', 'schemeId', 'noScheme', 'ageBand', 'gender', 'status', 'from', 'to'];

function AppliedFilters({ filters, scope, language, t, schemeMode }: {
  filters: Record<string, string | number | boolean | null>; scope?: Scope; language: Language; t: Translate; schemeMode: SchemeHeadingMode;
}) {
  const labels: Record<string, [string, string]> = {
    Green: ['Green', 'ఆకుపచ్చ'], Red: ['Red', 'ఎరుపు'], Neutral: ['Neutral', 'తటస్థం'],
    Unknown: ['Unknown', 'తెలియదు'], Female: ['Female', 'స్త్రీ'], Male: ['Male', 'పురుషుడు'],
    Other: ['Other', 'ఇతరులు'], Unspecified: ['Not recorded', 'నమోదు కాలేదు'],
    unspecified: ['Not recorded', 'నమోదు కాలేదు'], '60-plus': ['60+', '60+'],
  };
  function named(key: keyof Scope, all: string) {
    const name = scope?.[key];
    const id = filters[key + 'Id'];
    return name ? nameInLanguage(name, language) : id ? '#' + id : all;
  }
  function choice(key: string, all: string) {
    const value = String(filters[key] ?? '');
    return Object.hasOwn(labels, value) ? t(...labels[value]) : value || all;
  }
  const from = filters.from;
  const to = filters.to;
  const dates = from && to ? `${from} → ${to}` : from ? `${t('From', 'నుండి')} ${from}`
    : to ? `${t('Through', 'వరకు')} ${to}` : t('Any finalized date', 'ఏదైనా ఖరారు తేదీ');
  const rows = [
    [t('District', 'జిల్లా'), named('district', t('All districts', 'అన్ని జిల్లాలు'))],
    [t('Mandal', 'మండలం'), named('mandal', t('All mandals', 'అన్ని మండలాలు'))],
    [t('Village', 'గ్రామం'), named('village', t('Combined villages', 'అన్ని గ్రామాలు'))],
    [schemeHeading(t, schemeMode, t('Scheme', 'పథకం')), String(filters.noScheme) === 'true'
      ? t('No scheme', 'పథకం లేదు') : named('scheme', t('All schemes', 'అన్ని పథకాలు'))],
    [t('Age group', 'వయస్సు వర్గం'), choice('ageBand', t('All ages', 'అన్ని వయస్సులు'))],
    [t('Gender', 'లింగం'), choice('gender', t('All genders', 'అన్ని లింగాలు'))],
    [t('Party status', 'పార్టీ స్థితి'), choice('status', t('All statuses', 'అన్ని స్థితులు'))],
    [t('Finalized dates', 'ఖరారు తేదీలు'), dates],
  ];
  return <section className="chief-applied-filters" aria-label={t('Applied filters', 'వర్తింపజేసిన ఫిల్టర్లు')}>
    <h2>{t('Applied filters', 'వర్తింపజేసిన ఫిల్టర్లు')}</h2>
    <dl>{rows.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
  </section>;
}

export function ChiefCalls({ channel, query, language, t, schemeMode }: {
  channel: 'calls' | 'whatsapp'; query: string; language: Language; t: Translate; schemeMode: SchemeHeadingMode;
}) {
  const whatsapp = channel === 'whatsapp';
  const testPath = '/api/chief/' + channel + '/test';
  const filters = new URLSearchParams(query);
  const search = new URLSearchParams([...filters].filter(([key]) => filterKeys.includes(key))).toString();
  const fromBatch = filters.get('batch');
  const [preview, setPreview] = useState<Preview | null>(null);
  const [page, setPage] = useState(1);
  const [retry, setRetry] = useState(0);
  const [loading, setLoading] = useState(true);
  const [problem, setProblem] = useState('');
  const [fileError, setFileError] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [audio, setAudio] = useState('');
  const [playable, setPlayable] = useState(false);
  const [message, setMessage] = useState('');
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [batchId, setBatchId] = useState('');
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [outcomePage, setOutcomePage] = useState(1);
  const [receiptProblem, setReceiptProblem] = useState<unknown>(null);
  const [receiptRetry, setReceiptRetry] = useState(0);
  const receiptId = fromBatch ?? receipt?.id;
  const canSimulate = whatsapp ? message.trim().length > 0 : playable;

  useEffect(() => {
    if (receiptId) return;
    const request = new AbortController();
    setLoading(true);
    setProblem('');
    const params = new URLSearchParams(search);
    params.set('page', String(page));
    if (whatsapp) params.set('channel', 'WhatsApp');
    api<Preview>('/api/chief/calls/preview?' + params, undefined, request.signal)
      .then(result => { if (!request.signal.aborted) setPreview(result); })
      .catch(error => { if (!request.signal.aborted) setProblem(errorText(error, t)); })
      .finally(() => { if (!request.signal.aborted) setLoading(false); });
    return () => request.abort();
  }, [search, receiptId, page, retry, whatsapp]);

  useEffect(() => {
    if (!receiptId) return;
    const request = new AbortController();
    let timer: number | undefined;
    setReceiptProblem(null);
    async function readReceipt() {
      try {
        const path = testPath + '/' + encodeURIComponent(receiptId!) + '?page=' + outcomePage;
        const next = await api<Receipt>(path, undefined, request.signal);
        if (request.signal.aborted) return;
        setReceipt(next);
        if (next.status === 'Simulating') timer = window.setTimeout(readReceipt, 1500);
      } catch (error) {
        if (!request.signal.aborted) setReceiptProblem(error);
      }
    }
    void readReceipt();
    return () => { window.clearTimeout(timer); request.abort(); };
  }, [receiptId, outcomePage, receiptRetry, testPath]);

  useEffect(() => {
    if (!file) { setAudio(''); return; }
    const url = URL.createObjectURL(file);
    setAudio(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  function pickRecording(event: ChangeEvent<HTMLInputElement>) {
    const selected = event.target.files?.[0];
    setFileError('');
    setConfirm(false);
    setPlayable(false);
    setBatchId('');
    if (!selected) { setFile(null); return; }
    if (selected.size > audioLimit || !/\.(mp3|wav)$/i.test(selected.name)) {
      setFileError(t('Choose an MP3 or WAV recording up to 10 MB.', '10 MB వరకు MP3 లేదా WAV రికార్డింగ్ ఎంచుకోండి.'));
      setFile(null);
      return;
    }
    setFile(selected);
  }

  async function simulate() {
    if (!preview || busy || !batchId || !canSimulate) return;
    setBusy(true);
    setProblem('');
    const receiptPage = window.location.href;
    const target = new URLSearchParams(search);
    target.set('id', batchId);
    const form = new FormData();
    if (file) form.set('recording', file);
    form.set('previewToken', preview.token);
    try {
      const receipt = await api<Receipt>(testPath + '?' + target,
        whatsapp ? { message: message.trim(), previewToken: preview.token } : form);
      setReceipt(receipt);
      if (window.location.href === receiptPage) {
        const url = new URL(receiptPage);
        url.searchParams.set('batch', receipt.id);
        window.history.replaceState(null, '', url);
      }
      setFile(null);
      setMessage('');
      setConfirm(false);
    } catch (error) {
      setProblem(errorText(error, t));
      if (error instanceof ApiError && error.status === 409) {
        setPreview(null);
        setConfirm(false);
      }
    } finally {
      setBusy(false);
    }
  }

  const outcomeLabels: Record<Outcome, string> = {
    Queued: t('Queued', 'క్యూలో ఉంది'), Completed: t('Completed', 'పూర్తయింది'), Busy: t('Busy', 'బిజీ'),
    NoAnswer: t('No answer', 'స్పందన లేదు'), Failed: t('Failed', 'విఫలమైంది'),
  };

  return <>
    <section className="chief-calls">
      <header className="chief-panel-head">
        <div><h1>{receiptId ? (whatsapp ? t('WhatsApp Batch Receipt', 'వాట్సాప్ బ్యాచ్ రసీదు') : t('Call Batch Receipt', 'కాల్ బ్యాచ్ రసీదు'))
          : whatsapp ? t('WhatsApp', 'వాట్సాప్') : t('Phone Calls', 'ఫోన్ కాల్స్')}</h1>
          <p>{whatsapp ? t('Test mode. No messages are sent.', 'పరీక్ష విధానం. సందేశాలు పంపబడవు.')
            : t('Bulk Calls runs in simulation mode.', 'బల్క్ కాల్స్ అనుకరణ విధానంలో నడుస్తాయి.')}</p>
        </div>
      </header>
      {(preview || receipt?.applied) && <AppliedFilters filters={receipt?.applied?.filters ?? Object.fromEntries(filters)}
        scope={receipt?.applied?.scope ?? preview?.scope} language={language} t={t} schemeMode={schemeMode} />}
      {receipt && !receipt.applied && !preview && <p className="chief-subtitle">
        {t('This older batch has no saved filter details.', 'ఈ పాత బ్యాచ్‌లో ఫిల్టర్ వివరాలు సేవ్ కాలేదు.')}
      </p>}
      {problem && <p className="chief-alert" role="alert">{problem}</p>}
      {fromBatch && !receipt && receiptProblem === null && <LoadingSkeleton variant="table"
        label={t('Loading batch receipt…', 'బ్యాచ్ రసీదు లోడ్ అవుతోంది…')} />}
      {!receiptId && loading && !preview && <LoadingSkeleton variant="metrics"
        label={t('Loading outreach summary…', 'సంప్రదింపు సమీక్ష లోడ్ అవుతోంది…')} />}
      {receiptProblem !== null && <div className="chief-alert" role="alert">
        <p>{errorText(receiptProblem, t)}</p>
        <button type="button" className="button secondary" onClick={() => setReceiptRetry(value => value + 1)}>
          {t('Try again', 'మళ్లీ ప్రయత్నించండి')}
        </button>
      </div>}
      {!loading && !preview && !receipt && problem && <button type="button" className="button secondary"
        onClick={() => setRetry(value => value + 1)}>{t('Refresh', 'రిఫ్రెష్')}</button>}
      {receipt && <div className="chief-panel chief-call-receipt" role="status">
        <h2>{receipt.status === 'Simulating' ? t('Simulating test calls', 'పరీక్ష కాల్స్ అనుకరణ జరుగుతోంది')
          : t('Test batch complete', 'పరీక్ష బ్యాచ్ పూర్తయింది')}</h2>
        <dl className="chief-call-counts">
          <div><dt>{t('Matching voters', 'సరిపోలిన ఓటర్లు')}</dt><dd>{receipt.matchingVoters}</dd></div>
          <div><dt>{whatsapp ? t('Messages simulated', 'సందేశాలు అనుకరించబడ్డాయి') : t('Calls simulated', 'కాల్స్ అనుకరించబడ్డాయి')}</dt>
            <dd>{whatsapp ? receipt.simulatedMessages : receipt.simulatedCalls}</dd></div>
          {receipt.totalCalls !== null && <div><dt>{t('Total calls', 'మొత్తం కాల్స్')}</dt><dd>{receipt.totalCalls}</dd></div>}
          {receipt.progress && <div><dt>{t('Queued', 'వరుసలో ఉన్నవి')}</dt><dd>{receipt.progress.pending}</dd></div>}
        </dl>
        <p>{whatsapp ? t('No messages were sent.', 'సందేశాలు పంపబడలేదు.') : t('No numbers were dialed.', 'ఏ నంబర్‌కూ కాల్ చేయలేదు.')}</p>
        <small>{t('Batch', 'బ్యాచ్')} {receipt.id}</small>
        {receipt.createdAt && <time dateTime={receipt.createdAt}>{new Intl.DateTimeFormat(language === 'te' ? 'te-IN' : 'en-IN',
          { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata' }).format(new Date(receipt.createdAt))} IST</time>}
      </div>}
      {receipt?.progress && <section className="chief-panel" aria-label={t('Simulated call outcomes', 'అనుకరించిన కాల్ ఫలితాలు')}>
        <h2>{t('Simulated call outcomes', 'అనుకరించిన కాల్ ఫలితాలు')}</h2>
        <div className="chief-table-wrap"><table>
          <thead><tr><th scope="col">{t('Phone ending', 'ఫోన్ చివరి అంకెలు')}</th>
            <th scope="col">{t('Simulated status', 'అనుకరించిన స్థితి')}</th></tr></thead>
          <tbody>{receipt.progress.outcomes.map(row => <tr key={row.position}>
            <th scope="row">•••• {row.lastFour}</th><td>{outcomeLabels[row.status]}</td>
          </tr>)}</tbody>
        </table></div>
        {receipt.progress.pageCount > 1 && <div className="chief-chart-nav chief-people-pages">
          <button type="button" className="button secondary" disabled={outcomePage <= 1}
            onClick={() => setOutcomePage(page => page - 1)}>{t('Previous', 'మునుపటి')}</button>
          <span>{receipt.progress.page} / {receipt.progress.pageCount}</span>
          <button type="button" className="button secondary" disabled={outcomePage >= receipt.progress.pageCount}
            onClick={() => setOutcomePage(page => page + 1)}>{t('Next', 'తదుపరి')}</button>
        </div>}
      </section>}
      {!receipt && preview && <>
        <dl className="chief-call-counts">
          <div><dt>{t('Matching voters', 'సరిపోలిన ఓటర్లు')}</dt><dd>{preview.matchingVoters}</dd></div>
          <div><dt>{t('With phone', 'ఫోన్ ఉన్నవారు')}</dt><dd>{preview.withPhone}</dd></div>
          <div><dt>{t('Without phone', 'ఫోన్ లేనివారు')}</dt><dd>{preview.missingPhone}</dd></div>
          <div><dt>{whatsapp ? t('Unique phone numbers', 'ప్రత్యేక ఫోన్ నంబర్లు') : t('Eligible numbers', 'అర్హమైన నంబర్లు')}</dt><dd>{preview.uniquePhones}</dd></div>
        </dl>
        {!whatsapp && <p className="chief-subtitle">
          {t('Only valid numbers with recorded permission for voice calls enter the simulated batch.',
            'వాయిస్ కాల్స్ కోసం నమోదు చేసిన అనుమతి ఉన్న చెల్లుబాటు అయ్యే నంబర్లు మాత్రమే అనుకరణ బ్యాచ్‌లో చేరతాయి.')}
        </p>}
      </>}
      {!receiptId && <div className={'chief-launch-grid' + (!whatsapp || !preview?.uniquePhones ? ' single' : '')}>
        {!whatsapp && <ChiefTrialCall t={t} />}
        {preview && <>
        <section className="chief-panel chief-launch">
        <h2>{whatsapp ? t('WhatsApp message composer', 'వాట్సాప్ సందేశం') : t('Bulk call simulation', 'బల్క్ కాల్స్ అనుకరణ')}</h2>
        {preview.uniquePhones > 0 ? <div className="chief-call-controls">
          {whatsapp ? <label>{t('Message', 'సందేశం')}
            <textarea rows={4} maxLength={messageLimit} value={message} disabled={busy} onChange={event => {
              setMessage(event.target.value);
              setConfirm(false);
              setBatchId('');
            }} />
            <small className="chief-subtitle">{message.length}/{messageLimit} {t('characters', 'అక్షరాలు')}</small>
          </label> : <>
          <label>{t('Voice recording (MP3 or WAV, up to 10 MB)', 'వాయిస్ రికార్డింగ్ (MP3 లేదా WAV, 10 MB వరకు)')}
            <input type="file" accept=".mp3,.wav,audio/mpeg,audio/wav" disabled={busy} onChange={pickRecording} />
          </label>
          {fileError && <p role="alert">{fileError}</p>}
          {audio && <audio key={audio} controls src={audio} onCanPlay={() => setPlayable(true)} onError={() => {
            setPlayable(false);
            setFileError(t('This recording could not be played. Choose another file.', 'ఈ రికార్డింగ్ ప్లే కాలేదు. మరో ఫైల్ ఎంచుకోండి.'));
          }} />}
          </>}
          <button type="button" className="button chief-primary" disabled={!canSimulate || loading || busy || confirm}
            onClick={() => { if (!batchId) setBatchId(crypto.randomUUID()); setConfirm(true); }}>
            {whatsapp ? t('Preview bulk message', 'బల్క్ సందేశాన్ని చూడండి') : t('Bulk Calls', 'బల్క్ కాల్స్')}
          </button>
          {confirm && <div className="chief-call-receipt">
            <h2>{t('Confirm test batch', 'పరీక్ష బ్యాచ్ నిర్ధారించండి')}</h2>
            <p>{preview.uniquePhones} {t('unique numbers', 'ప్రత్యేక నంబర్లు')}{!whatsapp && ' · ' + file?.name}</p>
            {whatsapp && <p className="chief-message-preview">{message.trim()}</p>}
            <div className="chief-actions">
              <button type="button" className="button chief-primary" disabled={busy} onClick={simulate}>
                {whatsapp ? t('Simulate messages', 'సందేశాలను అనుకరించండి') : t('Simulate calls', 'కాల్స్ అనుకరించండి')}</button>
              <button type="button" className="button secondary" disabled={busy} onClick={() => setConfirm(false)}>{t('Cancel', 'రద్దు')}</button>
            </div>
            {busy && <LoadingSkeleton variant="progress" label={t('Running test batch…', 'పరీక్ష బ్యాచ్ నడుస్తోంది…')} />}
          </div>}
        </div> : <p className="chief-panel-empty">{whatsapp ? t('No matching voters have a phone number.', 'సరిపోలిన ఓటర్లకు ఫోన్ నంబర్లు లేవు.')
          : t('No matching numbers are eligible for this batch.', 'ఈ బ్యాచ్‌కు అర్హమైన నంబర్లు లేవు.')}</p>}
        </section>
        {whatsapp && preview.uniquePhones > 0 && <aside className="chief-panel chief-message-device">
          <h2>{t('Message preview', 'సందేశ ప్రివ్యూ')}</h2>
          <p className="chief-message-preview">{message.trim() || t('Your message will appear here.', 'మీ సందేశం ఇక్కడ కనిపిస్తుంది.')}</p>
        </aside>}
        </>}
      </div>}
    </section>
    {!receipt && (preview || (loading && !fromBatch)) && <section className="chief-panel">
      <h2>{t('Matching voters', 'సరిపోలిన ఓటర్లు')}</h2>
      <p className="chief-subtitle">{t('This list uses the filters applied on the overview. Shared numbers count once in the test batch.',
        'ఈ జాబితా సమీక్షలో వర్తింపజేసిన ఫిల్టర్లను ఉపయోగిస్తుంది. ఒకే నంబర్ పరీక్ష బ్యాచ్‌లో ఒక్కసారి లెక్కించబడుతుంది.')}</p>
      {loading && <LoadingSkeleton variant="table" label={t('Loading matching voters…', 'సరిపోలిన ఓటర్ల జాబితా లోడ్ అవుతోంది…')} />}
      {!loading && preview && preview.people.length > 0 && <div className="chief-table-wrap"><table>
        <thead><tr><th>{t('Name', 'పేరు')}</th><th>{t('Village', 'గ్రామం')}</th><th>{t('Phone number', 'ఫోన్ నంబర్')}</th>
          {!whatsapp && <th>{t('Batch eligibility', 'బ్యాచ్ అర్హత')}</th>}</tr></thead>
        <tbody>{preview.people.map(person => <tr key={person.id}>
          <th scope="row">{person.name}</th><td>{language === 'te' ? person.teluguName || person.village : person.village}</td>
          <td>{person.phoneNumber ?? '—'}</td>
          {!whatsapp && <td>{person.eligibleForCalls ? t('Eligible', 'అర్హులు') : '—'}</td>}
        </tr>)}</tbody>
      </table></div>}
      {preview && preview.pageCount > 1 && <div className="chief-chart-nav chief-people-pages">
        <button type="button" className="button secondary" disabled={loading || busy || page <= 1}
          onClick={() => { setConfirm(false); setPage(page - 1); }}>{t('Previous', 'మునుపటి')}</button>
        <span>{preview.page} / {preview.pageCount}</span>
        <button type="button" className="button secondary" disabled={loading || busy || page >= preview.pageCount}
          onClick={() => { setConfirm(false); setPage(page + 1); }}>{t('Next', 'తదుపరి')}</button>
      </div>}
    </section>}
  </>;
}

