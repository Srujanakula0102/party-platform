import { useEffect, useState } from 'react';
import { api, errorText, nameInLanguage, type Language, type Translate } from './api';
import { LoadingSkeleton } from './LoadingSkeleton';
import { FinalizedVoterAnswers } from './FinalizedVoterAnswers';
import type { SchemeHeadingMode } from './PartyBrand';

interface Place { id: number; name: string; teluguName: string | null; mandal: string; district: string }
interface Person { id: number; name: string; phoneNumber: string | null; age: number | null; village: Place }
interface PeoplePage { village: Place | null; people: Person[]; nextCursor: number | null; finalized: boolean }

export function chiefPeoplePath(villageId: number) {
  return '/chief/villages/' + villageId + '/people';
}

export function ChiefPeople({ villageId, language, t, onVillage, schemeMode }: {
  villageId: number | null; language: Language; t: Translate; schemeMode: SchemeHeadingMode;
  onVillage: (id: number) => void;
}) {
  const [input, setInput] = useState('');
  const [trail, setTrail] = useState([0]);
  const [data, setData] = useState<PeoplePage | null>(null);
  const [loading, setLoading] = useState(villageId !== null);
  const [problem, setProblem] = useState<unknown>(null);
  const [retry, setRetry] = useState(0);
  const after = trail[trail.length - 1];
  const query = input.trim();
  const searchable = villageId !== null || query.length >= 2;

  useEffect(() => {
    if (!searchable) return;
    const request = new AbortController();
    const timer = window.setTimeout(() => {
      api<PeoplePage>('/api/chief/people/search', { villageId, query, after }, request.signal)
        .then(page => { if (!request.signal.aborted) setData(page); })
        .catch(error => { if (!request.signal.aborted) setProblem(error); })
        .finally(() => { if (!request.signal.aborted) setLoading(false); });
    }, query && after === 0 ? 300 : 0);
    return () => { window.clearTimeout(timer); request.abort(); };
  }, [villageId, searchable, query, after, retry]);

  function updateSearch(value: string) {
    setInput(value);
    if (value.trim() === query) return;
    setTrail([0]);
    setProblem(null);
    setLoading(villageId !== null || value.trim().length >= 2);
  }

  function refresh() {
    setLoading(true);
    setProblem(null);
    setRetry(value => value + 1);
  }

  const village = data?.village;
  const heading = villageId === null ? t('Search people', 'ఓటర్ల కోసం వెతకండి') :
    village ? nameInLanguage(village, language) : t('Village people', 'గ్రామ ఓటర్లు');
  const Heading = villageId === null ? 'h2' : 'h1';
  return <section className={villageId === null ? 'chief-global-search' : 'chief-panel chief-people'}>
    {villageId !== null && <p className="chief-breadcrumb">{t('Villages', 'గ్రామాలు')} / {t('People', 'ఓటర్లు')}</p>}
    <Heading>{heading}</Heading>
    {village && <p className="chief-subtitle">{village.district} / {village.mandal}</p>}
    <div className="chief-people-search" role="search" aria-label={heading}>
      <label>
        <span>{t('Name or phone number', 'పేరు లేదా ఫోన్ నంబర్')}</span>
        <input type="search" value={input} onChange={event => updateSearch(event.target.value)} maxLength={120}
          placeholder={t('Enter a name or phone number', 'పేరు లేదా ఫోన్ నంబర్ నమోదు చేయండి')} />
      </label>
    </div>
    <div className={villageId === null ? 'chief-search-results' : 'chief-village-people-results'}
      hidden={villageId === null && !query}>
    {!searchable && query && <p className="chief-subtitle">
      {t('Enter at least two characters to search across villages.', 'అన్ని గ్రామాల్లో వెతకడానికి కనీసం రెండు అక్షరాలు నమోదు చేయండి.')}
    </p>}
    {problem !== null && <p className="chief-alert" role="alert">
      {errorText(problem, t)}
    </p>}
    {loading && <LoadingSkeleton variant="table" label={t('Loading people…', 'ఓటర్ల జాబితా లోడ్ అవుతోంది…')} />}
    {searchable && !loading && !problem && data && <>
      {data.people.length === 0 ? <p className="chief-panel-empty" role="status">
        {query ? t('No people matched your search.', 'మీ వెతుకులాటకు సరిపోలిన ఓటర్లు లేరు.') :
          t('No people have been imported for this village.', 'ఈ గ్రామానికి ఇంకా ఓటర్ల జాబితా దిగుమతి కాలేదు.')}
      </p> : <div className="chief-table-wrap"><table>
        <thead><tr><th scope="col">{t('Name', 'పేరు')}</th><th scope="col">{t('Phone number', 'ఫోన్ నంబర్')}</th>
          <th scope="col">{t('Age', 'వయస్సు')}</th>
          {villageId === null && <th scope="col">{t('Village', 'గ్రామం')}</th>}</tr></thead>
        <tbody>{data.people.map(person => <tr key={person.id}>
          <th scope="row">{person.name}</th><td>{person.phoneNumber || '—'}</td><td>{person.age ?? '—'}</td>
          {villageId === null && <td>
            <a href={chiefPeoplePath(person.village.id)} className="chief-village-link" onClick={event => {
              if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
              event.preventDefault();
              onVillage(person.village.id);
            }}>{nameInLanguage(person.village, language)}</a>
            <small>{person.village.district} / {person.village.mandal}</small>
          </td>}
        </tr>)}</tbody>
      </table></div>}
      {(trail.length > 1 || data.nextCursor !== null) && <div className="chief-chart-nav chief-people-pages">
        <button type="button" className="button secondary" disabled={trail.length === 1} onClick={() => {
          setTrail(trail.slice(0, -1));
          refresh();
        }}>{t('Previous', 'మునుపటి')}</button>
        <span>{t('Page', 'పేజీ')} {trail.length}</span>
        <button type="button" className="button secondary" disabled={data.nextCursor === null} onClick={() => {
          if (data.nextCursor === null) return;
          setTrail([...trail, data.nextCursor]);
          refresh();
        }}>{t('Next', 'తదుపరి')}</button>
      </div>}
    </>}
    {villageId !== null && data?.finalized && <FinalizedVoterAnswers villageId={villageId} language={language} t={t} schemeMode={schemeMode} />}
    </div>
  </section>;
}

