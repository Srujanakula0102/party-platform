import { useEffect, useState } from 'react';
import { api, errorText, type Translate } from './api';
import { LoadingSkeleton } from './LoadingSkeleton';

interface Setup { available: boolean; staging?: boolean; configured?: boolean; customAudioConfigured?: boolean; destinationLastFour?: string }
interface Call { callSid: string; status: string; customAudio: boolean; voterName?: string }
interface TestVoter { id: number; name: string }

export function ChiefTrialCall({ t, filters, page, loading, voters }: {
  t: Translate; filters: string; page: number; loading: boolean; voters: TestVoter[];
}) {
  const [setup, setSetup] = useState<Setup | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<unknown>(null);
  const [call, setCall] = useState<Call | null>(null);
  const [selection, setSelection] = useState<{ id: string; filters: string; page: number } | null>(null);
  const path = '/api/chief/calls/trial';
  const selectedVoter = selection?.filters === filters && selection.page === page
    ? voters.find(voter => String(voter.id) === selection.id) : undefined;

  useEffect(() => {
    const request = new AbortController();
    api<Setup>(path, undefined, request.signal).then(value => {
      if (!request.signal.aborted) setSetup(value);
    }).catch(error => {
      if (request.signal.aborted) return;
      setSetup({ available: true });
      setProblem(error);
    });
    return () => request.abort();
  }, []);

  async function sendTestCall(customAudio = false, voter?: TestVoter) {
    if (busy || !setup?.configured || (customAudio && !setup.customAudioConfigured)) return;
    setBusy(true);
    setProblem(null);
    setCall(null);
    try {
      const query = new URLSearchParams(voter ? filters : undefined);
      if (voter) query.set('voterId', String(voter.id));
      if (customAudio) query.set('customAudio', 'true');
      const response = await api<Pick<Call, 'callSid' | 'status'>>(query.size ? `${path}?${query}` : path, {});
      setCall({ ...response, customAudio, voterName: voter?.name });
    }
    catch (error) { setProblem(error); }
    finally { setBusy(false); }
  }

  if (!setup?.available) return null;
  return <section className="chief-trial-call" aria-label={t('Twilio test call', 'Twilio పరీక్షా కాల్')}>
    <h2>{t('Twilio test call', 'Twilio పరీక్షా కాల్')}</h2>
    <p className="chief-subtitle">{t(
      'Each test places one real call to your configured test phone.',
      'ప్రతి పరీక్ష కాన్ఫిగర్ చేసిన పరీక్ష ఫోన్‌కు ఒక నిజమైన కాల్ చేస్తుంది.',
    )}</p>
    <p className="chief-subtitle">{t('If Twilio asks you to press a key, press a digit on your phone keypad to continue.',
      'Twilio కీ నొక్కమని అడిగితే, కొనసాగడానికి మీ ఫోన్ కీప్యాడ్‌లో ఒక అంకెను నొక్కండి.')}</p>
    {setup.configured ? <><div className="chief-actions">
      <span>{t('Test phone ending in', 'పరీక్ష ఫోన్ చివరి అంకెలు')} {setup.destinationLastFour}</span>
      <button type="button" className="button secondary" disabled={busy} onClick={() => sendTestCall()}>
        {t('Call with sample audio', 'నమూనా ఆడియోతో కాల్ చేయండి')}
      </button>
      <button type="button" className="button chief-primary" disabled={busy || !setup.customAudioConfigured} onClick={() => sendTestCall(true)}>
        {t('Call with my audio', 'నా ఆడియోతో కాల్ చేయండి')}
      </button>
    </div>
    <div className="chief-actions">
      <label>{t('Sample voter from this page', 'ఈ పేజీలోని నమూనా ఓటరు')}
        <select value={selectedVoter?.id ?? ''} disabled={busy || loading || voters.length === 0}
          onChange={event => setSelection({ id: event.target.value, filters, page })}>
          <option value="">{t('Select a voter', 'ఓటరును ఎంచుకోండి')}</option>
          {voters.map(voter => <option key={voter.id} value={voter.id}>{voter.name}</option>)}
        </select>
      </label>
      <button type="button" className="button chief-primary" disabled={busy || !selectedVoter}
        onClick={() => selectedVoter && sendTestCall(false, selectedVoter)}>
        {t('Call selected voter with sample audio', 'ఎంచుకున్న ఓటరుకు నమూనా ఆడియోతో కాల్ చేయండి')}
      </button>
    </div>
    <p className="chief-subtitle">{t('Only voters on this page with your configured test phone can be selected.',
      'ఈ పేజీలో కాన్ఫిగర్ చేసిన పరీక్ష ఫోన్ నంబర్ ఉన్న ఓటర్లను మాత్రమే ఎంచుకోవచ్చు.')}</p>
    {!setup.customAudioConfigured && <p className="chief-subtitle">
      {setup.staging ? t('To test your recording, set Twilio__TestAudioUrl in the hosting environment to a direct HTTPS audio link.',
        'మీ రికార్డింగ్‌ను పరీక్షించడానికి హోస్టింగ్ సెట్టింగుల్లో Twilio__TestAudioUrl కు నేరుగా తెరుచుకునే HTTPS ఆడియో లింక్ ఇవ్వండి.') :
        t('Set Twilio:TestAudioUrl in Manage User Secrets to a direct HTTPS link to your MP3 or WAV.',
        'Manage User Secretsలో Twilio:TestAudioUrl కు మీ MP3 లేదా WAV నేరుగా తెరుచుకునే HTTPS లింక్ ఇవ్వండి.')}
    </p>}</> : !problem && <p className="chief-subtitle">
      {setup.staging ? t('Add the Twilio credentials and verified test phone to the hosting environment settings.',
        'హోస్టింగ్ సెట్టింగుల్లో Twilio వివరాలు మరియు ధృవీకరించిన పరీక్ష ఫోన్ నంబర్‌ను జోడించండి.') :
        t('Add your Twilio settings in the server project’s Manage User Secrets.', 'సర్వర్ ప్రాజెక్ట్‌లోని Manage User Secretsలో Twilio సెట్టింగ్‌లను జోడించండి.')}
    </p>}
    {busy && <LoadingSkeleton variant="progress" label={t('Requesting a test call…', 'పరీక్షా కాల్ అభ్యర్థిస్తున్నాం…')} />}
    {problem !== null && <p className="chief-alert" role="alert">{errorText(problem, t)}</p>}
    {call && <div className="chief-call-receipt" role="status">
      <p>{t('Twilio accepted the call request.', 'Twilio కాల్ అభ్యర్థనను స్వీకరించింది.')} {t('Initial status', 'ప్రారంభ స్థితి')} <strong>{call.status}</strong></p>
      {call.voterName && <p>{t('Selected voter', 'ఎంచుకున్న ఓటరు')} <strong>{call.voterName}</strong></p>}
      {call.customAudio && <p>{t('Listen for “Party Platform custom audio test” before your recording.',
        'మీ రికార్డింగ్‌కు ముందు “Party Platform custom audio test” అని వినిపిస్తుందో చూడండి.')}</p>}
      <small>{t('Call SID', 'కాల్ SID')} {call.callSid}</small>
    </div>}
  </section>;
}

