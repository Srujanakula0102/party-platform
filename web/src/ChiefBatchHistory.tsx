import { useEffect, useState, type MouseEvent } from 'react';
import { api, ApiError, errorText, type Language, type Translate } from './api';
import { LoadingSkeleton } from './LoadingSkeleton';

type Channel = 'PhoneCall' | 'WhatsApp';
interface Batch {
  id: string;
  channel: Channel;
  createdAt: string;
  matchingVoters: number;
  uniquePhones: number;
  status: 'Simulating' | 'Simulated';
}
interface BatchPage { page: number; hasNext: boolean; batches: Batch[] }

export function ChiefBatchHistory({ query, language, t, onChange, onReceipt }: {
  query: string; language: Language; t: Translate;
  onChange: (params: URLSearchParams) => void;
  onReceipt: (channel: 'calls' | 'whatsapp', id: string) => void;
}) {
  const params = new URLSearchParams(query);
  const channel = params.get('channel') ?? '';
  const [result, setResult] = useState<{ query: string; data?: BatchPage; problem?: unknown }>();
  const [retry, setRetry] = useState(0);
  const [confirmBatch, setConfirmBatch] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteProblem, setDeleteProblem] = useState<unknown>(null);
  const [deleted, setDeleted] = useState(false);
  const data = result?.query === query ? result.data : undefined;
  const problem = result?.query === query ? result.problem : undefined;
  const loading = result?.query !== query;
  const date = new Intl.DateTimeFormat(language === 'te' ? 'te-IN' : 'en-IN', {
    dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata',
  });
  const number = new Intl.NumberFormat(language === 'te' ? 'te-IN' : 'en-IN');

  useEffect(() => {
    const request = new AbortController();
    let timer: number | undefined;
    async function refresh() {
      try {
        const data = await api<BatchPage>('/api/chief/batches' + query, undefined, request.signal);
        if (request.signal.aborted) return;
        setResult({ query, data });
        if (data.batches.some(batch => batch.status === 'Simulating')) timer = window.setTimeout(refresh, 1500);
      } catch (problem) {
        if (!request.signal.aborted) setResult({ query, problem });
      }
    }
    void refresh();
    return () => { window.clearTimeout(timer); request.abort(); };
  }, [query, retry]);

  function change(nextChannel: string, nextPage = 1) {
    setConfirmBatch(null);
    setDeleteProblem(null);
    const next = new URLSearchParams();
    if (nextChannel) next.set('channel', nextChannel);
    if (nextPage > 1) next.set('page', String(nextPage));
    onChange(next);
  }

  async function deleteBatch(id: string) {
    if (deleting || confirmBatch !== id) return;
    setDeleting(true);
    setDeleteProblem(null);
    try {
      await api(`/api/chief/batches/${encodeURIComponent(id)}/delete`, {});
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 404)) {
        setDeleteProblem(error);
        return;
      }
    } finally { setDeleting(false); }

    setConfirmBatch(null);
    setDeleted(true);
    setResult(undefined);
    if (data && data.batches.length === 1 && data.page > 1 && !data.hasNext) change(channel, data.page - 1);
    else setRetry(value => value + 1);
  }

  function openReceipt(event: MouseEvent<HTMLAnchorElement>, batch: Batch) {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    onReceipt(batch.channel === 'PhoneCall' ? 'calls' : 'whatsapp', batch.id);
  }

  return <section className="chief-calls chief-batch-history">
    <div className="chief-panel-head">
      <div>
        <h1>{t('Batch History', 'బ్యాచ్ చరిత్ర')}</h1>
        <p>{t('Your test batches are listed newest first. Times are shown in IST.', 'మీ పరీక్ష బ్యాచ్‌లలో కొత్తవి ముందుగా కనిపిస్తాయి. సమయం ISTలో చూపబడుతుంది.')}</p>
      </div>
    </div>
    <div className="chief-panel chief-history-filters" role="group" aria-label={t('Channel', 'ఛానల్')}>
      {([['', t('All channels', 'అన్ని ఛానళ్లు')], ['PhoneCall', t('Phone Calls', 'ఫోన్ కాల్స్')],
        ['WhatsApp', t('WhatsApp', 'వాట్సాప్')]] as const).map(([value, label]) =>
        <button key={value} type="button" className={'button ' + (channel === value ? 'chief-primary' : 'secondary')}
          aria-pressed={channel === value} disabled={deleting} onClick={() => change(value)}>{label}</button>)}
    </div>
    {deleted && <p className="notice" role="status">{t('Test batch deleted.', 'పరీక్ష బ్యాచ్ తొలగించబడింది.')}</p>}
    {deleteProblem !== null && <p className="chief-alert" role="alert">{errorText(deleteProblem, t)}</p>}
    {loading && <LoadingSkeleton variant="table" label={t('Loading batch history…', 'బ్యాచ్ చరిత్ర లోడ్ అవుతోంది…')} />}
    {problem !== undefined && <div className="chief-alert" role="alert">
      <p>{errorText(problem, t)}</p>
      <button type="button" className="button secondary" onClick={() => { setResult(undefined); setRetry(value => value + 1); }}>
        {t('Try again', 'మళ్లీ ప్రయత్నించండి')}
      </button>
    </div>}
    {data && <>
      {data.batches.length === 0 ? <p className="chief-subtitle" role="status">
        {t('No test batches on this page.', 'ఈ పేజీలో పరీక్ష బ్యాచ్‌లు లేవు.')}
      </p> : <div className="chief-panel chief-history-table"><div className="chief-table-wrap"><table>
        <thead><tr>
          <th scope="col">{t('Date and time', 'తేదీ మరియు సమయం')}</th><th scope="col">{t('Channel', 'ఛానల్')}</th>
          <th scope="col">{t('Matching voters', 'సరిపోలిన ఓటర్లు')}</th><th scope="col">{t('Unique numbers', 'ప్రత్యేక నంబర్లు')}</th>
          <th scope="col">{t('Status', 'స్థితి')}</th><th scope="col">{t('Actions', 'చర్యలు')}</th>
        </tr></thead>
        <tbody>{data.batches.map(batch => {
          const call = batch.channel === 'PhoneCall';
          return <tr key={batch.id}>
            <th scope="row"><time dateTime={batch.createdAt}>{date.format(new Date(batch.createdAt))}</time></th>
            <td>{call ? t('Phone Calls', 'ఫోన్ కాల్స్') : t('WhatsApp', 'వాట్సాప్')}</td>
            <td>{number.format(batch.matchingVoters)}</td><td>{number.format(batch.uniquePhones)}</td>
            <td><span className="chief-state included">{batch.status === 'Simulating'
              ? t('Simulating', 'అనుకరణ జరుగుతోంది') : t('Simulated', 'అనుకరించబడింది')}</span></td>
            <td>{confirmBatch === batch.id ? <div className="form-stack">
              <p>{t('Permanently delete this test batch?', 'ఈ పరీక్ష బ్యాచ్‌ను శాశ్వతంగా తొలగించాలా?')}</p>
              <div className="actions">
                <button type="button" className="button danger" disabled={deleting}
                  onClick={() => deleteBatch(batch.id)}>{t('Confirm delete', 'తొలగింపును నిర్ధారించండి')}</button>
                <button type="button" className="button secondary" disabled={deleting} onClick={() => { setConfirmBatch(null); setDeleteProblem(null); }}>
                  {t('Cancel', 'రద్దు')}
                </button>
              </div>
            </div> : <div className="actions">
              <a className="chief-village-link" href={'/chief/' + (call ? 'calls' : 'whatsapp') + '?batch=' + encodeURIComponent(batch.id)}
                onClick={event => openReceipt(event, batch)}>{t('View receipt', 'రసీదు చూడండి')}</a>
              <button type="button" className="button secondary" disabled={deleting} onClick={() => {
                setConfirmBatch(batch.id); setDeleted(false); setDeleteProblem(null);
              }}>{t('Delete batch', 'బ్యాచ్ తొలగించండి')}</button>
            </div>}</td>
          </tr>;
        })}</tbody>
      </table></div></div>}
      {(data.page > 1 || data.hasNext) && <div className="chief-chart-nav chief-people-pages">
        <button type="button" className="button secondary" disabled={deleting || data.page <= 1}
          onClick={() => change(channel, data.page - 1)}>{t('Previous', 'మునుపటి')}</button>
        <span>{t('Page', 'పేజీ')} {number.format(data.page)}</span>
        <button type="button" className="button secondary" disabled={deleting || !data.hasNext}
          onClick={() => change(channel, data.page + 1)}>{t('Next', 'తదుపరి')}</button>
      </div>}
    </>}
  </section>;
}

