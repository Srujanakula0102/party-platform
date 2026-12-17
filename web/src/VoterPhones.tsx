import { useEffect, useState, type FormEvent } from 'react';
import { api, errorText, type Translate } from './api';
import { LoadingSkeleton } from './LoadingSkeleton';

export function VoterPhoneField({ name, value, savedPhone, onChange, disabled, t }: {
  name: string; value: string; savedPhone: string | null; onChange: (value: string) => void; disabled: boolean; t: Translate;
}) {
  const savedDemoPhone = value === savedPhone && /^\+910000\d{6}$/.test(value);
  const invalid = !savedDemoPhone && value.trim() !== '' && !/^(?:\+91)?[6-9]\d{9}$/.test(value.replaceAll(' ', '').trim());
  const help = t('Enter a 10-digit Indian mobile number, with or without +91.', 'దేశ కోడ్‌తో లేదా అది లేకుండా 10 అంకెల భారతీయ మొబైల్ నంబర్ నమోదు చేయండి.');
  return <label className="voter-phone-field">
    <span>{t('Phone number (optional)', 'ఫోన్ నంబర్ (ఐచ్ఛికం)')}</span>
    <input type="tel" aria-label={t('Phone number for ', 'ఫోన్ నంబర్: ') + name}
      autoComplete="off" value={value} disabled={disabled} maxLength={32} aria-invalid={invalid || undefined}
      ref={element => element?.setCustomValidity(invalid ? help : '')} onChange={event => onChange(event.target.value)} />
    {savedDemoPhone && <small className="muted">{t('Demo phone number', 'నమూనా ఫోన్ నంబర్')}</small>}
    {invalid && <small className="muted">{help}</small>}
  </label>;
}

interface PhonePage {
  page: number;
  pageCount: number;
  people: { id: number; name: string; address: string; phoneNumber: string | null; voiceCallConsentAt: string | null }[];
}

interface PhoneEdit { phoneNumber: string; voiceCallConsent: boolean }

export function FinalizedPhones({ path, t }: { path: string; t: Translate }) {
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState(1);
  const [data, setData] = useState<PhonePage | null>(null);
  const [edits, setEdits] = useState<Record<number, PhoneEdit>>({});
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const phones = data?.people.flatMap(person => {
    const edit = edits[person.id];
    return edit && (edit.phoneNumber !== (person.phoneNumber ?? '') || edit.voiceCallConsent !== Boolean(person.voiceCallConsentAt))
      ? [{ voterId: person.id, ...edit }] : [];
  }) ?? [];

  useEffect(() => {
    if (!open) return;
    const request = new AbortController();
    api<PhonePage>(path + '/phones?page=' + page, undefined, request.signal).then(result => {
      if (!request.signal.aborted) setData(result);
    }).catch(problem => { if (!request.signal.aborted) setError(errorText(problem, t)); });
    return () => request.abort();
  }, [open, page, path]);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError('');
    setStatus('');
    try {
      await api(path + '/phones', { phones });
      setData(await api<PhonePage>(path + '/phones?page=' + page));
      setEdits({});
      setStatus(t('Phone details saved.', 'ఫోన్ వివరాలు సేవ్ అయ్యాయి.'));
    } catch (problem) { setError(errorText(problem, t)); }
    finally { setBusy(false); }
  }

  function move(next: number) {
    setData(null);
    setError('');
    setStatus('');
    setPage(next);
  }

  return <details className="inset" onToggle={event => {
    const visible = event.currentTarget.open;
    if (visible && !data) setError('');
    setOpen(visible);
  }}>
    <summary>{t('Edit voter phone numbers', 'ఓటర్ల ఫోన్ నంబర్లు మార్చండి')}</summary>
    {open && <>
      {error && <p className="error" role="alert">{error}</p>}
      {status && <p className="notice" role="status">{status}</p>}
      {!data && !error && <LoadingSkeleton variant="voters" label={t('Loading voters…', 'ఓటర్ల జాబితా లోడ్ అవుతోంది…')} />}
      {busy && <LoadingSkeleton variant="progress" label={t('Saving phone numbers…', 'ఫోన్ నంబర్లు సేవ్ అవుతున్నాయి…')} />}
      {data && <form className="form-stack" onSubmit={save}>
        {data.people.map(person => {
          const edit = edits[person.id] ?? { phoneNumber: person.phoneNumber ?? '', voiceCallConsent: Boolean(person.voiceCallConsentAt) };
          const validPhone = /^(?:\+91)?[6-9]\d{9}$/.test(edit.phoneNumber.replaceAll(' ', '').trim());
          return <article className="voter-card" key={person.id}>
          <strong>{person.name}</strong><p className="muted">{person.address}</p>
          <VoterPhoneField name={person.name} value={edit.phoneNumber} savedPhone={person.phoneNumber} disabled={busy} t={t}
            onChange={phoneNumber => setEdits(current => ({ ...current, [person.id]: { phoneNumber, voiceCallConsent: false } }))} />
          <label><input type="checkbox" checked={edit.voiceCallConsent} disabled={busy || !validPhone}
            onChange={event => {
              const voiceCallConsent = event.currentTarget.checked;
              setEdits(current => ({ ...current, [person.id]: { ...edit, voiceCallConsent } }));
            }} /> {t('Voter agreed to receive voice calls on this number', 'ఈ నంబర్‌కు వాయిస్ కాల్స్ స్వీకరించడానికి ఓటరు అంగీకరించారు')}</label>
        </article>;
        })}
        {data.people.length > 0 && <button className="button primary" disabled={busy || !phones.length}>{t('Save phone details', 'ఫోన్ వివరాలు సేవ్ చేయండి')}</button>}
        {data.pageCount > 1 && <div className="actions">
          <button type="button" className="button secondary" disabled={busy || !!phones.length || data.page <= 1} onClick={() => move(data.page - 1)}>{t('Previous page', 'మునుపటి పేజీ')}</button>
          <span>{data.page} / {data.pageCount}</span>
          <button type="button" className="button secondary" disabled={busy || !!phones.length || data.page >= data.pageCount} onClick={() => move(data.page + 1)}>{t('Next page', 'తదుపరి పేజీ')}</button>
        </div>}
      </form>}
    </>}
  </details>;
}

