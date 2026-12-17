import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { EChartsOption } from 'echarts';
import '@fontsource-variable/bricolage-grotesque';
import '@fontsource-variable/dm-sans';
import '@fontsource/noto-sans-telugu/telugu-400.css';
import '@fontsource/noto-sans-telugu/telugu-600.css';
import { api, errorText, nameInLanguage, type Language, type Translate, type Village } from './api';
import { ChiefChart } from './ChiefChart';
import { ChiefPeople, chiefPeoplePath } from './ChiefPeople';
import { LoadingSkeleton } from './LoadingSkeleton';
import { ChiefCalls } from './ChiefCalls';
import { WorkspaceNavigation } from './WorkspaceNavigation';
import { ChiefBatchHistory } from './ChiefBatchHistory';
import { PartyBrand, schemeHeading, type Branding } from './PartyBrand';
import './chief-dashboard.css';

interface Named { id: number; name: string; teluguName: string | null }
interface Mandal extends Named { districtId: number }
interface SelectableVillage extends Named { districtId: number; mandalId: number }
interface Count { value: string; total: number }
interface VillageReport extends Named {
  district: Named;
  mandal: Mandal;
  state: Village['state'];
  finalizedAt: string | null;
  included: boolean;
  party: Count[];
}
interface Dashboard {
  options: { districts: Named[]; mandals: Mandal[]; villages: SelectableVillage[]; schemes: Named[] };
  totalVillages: number;
  finalizedVillages: number;
  voterCount: number;
  householdCount: number;
  party: Count[];
  age: { ageBand: string; status: string; total: number }[];
  gender: Count[];
  beneficiaries: { schemeId: number; voters: number; households: number }[];
  villages: VillageReport[];
}

const filtersOff = {
  districtId: '', mandalId: '', villageId: '', scheme: '', ageBand: '', gender: '', status: '', from: '', to: '',
};
type Filters = typeof filtersOff;
type Filter = keyof Filters;
type Option = [value: string, label: string];

function dashboardParams(filters: Filters) {
  const query = new URLSearchParams();
  Object.entries(filters).forEach(([key, value]) => {
    if (!value) return;
    if (key === 'scheme') {
      if (value === 'none') query.set('noScheme', 'true');
      else query.set('schemeId', value);
    } else query.set(key, value);
  });
  return query;
}

type OutreachPage = 'calls' | 'whatsapp' | 'batches' | 'bulk';

function outreachFromLocation(): { channel: OutreachPage; query: string } | null {
  if (window.location.pathname === '/chief/calls') return { channel: 'calls' as const, query: window.location.search };
  if (window.location.pathname === '/chief/whatsapp') return { channel: 'whatsapp' as const, query: window.location.search };
  if (window.location.pathname === '/chief/batches') return { channel: 'batches', query: window.location.search };
  if (window.location.pathname === '/chief/bulk') return { channel: 'bulk', query: window.location.search };
  return null;
}

const categories = [
  { value: 'Green', color: '#1b9668' },
  { value: 'Red', color: '#ce3e59' },
  { value: 'Neutral', color: '#2563a6' },
  { value: 'Unknown', color: '#8B6BA5' },
];
const chartText = '#666b8f';
const rowsPerChart = 9;
const navigationIcons = [
  'M3 3h7v9H3z M14 3h7v5h-7z M14 12h7v9h-7z M3 16h7v5H3z',
  'M12 21s7-5.6 7-11a7 7 0 1 0-14 0c0 5.4 7 11 7 11z M14.5 10a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0z',
  'M12 3l8 4v5c0 4.5-3.4 8-8 9-4.6-1-8-4.5-8-9V7z',
  'M12.5 8a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0z M2.5 20c.6-3.5 3.3-5.5 6.5-5.5s5.9 2 6.5 5.5 M16 5a3.5 3.5 0 0 1 0 7 M18 14.8c1.9.7 3.2 2.4 3.5 5.2',
];
const genderColors = ['#b8323c', '#222c7a', '#16805a', '#8a8fb5'];

function villageFromLocation() {
  const match = /^\/chief\/villages\/(\d+)\/people\/?$/.exec(window.location.pathname);
  return match ? Number(match[1]) : null;
}

function SplitBar({ parts }: { parts: { value: number; color: string }[] }) {
  return <div className="chief-split" aria-hidden="true">
    {parts.filter(part => part.value > 0).map(part =>
      <span key={part.color} style={{ flexGrow: part.value, background: part.color }} />)}
  </div>;
}

function FilterSelect({ label, value, options, onChange }: {
  label: string; value: string; options: readonly Option[]; onChange: (value: string) => void;
}) {
  const labelId = useId();
  return <label><span id={labelId}>{label}</span>
    <select aria-labelledby={labelId} value={value} onChange={event => onChange(event.target.value)}>
      {options.map(([key, text]) => <option key={key} value={key}>{text}</option>)}
    </select>
  </label>;
}

function labelsFor(t: Translate) {
  const party: Record<string, string> = {
    Green: t('Green', 'ఆకుపచ్చ'), Red: t('Red', 'ఎరుపు'),
    Neutral: t('Neutral', 'తటస్థం'), Unknown: t('Unknown', 'తెలియదు'),
  };
  const ages: Option[] = [
    ['18-29', '18–29'], ['30-44', '30–44'], ['45-59', '45–59'],
    ['60-plus', '60+'], ['unspecified', t('Not recorded', 'నమోదు కాలేదు')],
  ];
  const gender: Option[] = [
    ['Female', t('Female', 'స్త్రీ')], ['Male', t('Male', 'పురుషుడు')],
    ['Other', t('Other', 'ఇతరులు')], ['Unspecified', t('Not recorded', 'నమోదు కాలేదు')],
  ];
  return { party, ages, gender };
}

function counts(rows: Count[], value: string) {
  return rows.find(row => row.value === value)?.total ?? 0;
}

function stackedBars(rows: { label: string; counts: Count[] }[], labels: Record<string, string>): EChartsOption {
  return {
    animationDuration: 280,
    animationDurationUpdate: 210,
    textStyle: { fontFamily: '"DM Sans Variable", "Noto Sans Telugu", sans-serif' },
    aria: { enabled: true },
    tooltip: { trigger: 'axis', renderMode: 'richText', axisPointer: { type: 'shadow' } },
    grid: { left: 1, right: 20, top: 8, bottom: 12, containLabel: true },
    xAxis: { type: 'value', minInterval: 1, splitNumber: 4, splitLine: { show: false },
      axisLabel: { color: chartText } },
    yAxis: { type: 'category', inverse: true, data: rows.map(row => row.label), axisTick: { show: false },
      axisLine: { show: false }, axisLabel: { color: chartText, width: 118, overflow: 'truncate' } },
    series: categories.map(category => ({
      name: labels[category.value], type: 'bar', stack: 'voters', barMaxWidth: 36,
      itemStyle: { color: category.color, borderColor: '#fff', borderWidth: 1 },
      label: { show: true, position: 'inside', color: '#fff', fontWeight: 700,
        formatter: params => Number(params.value) > 0 ? String(params.value) : '' },
      data: rows.map(row => counts(row.counts, category.value)),
    })),
  };
}

function doughnut(rows: Count[], labels: Record<string, string>): EChartsOption {
  return {
    animationDuration: 280,
    animationDurationUpdate: 210,
    aria: { enabled: true },
    tooltip: { trigger: 'item', renderMode: 'richText' },
    series: [{ type: 'pie', radius: ['69%', '90%'], label: { show: false },
      stillShowZeroSum: false, itemStyle: { borderRadius: 12 },
      data: categories.flatMap(category => {
        const value = counts(rows, category.value);
        return value ? [{ name: labels[category.value], value, itemStyle: { color: category.color } }] : [];
      }),
    }],
  };
}

export default function ChiefDashboard({ branding, language, t, onLanguageChange, onSignOut, signingOut, error }: {
  branding: Branding | null; language: Language; t: Translate; onLanguageChange: (language: Language) => void;
  onSignOut: () => Promise<void>; signingOut: boolean; error: string;
}) {
  const [dashboard, setDashboard] = useState<Dashboard | null>(null);
  const [applied, setApplied] = useState<Filters>(filtersOff);
  const [chartPage, setChartPage] = useState(0);
  const [loading, setLoading] = useState(true);
  const [problem, setProblem] = useState<unknown>(null);
  const [retry, setRetry] = useState(0);
  const [section, setSection] = useState('chief-overview');
  const [peopleVillage, setPeopleVillage] = useState(villageFromLocation);
  const [callsQuery, setCallsQuery] = useState(outreachFromLocation);
  const bulkOpen = callsQuery?.channel === 'bulk';
  const outreachParams = new URLSearchParams(callsQuery?.query);
  const outreachChannel = callsQuery?.channel === 'whatsapp' || (bulkOpen && outreachParams.get('channel') === 'whatsapp')
    ? 'whatsapp' : 'calls';
  const archiveReceipt = callsQuery !== null && callsQuery.channel !== 'batches' && !bulkOpen && outreachParams.has('batch');
  const historyQuery: string = window.history.state?.batchHistoryQuery ?? '';
  const subpage = peopleVillage !== null || callsQuery !== null;
  const resultsAnchor = useRef<HTMLElement>(null);
  const jumpToResults = useRef(window.location.hash === '#chief-villages');
  const labels = labelsFor(t);
  const integer = useMemo(() => new Intl.NumberFormat(language === 'te' ? 'te-IN' : 'en-IN'), [language]);
  const percent = useMemo(() => new Intl.NumberFormat(language === 'te' ? 'te-IN' : 'en-IN',
    { style: 'percent', maximumFractionDigits: 1 }), [language]);
  const date = useMemo(() => new Intl.DateTimeFormat(language === 'te' ? 'te-IN' : 'en-IN',
    { dateStyle: 'medium', timeZone: 'Asia/Kolkata' }), [language]);

  useEffect(() => {
    const syncLocation = () => {
      jumpToResults.current = window.location.hash === '#chief-villages';
      setPeopleVillage(villageFromLocation());
      setCallsQuery(outreachFromLocation());
    };
    window.addEventListener('popstate', syncLocation);
    return () => window.removeEventListener('popstate', syncLocation);
  }, []);

  function openVillage(id: number) {
    window.history.pushState(null, '', chiefPeoplePath(id));
    setPeopleVillage(id);
    window.scrollTo(0, 0);
  }

  function goToOutreach(channel: OutreachPage, params = new URLSearchParams(), replace = false, batchHistoryQuery = '') {
    const values = params.toString();
    const query = values ? '?' + values : '';
    const url = '/chief/' + channel + query;
    if (replace) window.history.replaceState(null, '', url);
    else window.history.pushState(batchHistoryQuery ? { batchHistoryQuery } : null, '', url);
    setPeopleVillage(null);
    setCallsQuery({ channel, query });
    window.scrollTo(0, 0);
  }

  useEffect(() => {
    if (subpage) return;
    const request = new AbortController();
    const query = dashboardParams(applied);

    setLoading(true);
    setProblem(null);
    api<Dashboard>('/api/chief/dashboard?' + query, undefined, request.signal).then(data => {
      if (!request.signal.aborted) setDashboard(data);
    }).catch(error => {
      if (!request.signal.aborted) setProblem(error);
    }).finally(() => {
      if (!request.signal.aborted) setLoading(false);
    });

    return () => request.abort();
  }, [applied, retry, subpage]);

  const options = dashboard?.options;
  const geography = (choices: readonly Named[] = []): Option[] =>
    choices.map(item => [String(item.id), nameInLanguage(item, language)]);
  const matchingMandals = options?.mandals.filter(mandal => !applied.districtId || String(mandal.districtId) === applied.districtId);
  const matchingVillages = options?.villages.filter(village =>
    (!applied.districtId || String(village.districtId) === applied.districtId) &&
    (!applied.mandalId || String(village.mandalId) === applied.mandalId));

  function updateFilters(filters: Filters) {
    if (dashboardParams(filters).toString() === dashboardParams(applied).toString()) return;
    setChartPage(0);
    setLoading(true);
    setProblem(null);
    setApplied(filters);
  }

  function filter(key: Filter, value: string) {
    updateFilters({ ...applied, [key]: value, ...(key === 'districtId' ? { mandalId: '', villageId: '' } :
      key === 'mandalId' ? { villageId: '' } : {}) });
  }

  const scoped = dashboard?.villages.find(village => String(village.id) === applied.villageId);
  const title = scoped ? nameInLanguage(scoped, language) : applied.mandalId
    ? nameInLanguage(options?.mandals.find(item => String(item.id) === applied.mandalId) ?? { name: '' }, language)
    : applied.districtId
      ? nameInLanguage(options?.districts.find(item => String(item.id) === applied.districtId) ?? { name: '' }, language)
      : '';
  const dashboardHeading = t('Chief Dashboard', 'అధినేత డ్యాష్‌బోర్డ్');
  const schemeMode = branding?.schemeHeadingMode ?? 'General';

  const chartRows = scoped ? labels.ages.map(([key, label]) => ({
    label, counts: dashboard!.age.filter(row => row.ageBand === key)
      .map(row => ({ value: row.status, total: row.total })),
  })) : (dashboard?.villages ?? []).filter(village => village.included).map(village => ({
    label: nameInLanguage(village, language), counts: village.party,
  }));
  const pageCount = Math.ceil(chartRows.length / rowsPerChart);
  const visibleRows = chartRows.slice(chartPage * rowsPerChart, (chartPage + 1) * rowsPerChart);
  const ready = dashboard && !loading && !problem;
  const canOpenOutreach = ready;
  useEffect(() => {
    if (ready && peopleVillage === null && jumpToResults.current) {
      jumpToResults.current = false;
      resultsAnchor.current?.scrollIntoView();
    }
  }, [ready, peopleVillage]);
  const total = dashboard?.voterCount ?? 0;
  const totalVillages = dashboard?.totalVillages ?? 0;
  const coverageBlocks = Math.min(12, totalVillages);
  const filledBlocks = totalVillages && dashboard
    ? Math.round(dashboard.finalizedVillages / totalVillages * coverageBlocks) : 0;
  const partyColumns = categories.filter(category => category.value !== 'Unknown' || counts(dashboard?.party ?? [], 'Unknown') > 0);
  const ranking = partyColumns.map(category => ({ ...category, total: counts(dashboard?.party ?? [], category.value) }))
    .sort((a, b) => b.total - a.total);
  const lead = ranking[0].total - ranking[1].total;
  const district = scoped?.district ?? options?.districts.find(item => String(item.id) === applied.districtId);
  const mandal = scoped?.mandal ?? options?.mandals.find(item => String(item.id) === applied.mandalId);
  const scopeText = [scoped ? nameInLanguage(scoped, language) : t('Combined villages', 'అన్ని గ్రామాల సమీక్ష'),
    district ? nameInLanguage(district, language) : t('All districts', 'అన్ని జిల్లాలు'),
    mandal ? nameInLanguage(mandal, language) : t('All mandals', 'అన్ని మండలాలు'),
  ].join(' · ');
  const navigation = [
    ['chief-overview', t('Overview', 'సమీక్ష')], ['chief-villages', t('Villages', 'గ్రామాలు')],
    ['chief-schemes', schemeHeading(t, schemeMode)], ['chief-voters', t('Voters', 'ఓటర్లు')],
  ];
  const tools = <div className="chief-tools">
    <select aria-label={t('Language', 'భాష')} value={language} onChange={event => onLanguageChange(event.target.value as Language)}>
      <option value="en">English</option><option value="te">తెలుగు</option>
    </select>
    <button type="button" className="button secondary" disabled={signingOut} onClick={onSignOut}>{t('Sign out', 'లాగ్ అవుట్')}</button>
  </div>;
  const stateName = (village: VillageReport) => {
    switch (village.state) {
      case 'Finalized': return village.included ? t('Finalized', 'ఖరారు') : t('Outside date range', 'తేదీ పరిధికి వెలుపల');
      case 'Validating': return t('Validating', 'ధృవీకరణ జరుగుతోంది');
      case 'Ready': return t('Ready', 'సిద్ధం');
      default: return t('Awaiting import', 'దిగుమతి కోసం వేచి ఉంది');
    }
  };

  return <div className="chief-shell" data-screen={callsQuery?.channel === 'batches' ? 'batch-history'
    : callsQuery ? (archiveReceipt ? 'receipt' : outreachChannel === 'whatsapp' ? 'bulk-whatsapp' : 'bulk-calls')
      : peopleVillage !== null ? 'village-people' : 'chief-overview'}>
    <header className="chief-topbar">
      <PartyBrand branding={branding} t={t} className="chief-topbar-brand" />
      {!subpage && <ChiefPeople villageId={null} language={language} t={t} onVillage={openVillage} schemeMode={schemeMode} />}
      {tools}
    </header>
    <aside className="chief-sidebar">
      <WorkspaceNavigation label={t('Dashboard sections', 'డ్యాష్‌బోర్డ్ విభాగాలు')} t={t}>
        {navigation.map(([target, label], index) => <a key={target} href={(subpage ? '/' : '') + '#' + target}
          aria-current={callsQuery === null && (peopleVillage === null ? section : 'chief-villages') === target ? 'location' : undefined} onClick={() => setSection(target)}>
          <svg aria-hidden="true" viewBox="0 0 24 24"><path d={navigationIcons[index]} /></svg>{label}
        </a>)}
        <a href="/chief/batches" aria-current={callsQuery?.channel === 'batches' ? 'page' : undefined} onClick={event => {
          if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          goToOutreach('batches');
        }}><svg aria-hidden="true" viewBox="0 0 24 24"><path d="M3 12a9 9 0 1 0 2.64-6.36L3 8m0-5v5h5m4 0v5l3 2" /></svg>
          {t('Batch History', 'బ్యాచ్ చరిత్ర')}
        </a>
      </WorkspaceNavigation>
    </aside>
    <main className="chief-view" id="chief-overview">
    {signingOut && <LoadingSkeleton variant="progress" label={t('Signing out…', 'లాగ్ అవుట్ అవుతోంది…')} />}
    {callsQuery !== null ? <>
      <header className="chief-heading">
        <a className="chief-village-link" href={archiveReceipt ? '/chief/batches' + historyQuery : '/'} onClick={event => {
          if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          if (archiveReceipt) { goToOutreach('batches', new URLSearchParams(historyQuery)); return; }
          window.history.pushState(null, '', '/');
          setCallsQuery(null);
          window.scrollTo(0, 0);
        }}>← {archiveReceipt ? t('Back to Batch History', 'బ్యాచ్ చరిత్రకు తిరిగి వెళ్లండి')
          : t('Back to overview', 'సమీక్షకు తిరిగి వెళ్లండి')}</a>
      </header>
      {error && <p className="chief-alert" role="alert">{error}</p>}
      {bulkOpen && <nav className="chief-actions chief-bulk-channels" aria-label={t('Bulk channels', 'బల్క్ ఛానళ్లు')}>
        {(['calls', 'whatsapp'] as const).map(channel => {
          const params = new URLSearchParams(callsQuery.query);
          params.delete('batch');
          params.set('channel', channel);
          return <a key={channel} href={'/chief/bulk?' + params} aria-current={outreachChannel === channel ? 'page' : undefined}
            className={outreachChannel === channel ? 'button chief-primary' : 'button secondary'} onClick={event => {
              if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
              event.preventDefault();
              goToOutreach('bulk', params);
            }}>{channel === 'calls' ? t('Phone Calls', 'ఫోన్ కాల్స్') : t('WhatsApp', 'వాట్సాప్')}</a>;
        })}
      </nav>}
      {callsQuery.channel === 'batches' ? <ChiefBatchHistory query={callsQuery.query} language={language} t={t}
        onChange={params => goToOutreach('batches', params, true)}
        onReceipt={(channel, batch) => goToOutreach(channel, new URLSearchParams({ batch }), false, callsQuery.query)} />
        : <ChiefCalls key={callsQuery.channel + callsQuery.query} channel={outreachChannel} query={callsQuery.query}
          language={language} t={t} schemeMode={schemeMode} />}
    </> : peopleVillage !== null ? <>
      <header className="chief-heading">
        <a className="chief-village-link" href="/#chief-villages" onClick={event => {
          if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          window.history.pushState(null, '', '/#chief-villages');
          jumpToResults.current = true;
          setSection('chief-villages');
          setPeopleVillage(null);
        }}>← {t('Back to village results', 'గ్రామ ఫలితాలకు తిరిగి వెళ్లండి')}</a>
      </header>
      {error && <p className="chief-alert" role="alert">{error}</p>}
      <ChiefPeople key={peopleVillage} villageId={peopleVillage} language={language} t={t} onVillage={openVillage} schemeMode={schemeMode} />
    </> : <>
    <header className="chief-heading">
      <div>{title && <p>{dashboardHeading}</p>}
        <h1>{title || dashboardHeading}</h1>
        {scoped && <p>{nameInLanguage(scoped.district, language)} / {nameInLanguage(scoped.mandal, language)}</p>}
      </div>
    </header>

    <section className="chief-filter-panel" aria-label={t('Dashboard filters', 'డ్యాష్‌బోర్డ్ ఫిల్టర్లు')}>
      <fieldset>
        <legend className="sr-only">{t('Area', 'ప్రాంతం')}</legend>
        <div className="chief-filters chief-area-filters">
          <FilterSelect label={t('District', 'జిల్లా')} value={applied.districtId} onChange={value => filter('districtId', value)}
            options={[[ '', t('All districts', 'అన్ని జిల్లాలు') ], ...geography(options?.districts)]} />
          <FilterSelect label={t('Mandal', 'మండలం')} value={applied.mandalId} onChange={value => filter('mandalId', value)}
            options={[[ '', t('All mandals', 'అన్ని మండలాలు') ], ...geography(matchingMandals)]} />
          <FilterSelect label={t('Village', 'గ్రామం')} value={applied.villageId} onChange={value => filter('villageId', value)}
            options={[[ '', t('Combined villages', 'అన్ని గ్రామాల సమీక్ష') ], ...geography(matchingVillages)]} />
        </div>
      </fieldset>
      <div className="chief-filter-line">
      <fieldset>
        <legend className="sr-only">{t('Voter and household filters', 'ఓటరు మరియు కుటుంబ ఫిల్టర్లు')}</legend>
        <div className="chief-filters">
          <FilterSelect label={schemeHeading(t, schemeMode, t('Scheme', 'పథకం'))} value={applied.scheme} onChange={value => filter('scheme', value)}
            options={[[ '', t('All schemes', 'అన్ని పథకాలు') ], ...geography(options?.schemes), ['none', t('No scheme', 'పథకం లేదు')]]} />
          <FilterSelect label={t('Age group', 'వయస్సు వర్గం')} value={applied.ageBand} onChange={value => filter('ageBand', value)}
            options={[[ '', t('All ages', 'అన్ని వయస్సులు') ], ...labels.ages]} />
          <FilterSelect label={t('Gender', 'లింగం')} value={applied.gender} onChange={value => filter('gender', value)}
            options={[[ '', t('All genders', 'అన్ని లింగాలు') ], ...labels.gender]} />
          <FilterSelect label={t('Party status', 'పార్టీ స్థితి')} value={applied.status} onChange={value => filter('status', value)}
            options={[[ '', t('All statuses', 'అన్ని స్థితులు') ], ...categories.map(category => [category.value, labels.party[category.value]] as Option)]} />
        </div>
      </fieldset>
        <div className="chief-actions">
          <button type="button" className="button secondary" onClick={() => updateFilters(filtersOff)}>{t('Reset', 'రీసెట్')}</button>
          <button type="button" className="button secondary" disabled={!canOpenOutreach} onClick={() => {
            const params = dashboardParams(applied);
            params.set('language', language);
            window.open('/api/chief/people/print?' + params, '_blank', 'noopener,noreferrer');
          }}>{t('Print / Save as PDF', 'ప్రింట్ / PDF గా సేవ్ చేయండి')}</button>
          <button type="button" className="button chief-primary" disabled={!canOpenOutreach}
            onClick={() => goToOutreach('bulk', dashboardParams(applied))}>{t('Bulk', 'బల్క్')}</button>
        </div>
      </div>
        <details className="chief-date-options" open={Boolean(applied.from || applied.to) || undefined}>
          <summary>{t('Finalized dates', 'ఖరారు తేదీలు')}</summary>
          <div className="chief-date-filters">
            <label>{t('From', 'నుండి')}<input type="date" value={applied.from} max={applied.to || undefined}
              onChange={event => filter('from', event.target.value)} /></label>
            <label>{t('To', 'వరకు')}<input type="date" value={applied.to} min={applied.from || undefined}
              onChange={event => filter('to', event.target.value)} /></label>
          </div>
        </details>
    </section>

    {error && <p className="chief-alert" role="alert">{error}</p>}
    {problem !== null && <div className="chief-alert" role="alert">
      <p>{errorText(problem, t)}</p>
      <button type="button" className="button secondary" onClick={() => setRetry(value => value + 1)}>{t('Try again', 'మళ్లీ ప్రయత్నించండి')}</button>
    </div>}
    {loading && <LoadingSkeleton variant="dashboard" label={t('Loading dashboard…', 'డ్యాష్‌బోర్డ్ లోడ్ అవుతోంది…')} />}

    {ready && <>
        <div className="chief-metrics chief-overview-metrics">
          <div className="chief-metric"><div>{t('Finalized villages in scope', 'పరిధిలో ఖరారైన గ్రామాలు')}
            <div className="chief-coverage" aria-hidden="true">
              {Array.from({ length: coverageBlocks }, (_, index) =>
                <i key={index} className={index < filledBlocks ? 'filled' : undefined} />)}
            </div></div>
            <strong>{integer.format(dashboard.finalizedVillages)}<small>/{integer.format(dashboard.totalVillages)}</small></strong></div>
          <div className="chief-metric"><span>{t('Matching voters', 'సరిపోలిన ఓటర్లు')}</span><strong>{integer.format(total)}</strong></div>
          <div className="chief-metric"><span>{t('Matching households', 'సరిపోలిన కుటుంబాలు')}</span><strong>{integer.format(dashboard.householdCount)}</strong></div>
        </div>
        <div className="chief-panels chief-overview-analytics">
          <section className="chief-panel chief-hero">
            <h2>{t('Party status mix', 'పార్టీ స్థితుల పంపిణీ')}</h2>
            <p className="chief-subtitle">{scopeText}</p>
            <div className="chief-donut">
            <div className="chief-ring">
              {total === 0 && <span className="chief-empty-ring" aria-hidden="true" />}
              <ChiefChart option={doughnut(dashboard.party, labels.party)}
                label={t('Party status proportions', 'పార్టీ స్థితుల వాటాలు')} height={196} />
              <div className="chief-ring-label" aria-hidden="true">
                <strong>{integer.format(total)}</strong><span>{t('Voters', 'ఓటర్లు')}</span>
              </div>
            </div>
            <ul className="chief-legend">
              {partyColumns.map(category => {
                const count = counts(dashboard.party, category.value);
                return <li key={category.value}>
                  <span><i className="chief-swatch" style={{ background: category.color }} />{labels.party[category.value]}</span>
                  <strong>{integer.format(count)} <small>{percent.format(total ? count / total : 0)}</small></strong>
                </li>;
              })}
            </ul>
            </div>
            <p className="chief-lead">{total === 0 ? (dashboard.finalizedVillages === 0
              ? t('There are no finalized villages for this area and date range.', 'ఈ ప్రాంతం, తేదీ పరిధిలో ఖరారైన గ్రామాలు లేవు.')
              : t('No voters match these filters.', 'ఈ ఫిల్టర్లకు సరిపోలిన ఓటర్లు లేరు.')) : lead > 0
              ? <><b>{labels.party[ranking[0].value]}</b> {t(`leads by ${integer.format(lead)} ${lead === 1 ? 'voter' : 'voters'}.`, `${integer.format(lead)} ఓట్ల ఆధిక్యంలో ఉంది.`)}</>
              : t('The leading party statuses are tied.', 'అత్యధిక ఓట్లు పొందిన పార్టీ స్థితులు సమంగా ఉన్నాయి.')}</p>
          </section>
          <section className="chief-panel">
            <div className="chief-panel-head">
              <div><h2>{scoped ? t('Party status by age', 'వయస్సు వారీగా పార్టీ స్థితి') : t('Village comparison', 'గ్రామాల పోలిక')}</h2>
                <p>{t('Voter counts in the selected filters', 'ఎంచుకున్న ఫిల్టర్లలో ఓటర్ల సంఖ్య')}</p></div>
              {pageCount > 1 && <div className="chief-chart-nav">
                <button type="button" className="button secondary" disabled={chartPage === 0}
                  onClick={() => setChartPage(chartPage - 1)}>{t('Previous', 'మునుపటి')}</button>
                <span>{chartPage + 1}/{pageCount}</span>
                <button type="button" className="button secondary" disabled={chartPage + 1 >= pageCount}
                  onClick={() => setChartPage(chartPage + 1)}>{t('Next', 'తదుపరి')}</button>
              </div>}
            </div>
            {total > 0 ? <ChiefChart option={stackedBars(visibleRows, labels.party)}
              label={scoped ? t('Voter counts by age and status', 'వయస్సు మరియు స్థితి వారీగా ఓటర్లు')
                : t('Voter counts by village and status', 'గ్రామం మరియు స్థితి వారీగా ఓటర్లు')}
              height={visibleRows.length * 42 + 44} />
              : <p className="chief-panel-empty">{t('No matching voters to chart.', 'చార్ట్‌లో చూపడానికి సరిపోలిన ఓటర్లు లేరు.')}</p>}
            {scoped && total > 0 && <details className="chief-chart-detail">
              <summary>{t('Chart values', 'చార్ట్ విలువలు')}</summary>
              <div className="chief-table-wrap"><table>
                <thead><tr><th scope="col">{t('Age group', 'వయస్సు వర్గం')}</th>
                  {categories.map(category => <th scope="col" key={category.value}>{labels.party[category.value]}</th>)}</tr></thead>
                <tbody>{visibleRows.map(row => <tr key={row.label}><th scope="row">{row.label}</th>
                  {categories.map(category => <td key={category.value}>{integer.format(counts(row.counts, category.value))}</td>)}</tr>)}</tbody>
              </table></div>
            </details>}
          </section>
          <section className="chief-panel chief-gender" id="chief-voters">
            <h2>{t('Gender breakdown', 'లింగం వారీగా వివరాలు')}</h2>
            <p className="chief-subtitle">{t('Share of matching voters', 'సరిపోలిన ఓటర్ల వాటా')}</p>
            <SplitBar parts={labels.gender.map(([key], index) => ({ value: counts(dashboard.gender, key), color: genderColors[index] }))} />
            <ul className="chief-demographics">
              {labels.gender.map(([key, label], index) => {
                const count = counts(dashboard.gender, key);
                return <li key={key} className={index < 2 ? 'chief-gender-tile' : 'chief-gender-note'}>
                  <span><i className="chief-swatch" style={{ background: genderColors[index] }} />{label}</span> <strong>{integer.format(count)}</strong>
                </li>;
              })}
            </ul>
          </section>
        </div>

      <section className="chief-panel chief-scheme-section" id="chief-schemes" aria-labelledby="chief-scheme-heading">
        <h2 id="chief-scheme-heading">{schemeHeading(t, schemeMode, t('Scheme coverage', 'పథకాల పరిధి'))}</h2>
        <div className="chief-schemes">
        {dashboard.beneficiaries.length === 0 ? <p className="chief-panel chief-panel-empty">{t('No confirmed scheme beneficiaries for these filters.',
          'ఈ ఫిల్టర్లకు ధృవీకరించిన పథక లబ్ధిదారులు లేరు.')}</p> :
          [...dashboard.beneficiaries].sort((a, b) => b.households - a.households).map(row => {
            const scheme = options?.schemes.find(item => item.id === row.schemeId);
            return <article className="chief-scheme" key={row.schemeId}>
              <h3>{scheme ? nameInLanguage(scheme, language) : row.schemeId}</h3>
              <div><span><strong>{integer.format(row.households)}</strong>{t('Households', 'కుటుంబాలు')}</span>
                <span><strong>{integer.format(row.voters)}</strong>{t('Voters', 'ఓటర్లు')}</span></div>
            </article>;
          })}
        </div>
      </section>

      <section className="chief-panel chief-results" id="chief-villages" ref={resultsAnchor}>
        <div className="chief-panel-head"><div><h2>{t('Village results', 'గ్రామ ఫలితాలు')}</h2>
          <p>{t('Finalized villages contribute to the charts.', 'ఖరారైన గ్రామాల డేటా చార్ట్‌లలో కనిపిస్తుంది.')}</p></div></div>
        {dashboard.villages.length === 0 ? <p className="chief-panel-empty">{t('No villages in this area.', 'ఈ ప్రాంతంలో గ్రామాలు లేవు.')}</p> :
          <div className="chief-table-wrap"><table>
            <thead><tr><th scope="col">{t('Village', 'గ్రామం')}</th><th scope="col">{t('Validation', 'ధృవీకరణ')}</th>
              {partyColumns.map(category => <th scope="col" key={category.value}>{labels.party[category.value]}</th>)}
              <th scope="col">{t('Split', 'పంపిణీ')}</th>
              <th scope="col">{t('Matching voters', 'సరిపోలిన ఓటర్లు')}</th></tr></thead>
            <tbody>{dashboard.villages.map(row => <tr key={row.id}>
              <th scope="row">
                <a className="chief-village-link" href={chiefPeoplePath(row.id)} onClick={event => {
                  if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
                  event.preventDefault();
                  openVillage(row.id);
                }}>{nameInLanguage(row, language)}</a>
                <small>{nameInLanguage(row.district, language)} / {nameInLanguage(row.mandal, language)}</small>
              </th>
              <td><span className={'chief-state' + (row.included ? ' included' : '')}>{stateName(row)}</span>
                {row.finalizedAt && <small>{date.format(new Date(row.finalizedAt))}</small>}</td>
              {partyColumns.map(category => <td key={category.value}>{row.included ? integer.format(counts(row.party, category.value)) : '—'}</td>)}
              <td>{row.included && <SplitBar parts={partyColumns.map(category => ({ value: counts(row.party, category.value), color: category.color }))} />}</td>
              <td>{row.included ? integer.format(row.party.reduce((sum, bucket) => sum + bucket.total, 0)) : '—'}</td>
            </tr>)}</tbody>
          </table></div>}
      </section>
    </>}
    </>}
  </main></div>;
}
