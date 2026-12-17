import { useEffect, useState, type MouseEvent } from 'react';
import { api, errorText, nameInLanguage, type Language, type Translate, type Village } from './api';
import { LoadingSkeleton } from './LoadingSkeleton';

type Status = NonNullable<Village['state']> | 'Awaiting';
type ProgressVillage = Village & {
  districtId: number; mandalId: number;
  districtTeluguName: string | null; mandalTeluguName: string | null;
  finalizedAt: string | null;
};

const stages: Status[] = ['Awaiting', 'Ready', 'Validating', 'Finalized'];
const pageSize = 12;

function status(village: Village): Status { return village.state ?? 'Awaiting'; }

export function AdminVillageProgress({ active, language, t, villageHref, onVillage }: {
  active: boolean; language: Language; t: Translate; villageHref: (id: number) => string; onVillage: (id: number) => void;
}) {
  const [villages, setVillages] = useState<ProgressVillage[] | null>(null);
  const [stage, setStage] = useState<Status | 'All'>('All');
  const [district, setDistrict] = useState('');
  const [mandal, setMandal] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    if (!active) return;
    const request = new AbortController();
    setLoading(true);
    setError(null);
    api<ProgressVillage[]>('/api/villages', undefined, request.signal).then(data => {
      if (!request.signal.aborted) setVillages(data);
    }).catch(problem => {
      if (!request.signal.aborted) setError(problem);
    }).finally(() => { if (!request.signal.aborted) setLoading(false); });
    return () => request.abort();
  }, [active, reload]);

  const stagesName: Record<Status, string> = {
    Awaiting: t('Awaiting import', 'దిగుమతికి వేచి ఉన్నాయి'), Ready: t('Ready to validate', 'ధృవీకరణకు సిద్ధం'),
    Validating: t('Validating', 'ధృవీకరణలో ఉన్నాయి'), Finalized: t('Finalized', 'ఖరారయ్యాయి'),
  };
  const number = new Intl.NumberFormat(language === 'te' ? 'te-IN' : 'en-IN');
  const date = new Intl.DateTimeFormat(language === 'te' ? 'te-IN' : 'en-IN', { dateStyle: 'medium', timeZone: 'Asia/Kolkata' });
  const districtName = (row: ProgressVillage) => nameInLanguage({ name: row.district, teluguName: row.districtTeluguName }, language);
  const mandalName = (row: ProgressVillage) => nameInLanguage({ name: row.mandal, teluguName: row.mandalTeluguName }, language);
  const all = villages ?? [];
  const districts = new Map(all.map(row => [row.districtId, districtName(row)]));
  const inDistrict = all.filter(row => !district || String(row.districtId) === district);
  const mandals = new Map(inDistrict.map(row => [row.mandalId, mandalName(row)]));
  const scoped = inDistrict.filter(row => !mandal || String(row.mandalId) === mandal);
  const totals = { Awaiting: 0, Ready: 0, Validating: 0, Finalized: 0 };
  for (const row of scoped) totals[status(row)]++;
  const percent = scoped.length ? Math.round(totals.Finalized / scoped.length * 100) : 0;
  const term = search.trim().toLocaleLowerCase();
  const results = scoped.filter(row => (stage === 'All' || stage === status(row)) && (!term ||
    [row.name, row.teluguName, row.district, row.districtTeluguName, row.mandal, row.mandalTeluguName]
      .some(value => value?.toLocaleLowerCase().includes(term))));
  const pageCount = Math.max(1, Math.ceil(results.length / pageSize));
  const activePage = Math.min(page, pageCount);
  const rows = results.slice((activePage - 1) * pageSize, activePage * pageSize);

  function filterByStatus(value: Status | 'All') { setStage(value); setPage(1); }

  function openVillage(event: MouseEvent<HTMLAnchorElement>, id: number) {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    onVillage(id);
  }

  return <section className="admin-village-progress" data-screen="village-progress" hidden={!active}>
    <header className="admin-page-title admin-progress-heading">
      <div><h1>{t('Village progress', 'గ్రామాల పురోగతి')}</h1>
        <p>{t('Track each village from voter import to final results.', 'ఓటరు జాబితా దిగుమతి నుండి తుది ఫలితాల వరకు ప్రతి గ్రామాన్ని గమనించండి.')}</p></div>
      <button type="button" className="button secondary" disabled={loading} onClick={() => {
        setLoading(true); setError(null); setReload(value => value + 1);
      }}>{t('Refresh', 'రిఫ్రెష్')}</button>
    </header>
    {error !== null && <p className="error" role="alert">{errorText(error, t)}</p>}
    {loading && villages === null && <LoadingSkeleton variant="dashboard" label={t('Loading village progress…', 'గ్రామాల పురోగతి లోడ్ అవుతోంది…')} />}
    {villages !== null && <>
      <div className="admin-progress-overview">
        <section className="admin-progress-feature admin-progress-inline" aria-label={t('Finalization progress', 'ఖరారు పురోగతి')}>
          <div className="admin-progress-figure"><h2>{t('Finalization progress', 'ఖరారు పురోగతి')}</h2><strong>{number.format(percent)}%</strong></div>
          <div className="admin-progress-track" aria-hidden="true">{scoped.length > 0 && stages.map(value => <span
            key={value} data-stage={value} style={{ flexGrow: totals[value] }} hidden={totals[value] === 0} />)}</div>
          <p>{t(`${number.format(totals.Finalized)} of ${number.format(scoped.length)} villages finalized`,
            `${number.format(scoped.length)} గ్రామాల్లో ${number.format(totals.Finalized)} ఖరారయ్యాయి`)}</p>
        </section>
        <div className="admin-progress-stages" aria-label={t('Filter villages by status', 'గ్రామాలను స్థితి ప్రకారం ఫిల్టర్ చేయండి')}>
          {stages.map(value => <button type="button" key={value} className="admin-stage" data-stage={value}
            aria-pressed={stage === value} onClick={() => filterByStatus(stage === value ? 'All' : value)}>
            <span><i aria-hidden="true" />{stagesName[value]}</span><strong>{number.format(totals[value])}</strong>
          </button>)}
        </div>
      </div>
      <section className="admin-surface admin-progress-list">
        <div className="admin-list-header"><h2>{t('Village status directory', 'గ్రామ స్థితుల జాబితా')}</h2>
          <span role="status">{number.format(results.length)} {t('matching', 'సరిపోలినవి')}</span>
        </div>
        <div className="admin-progress-filters">
          <label>{t('Search villages', 'గ్రామాలను వెతకండి')}<input type="search" value={search} maxLength={120}
            onChange={event => { setSearch(event.target.value); setPage(1); }} placeholder={t('Village or area', 'గ్రామం లేదా ప్రాంతం')} /></label>
          <label>{t('District', 'జిల్లా')}<select aria-label={t('District', 'జిల్లా')} value={district} onChange={event => { setDistrict(event.target.value); setMandal(''); setPage(1); }}>
            <option value="">{t('All districts', 'అన్ని జిల్లాలు')}</option>{[...districts].map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </select></label>
          <label>{t('Mandal', 'మండలం')}<select aria-label={t('Mandal', 'మండలం')} value={mandal} onChange={event => { setMandal(event.target.value); setPage(1); }}>
            <option value="">{t('All mandals', 'అన్ని మండలాలు')}</option>{[...mandals].map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </select></label>
          <label>{t('Status', 'స్థితి')}<select aria-label={t('Status', 'స్థితి')} value={stage} onChange={event => filterByStatus(event.target.value as Status | 'All')}>
            <option value="All">{t('All statuses', 'అన్ని స్థితులు')}</option>{stages.map(value => <option key={value} value={value}>{stagesName[value]}</option>)}
          </select></label>
        </div>
        {rows.length === 0 ? <p className="admin-list-empty">{all.length === 0 ? t('No villages have been created yet.', 'ఇంకా గ్రామాలు సృష్టించబడలేదు.') :
          t('No villages match these filters.', 'ఈ ఫిల్టర్లకు ఏ గ్రామాలు సరిపోలలేదు.')}</p> : <div className="admin-progress-table">
          <table>
            <thead><tr><th scope="col">{t('Village', 'గ్రామం')}</th><th scope="col">{t('District / Mandal', 'జిల్లా / మండలం')}</th>
              <th scope="col">{t('Status', 'స్థితి')}</th><th scope="col">{t('Finalized on', 'ఖరారు తేదీ')}</th></tr></thead>
            <tbody>{rows.map(row => <tr key={row.id}>
              <th scope="row"><a href={villageHref(row.id)} onClick={event => openVillage(event, row.id)}>{nameInLanguage(row, language)}</a>
                <small className="admin-progress-mobile-meta">{districtName(row)} · {mandalName(row)}</small></th>
              <td><span>{districtName(row)}</span><small>{mandalName(row)}</small></td>
              <td><span className="admin-progress-state" data-stage={status(row)}><i aria-hidden="true" />{stagesName[status(row)]}</span>
                {row.finalizedAt && <small className="admin-progress-mobile-meta">
                  <time dateTime={row.finalizedAt}>{date.format(new Date(row.finalizedAt))}</time></small>}</td>
              <td>{row.finalizedAt ? <time dateTime={row.finalizedAt}>{date.format(new Date(row.finalizedAt))}</time> : '—'}</td>
            </tr>)}</tbody>
          </table>
        </div>}
        {pageCount > 1 && <div className="admin-list-pages">
          <button type="button" className="button secondary" disabled={activePage <= 1} onClick={() => setPage(activePage - 1)}>{t('Previous', 'మునుపటి')}</button>
          <span>{number.format(activePage)} / {number.format(pageCount)}</span>
          <button type="button" className="button secondary" disabled={activePage >= pageCount} onClick={() => setPage(activePage + 1)}>{t('Next', 'తదుపరి')}</button>
        </div>}
      </section>
    </>}
  </section>;
}
