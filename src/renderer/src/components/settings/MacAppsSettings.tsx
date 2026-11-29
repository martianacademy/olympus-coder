import { useCallback, useEffect, useState } from 'react';
import { AppWindow, ExternalLink, X } from 'lucide-react';
import { cleanComputerApps, DEFAULT_COMPUTER_APPS, type ComputerApps, type ComputerStatus } from '@shared/computerApps';
import { api } from '../../api';
import { isRemoteBrowser } from '../../responsive';
import { useVisibleInterval } from '../../visibility';

/** Settings → Connectors: agents may use the apps on this Mac in the background. Shown on a Mac only. */
export function MacAppsSettings() {
  const [apps, setApps] = useState<ComputerApps | null>(null);
  const [status, setStatus] = useState<ComputerStatus | null>(null);
  const [running, setRunning] = useState<ComputerApps['allow']>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const look = useCallback(() => void api.computer.status().then(setStatus).catch(() => {}), []);
  useEffect(() => {
    void api
      .state()
      .then((s) => setApps(cleanComputerApps(s.settings.computerApps ?? DEFAULT_COMPUTER_APPS)))
      .catch((e: Error) => setError(e.message));
    look();
  }, [look]);
  const ready = Boolean(apps?.enabled && status?.trusted);
  // The user is in System Settings giving the permission: the card turns green by itself.
  const [asking, setAsking] = useState(false);
  useVisibleInterval(look, 2000, Boolean(apps?.enabled && status && !status.error && (!status.trusted || (asking && !status.screen))));
  useEffect(() => {
    if (ready && apps?.mode === 'ask') void api.computer.apps().then(setRunning).catch(() => {});
  }, [ready, apps?.mode]);

  if (!apps || !status?.supported) return null;
  const save = async (patch: Partial<ComputerApps>) => {
    const before = apps;
    const next = { ...apps, ...patch };
    setApps(next);
    setError('');
    try {
      await api.updateSettings({ computerApps: next });
    } catch (e) {
      setApps(before); // the card must not show a rule that isn't in force
      setError(`Not saved: ${(e as Error).message}`);
      throw e;
    }
  };
  const turn = async (on: boolean) => {
    setBusy(true);
    try {
      await save({ enabled: on });
      setStatus(on && !isRemoteBrowser() ? await api.computer.setUp() : await api.computer.status());
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const state = !apps.enabled ? 'Off' : ready ? 'On' : status.error ? 'Not running' : 'Needs your OK in macOS';
  const addable = running.filter((r) => !apps.allow.some((a) => a.id === r.id));

  return (
    <div className="card set-card" data-testid="mac-apps-card">
      <div className="row" style={{ gap: 8 }}>
        <AppWindow size={16} className="muted" />
        <div className="grow" style={{ minWidth: 0 }}>
          <div className="row" style={{ gap: 6 }}>
            <span style={{ fontWeight: 600 }}>Mac apps</span>
            <span className="small" style={{ color: ready ? 'var(--success, #22c55e)' : 'var(--muted)', fontWeight: 600 }} data-testid="mac-apps-state">
              · {state}
            </span>
          </div>
          <div className="small muted">
            Lets agents use the apps on this Mac in the background: read windows, press buttons and type. Your mouse, keyboard and front app stay yours. New chats get the tools.
          </div>
        </div>
        <div className="seg" style={{ flex: 'none' }}>
          <button className={apps.enabled ? '' : 'active'} disabled={busy} onClick={() => void turn(false)} data-testid="mac-apps-off">
            Off
          </button>
          <button className={apps.enabled ? 'active' : ''} disabled={busy} onClick={() => void turn(true)} data-testid="mac-apps-on">
            On
          </button>
        </div>
      </div>
      {apps.enabled && !ready && !status.error && (
        <div className="ext-install small" data-testid="mac-apps-permission">
          <div className="row ext-install-row">
            {!isRemoteBrowser() && (
              <button className="btn small primary" onClick={() => void api.computer.openSettings()}>
                <ExternalLink size={12} /> Open Accessibility settings
              </button>
            )}
            <span className="muted">
              Turn on <b>Olympus Helper</b> there{isRemoteBrowser() ? ' on your Mac' : ''}.
            </span>
          </div>
        </div>
      )}
      {ready && status.pictures && !status.screen && (
        <div className="row ext-install-row small" style={{ marginTop: 10 }} data-testid="mac-apps-screen">
          <span className="muted">Some apps can’t be read. Agents can look at a picture of their window instead.</span>
          {!isRemoteBrowser() && (
            <button
              className="btn small"
              data-testid="mac-apps-screen-allow"
              onClick={() => {
                setAsking(true);
                setTimeout(() => setAsking(false), 2 * 60_000); // no endless looking
                void api.computer.askScreen().then(setStatus, (e: Error) => setError(e.message));
              }}
            >
              Allow window pictures
            </button>
          )}
          {asking && (
            <span className="muted">
              Turn on <b>Olympus Helper</b> under Screen Recording.
            </span>
          )}
        </div>
      )}
      {apps.enabled && (
        <div className="row" style={{ gap: 8, flexWrap: 'wrap', marginTop: 10 }}>
          <span className="small muted">Apps agents may use:</span>
          <div className="seg">
            <button className={apps.mode === 'ask' ? 'active' : ''} onClick={() => void save({ mode: 'ask' }).catch(() => {})} data-testid="mac-apps-ask">
              Ask for each app
            </button>
            <button className={apps.mode === 'all' ? 'active' : ''} onClick={() => void save({ mode: 'all' }).catch(() => {})} data-testid="mac-apps-all">
              All apps
            </button>
          </div>
        </div>
      )}
      {apps.enabled && apps.mode === 'ask' && (
        <div className="field" data-testid="mac-apps-allow">
          <label>Always allowed</label>
          <div className="small muted">Other apps are asked about once per chat.</div>
          <div className="row" style={{ gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
            {apps.allow.map((a) => (
              <span key={a.id} className="chip">
                {a.name}
                <button
                  className="btn ghost icon"
                  style={{ padding: 0, minHeight: 0, height: 18, width: 18 }}
                  title={`Remove ${a.name}`}
                  aria-label={`Remove ${a.name}`}
                  onClick={() => void save({ allow: apps.allow.filter((x) => x.id !== a.id) }).catch(() => {})}
                >
                  <X size={12} />
                </button>
              </span>
            ))}
            {addable.length > 0 && (
              <select
                className="select"
                style={{ width: 'auto' }}
                value=""
                aria-label="Add an app to Always allowed"
                onChange={(e) => {
                  const a = addable.find((x) => x.id === e.target.value);
                  if (a) void save({ allow: [...apps.allow, a] }).catch(() => {});
                }}
              >
                <option value="">Add a running app…</option>
                {addable.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            )}
          </div>
        </div>
      )}
      {(error || (apps.enabled && status.error)) && (
        <div className="small" style={{ color: 'var(--danger, #ef4444)', marginTop: 6 }}>
          {error || status.error}
        </div>
      )}
    </div>
  );
}
