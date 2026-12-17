import { useEffect, useState, type FormEvent } from 'react';
import { api, errorText, type Translate } from './api';
import { LoadingSkeleton } from './LoadingSkeleton';

interface Setup {
  available: boolean;
  configured?: boolean;
  staging?: boolean;
  customAudioConfigured?: boolean;
  uploadConfigured?: boolean;
  destinationLastFour?: string;
}
interface Call { callId: string; status: string }

const path = '/api/chief/calls/trial';
const speechLimit = 1500;
const audioLimit = 10 * 1024 * 1024;

export function ChiefTrialCall({ t }: { t: Translate }) {
  const [setup, setSetup] = useState<Setup | null>(null);
  const [mode, setMode] = useState<'text' | 'recording'>('text');
  const [speech, setSpeech] = useState('');
  const [recording, setRecording] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<unknown>(null);
  const [call, setCall] = useState<Call | null>(null);
  const recordingError = recording && (recording.size < 12 || recording.size > audioLimit || !/\.(mp3|wav)$/i.test(recording.name));
  const ready = setup?.configured && (mode === 'text' ? !!speech.trim()
    : recording ? !recordingError : setup.customAudioConfigured);
  const title = t('Vonage test call', 'Vonage పరీక్షా కాల్');

  useEffect(() => {
    const request = new AbortController();
    api<Setup>(path, undefined, request.signal).then(value => {
      if (!request.signal.aborted) setSetup(value);
    }).catch(error => {
      if (!request.signal.aborted) setProblem(error);
    });
    return () => request.abort();
  }, []);

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !ready) return;
    setBusy(true);
    setProblem(null);
    setCall(null);
    try {
      if (mode === 'text') setCall(await api<Call>(path, { text: speech.trim() }));
      else if (recording) {
        const body = new FormData();
        body.set('recording', recording);
        setCall(await api<Call>(path + '/recording', body));
      } else setCall(await api<Call>(path + '?customAudio=true', {}));
    } catch (error) { setProblem(error); }
    finally { setBusy(false); }
  }

  if (setup?.available === false) return null;
  return <section className="chief-trial-call" aria-label={title}>
    <h2>{title}</h2>
    {setup?.configured ? <form className="chief-trial-speech" onSubmit={send}>
      <p className="chief-subtitle">{t('One real call to the test phone ending in', 'ఈ చివరి అంకెలు ఉన్న పరీక్ష ఫోన్‌కు ఒక నిజమైన కాల్')} {setup.destinationLastFour}</p>
      <label>{t('What to play', 'ఏమి వినిపించాలి')}
        <select value={mode} disabled={busy} onChange={event => {
          setMode(event.target.value as typeof mode);
          setRecording(null);
          setCall(null);
          setProblem(null);
        }}>
          <option value="text">{t('Read text', 'వచనం చదవండి')}</option>
          <option value="recording">{t('Play recording', 'రికార్డింగ్ వినిపించండి')}</option>
        </select>
      </label>
      {mode === 'text' ? <>
        <label>{t('Text to read aloud', 'చదివి వినిపించాల్సిన వచనం')}
          <textarea value={speech} required maxLength={speechLimit} rows={4} disabled={busy} onChange={event => setSpeech(event.target.value)} />
        </label>
        <small className="chief-subtitle">{t('English and Telugu are detected from the text.', 'వచనం ఆధారంగా ఇంగ్లీష్ లేదా తెలుగును ఎంచుకుంటుంది.')}</small>
      </> : <>
        {setup.uploadConfigured && <label>{t('Recording (MP3 or 16-bit WAV, up to 10 MB)', 'రికార్డింగ్ (MP3 లేదా 16-bit WAV, 10 MB వరకు)')}
          <input type="file" accept=".mp3,.wav,audio/mpeg,audio/wav" required={!setup.customAudioConfigured} disabled={busy}
            onChange={event => setRecording(event.target.files?.[0] ?? null)} />
        </label>}
        {recordingError && <p className="chief-alert" role="alert">{t('Choose an MP3 or WAV file up to 10 MB.', '10 MB వరకు MP3 లేదా WAV ఫైల్‌ను ఎంచుకోండి.')}</p>}
        {!recording && setup.customAudioConfigured && <p className="chief-subtitle">{t('The call will play the configured recording.', 'కాల్‌లో కాన్ఫిగర్ చేసిన రికార్డింగ్ వినిపిస్తుంది.')}</p>}
        {!setup.uploadConfigured && !setup.customAudioConfigured && <p className="chief-subtitle">{t(
          'To play a recording, configure a direct audio link or a public HTTPS address for uploads.',
          'రికార్డింగ్ వినిపించడానికి నేరుగా ఆడియో లింక్ లేదా అప్‌లోడ్ల కోసం పబ్లిక్ HTTPS చిరునామాను సెట్ చేయండి.')}</p>}
      </>}
      <button className="button chief-primary" disabled={busy || !ready}>{t('Place test call', 'పరీక్షా కాల్ చేయండి')}</button>
    </form> : setup ? <p className="chief-subtitle">
      {setup.staging ? t('Configure the Vonage credentials and test phone in the hosting environment.',
        'హోస్టింగ్ సెట్టింగుల్లో Vonage వివరాలు మరియు పరీక్ష ఫోన్ నంబర్‌ను జోడించండి.')
        : t('Configure Vonage in the server project’s Manage User Secrets.', 'సర్వర్ ప్రాజెక్ట్‌లోని Manage User Secretsలో Vonage సెట్టింగ్‌లను జోడించండి.')}
    </p> : problem === null && <LoadingSkeleton variant="progress" label={t('Loading test call settings…', 'పరీక్షా కాల్ సెట్టింగులు లోడ్ అవుతున్నాయి…')} />}
    {busy && <LoadingSkeleton variant="progress" label={t('Requesting a test call…', 'పరీక్షా కాల్ అభ్యర్థిస్తున్నాం…')} />}
    {problem !== null && <p className="chief-alert" role="alert">{errorText(problem, t)}</p>}
    {call && <div className="chief-call-receipt" role="status">
      <p>{t('Call requested. Answer your phone to verify playback.', 'కాల్ అభ్యర్థించబడింది. ఆడియో వినిపిస్తుందో చూడటానికి ఫోన్ ఎత్తండి.')}</p>
      <small>{t('Call ID', 'కాల్ ID')} {call.callId} · {call.status}</small>
    </div>}
  </section>;
}
