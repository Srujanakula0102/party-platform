import { lazy, Suspense, useEffect, useState, type FormEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { api, ApiError, errorText, minimumPasswordLength, roleName, type Language, type Profile, type Translate } from './api';
import { Administration } from './Administration';
import { VillageWorkspace } from './VillageWorkspace';
import { LoadingSkeleton } from './LoadingSkeleton';
import { AdminVillageProgress } from './AdminVillageProgress';
import { PartyBrand, type Branding } from './PartyBrand';
import { PartyPersonalization } from './PartyPersonalization';
import './style.css';
import './admin-workspace.css';

const ChiefDashboard = lazy(() => import('./ChiefDashboard'));
const adminTabs = ['progress', 'villages', 'settings', 'personalization'] as const;
type AdminTab = typeof adminTabs[number];

function adminLocation(): { tab: AdminTab; villageId?: number } {
  const params = new URLSearchParams(window.location.search);
  const tab = adminTabs.find(key => key === params.get('admin')) ?? 'progress';
  const villageId = Number(params.get('village'));
  return { tab, villageId: tab === 'villages' && Number.isSafeInteger(villageId) && villageId > 0 ? villageId : undefined };
}

function adminHref(tab: AdminTab, villageId?: number) {
  const params = new URLSearchParams({ admin: tab });
  if (villageId !== undefined) params.set('village', String(villageId));
  return '/?' + params;
}

function App() {
  const [language, setLanguage] = useState<Language>(() => localStorage.getItem('platform-language') === 'te' ? 'te' : 'en');
  const [profile, setProfile] = useState<Profile | null>(null);
  const [loading, setLoading] = useState(true);
  const [adminView, setAdminView] = useState(adminLocation);
  const [branding, setBranding] = useState<Branding | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const t: Translate = (en, te) => language === 'te' ? te : en;

  useEffect(() => {
    document.documentElement.lang = language;
    localStorage.setItem('platform-language', language);
  }, [language]);

  useEffect(() => {
    const request = new AbortController();
    api<Branding>('/api/branding', undefined, request.signal).then(value => {
      if (!request.signal.aborted) setBranding(value);
    }).catch(() => {});
    return () => request.abort();
  }, []);

  useEffect(() => {
    const syncLocation = () => setAdminView(adminLocation());
    window.addEventListener('popstate', syncLocation);
    return () => window.removeEventListener('popstate', syncLocation);
  }, []);

  useEffect(() => { document.title = branding?.partyName || 'Party Platform'; }, [branding?.partyName]);

  function openAdmin(tab: AdminTab, villageId?: number) {
    const href = adminHref(tab, villageId);
    if (window.location.pathname + window.location.search !== href) window.history.pushState(null, '', href);
    setAdminView({ tab, villageId });
    window.scrollTo(0, 0);
  }

  useEffect(() => {
    let active = true;
    api<Profile>('/api/auth/me').then(value => { if (active) setProfile(value); })
      .catch(() => {}).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const body = Object.fromEntries(new FormData(form));
    if (profile?.mustChangePassword && body.newPassword !== body.confirmPassword) {
      setError(t('The new passwords do not match.', 'కొత్త పాస్‌వర్డ్‌లు సరిపోలలేదు.'));
      return;
    }
    setError('');
    setBusy(true);
    try {
      const endpoint = profile?.mustChangePassword ? 'change-password' : 'login';
      const payload = endpoint === 'login'
        ? { phone: body.phone, password: body.password }
        : { currentPassword: body.currentPassword, newPassword: body.newPassword };
      setProfile(await api<Profile>('/api/auth/' + endpoint, payload));
      form.reset();
    } catch (problem) {
      setError(errorText(problem, t));
    } finally {
      setBusy(false);
    }
  }

  async function signOut() {
    setError('');
    setSigningOut(true);
    try {
      await api('/api/auth/logout', {});
    } catch (problem) {
      if (!(problem instanceof ApiError && problem.status === 401)) {
        setError(errorText(problem, t));
        return;
      }
    } finally {
      setSigningOut(false);
    }
    setProfile(null);
  }

  if (profile?.role === 'PartyChief' && !profile.mustChangePassword) {
    return <Suspense fallback={<main className="layout"><LoadingSkeleton variant="dashboard"
      label={t('Loading dashboard…', 'డ్యాష్‌బోర్డ్ లోడ్ అవుతోంది…')} /></main>}>
      <ChiefDashboard branding={branding} language={language} t={t} onLanguageChange={setLanguage}
        onSignOut={signOut} signingOut={signingOut} error={error} />
    </Suspense>;
  }

  return (
    <>
      <header className="topbar">
        <div className="topbar-inner">
          <PartyBrand branding={branding} t={t} />
          <div className="toolbar">
            <label className="language"><span className="sr-only">{t('Language', 'భాష')}</span>
              <select value={language} onChange={e => setLanguage(e.target.value as Language)}>
                <option value="en">English</option><option value="te">తెలుగు</option>
              </select>
            </label>
            {profile && <button className="button secondary" disabled={signingOut} onClick={signOut}>{t('Sign out', 'లాగ్ అవుట్')}</button>}
          </div>
        </div>
      </header>
      {signingOut && <LoadingSkeleton variant="progress" label={t('Signing out…', 'లాగ్ అవుట్ అవుతోంది…')} />}
      {loading ? <main className="auth-layout"><div className="auth-card">
        <LoadingSkeleton variant="auth" label={t('Checking your session…', 'మీ సెషన్‌ను తనిఖీ చేస్తోంది…')} />
      </div></main>
      : !profile || profile.mustChangePassword ? (
        <main className="auth-layout">
          <section className="auth-card">
            <h1>{profile ? t('Set a new password', 'కొత్త పాస్‌వర్డ్ సెట్ చేయండి') : t('Sign in', 'లాగిన్')}</h1>
            <p className="muted">{profile
              ? t('Change your temporary password to open your workspace.', 'మీ కార్యస్థలాన్ని తెరవడానికి తాత్కాలిక పాస్‌వర్డ్ మార్చండి.')
              : t('Use the mobile number and password provided by your administrator.', 'నిర్వాహకుడు ఇచ్చిన మొబైల్ నంబర్ మరియు పాస్‌వర్డ్ ఉపయోగించండి.')}</p>
            <form key={profile ? 'change' : 'login'} className="form-stack" onSubmit={submit}>
              {profile ? <>
                <label>{t('Temporary password', 'తాత్కాలిక పాస్‌వర్డ్')}<input name="currentPassword" type="password" autoComplete="current-password" required /></label>
                <label>{t('New password (at least 8 characters)', 'కొత్త పాస్‌వర్డ్ (కనీసం 8 అక్షరాలు)')}<input name="newPassword" type="password" autoComplete="new-password" required minLength={minimumPasswordLength} /></label>
                <label>{t('Confirm new password', 'కొత్త పాస్‌వర్డ్ నిర్ధారించండి')}<input name="confirmPassword" type="password" autoComplete="new-password" required minLength={minimumPasswordLength} /></label>
              </> : <>
                <label>{t('Mobile number', 'మొబైల్ నంబర్')}<input name="phone" type="tel" autoComplete="username" placeholder="+91" required /></label>
                <label>{t('Password', 'పాస్‌వర్డ్')}<input name="password" type="password" autoComplete="current-password" required /></label>
              </>}
              {error && <p className="error" role="alert">{error}</p>}
              <button className="button primary" disabled={busy || signingOut}>{profile ? t('Change password', 'పాస్‌వర్డ్ మార్చండి') : t('Sign in', 'లాగిన్')}</button>
              {busy && <LoadingSkeleton variant="progress" label={profile ? t('Changing password…', 'పాస్‌వర్డ్ మారుస్తోంది…')
                : t('Signing in…', 'లాగిన్ అవుతోంది…')} />}
            </form>
          </section>
        </main>
      ) : profile.role === 'Admin' ? (
        <main className="layout admin-workspace">
          <div className="admin-workspace-bar">
            <nav aria-label={t('Admin workspace', 'నిర్వాహక కార్యస్థలం')}>
              {adminTabs.map(tab => {
                const names = {
                  progress: t('Village progress', 'గ్రామాల పురోగతి'), villages: t('Villages', 'గ్రామాలు'),
                  settings: t('Administration', 'నిర్వహణ'), personalization: t('Personalization', 'వ్యక్తిగతీకరణ'),
                };
                return <a href={adminHref(tab)} aria-current={adminView.tab === tab ? 'page' : undefined} key={tab}
                  onClick={event => {
                    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                    event.preventDefault();
                    openAdmin(tab);
                  }}>{names[tab]}</a>;
              })}
            </nav>
            <span className="admin-account">{profile.displayName}</span>
          </div>
          {error && <p className="error" role="alert">{error}</p>}
          <AdminVillageProgress active={adminView.tab === 'progress'} language={language} t={t}
            villageHref={id => adminHref('villages', id)} onVillage={id => openAdmin('villages', id)} />
          {adminView.tab === 'villages' && <VillageWorkspace key={adminView.villageId ?? 'all'} initialVillageId={adminView.villageId}
            profile={profile} language={language} t={t} />}
          {adminView.tab === 'settings' && <Administration language={language} t={t} />}
          {adminView.tab === 'personalization' && <PartyPersonalization branding={branding} t={t} onChanged={setBranding} />}
        </main>
      ) : (
        <main className="layout">
          <div className="page-head">
            <div><p className="role-label">{roleName(profile.role, t)}</p><h1>{profile.displayName}</h1></div>
          </div>
          {error && <p className="error" role="alert">{error}</p>}
          <VillageWorkspace profile={profile} language={language} t={t} />
        </main>
      )}
    </>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
