import { useEffect, useState } from 'react';
import { Plus, X } from 'lucide-react';
import { DEFAULT_BROWSER_SITES, cleanBrowserSites, normalizeSite, type BrowserSites } from '@shared/browserSites';
import { api } from '../../api';

function SiteList({ label, hint, sites, onChange, testid }: { label: string; hint: string; sites: string[]; onChange: (next: string[]) => void; testid: string }) {
  const [text, setText] = useState('');
  const [bad, setBad] = useState(false);
  const add = () => {
    const site = normalizeSite(text);
    if (!site) return setBad(Boolean(text.trim()));
    if (!sites.includes(site)) onChange([...sites, site]);
    setText('');
  };
  return (
    <div className="field" data-testid={testid}>
      <label>{label}</label>
      <div className="small muted">{hint}</div>
      {sites.length > 0 && (
        <div className="row" style={{ gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
          {sites.map((s) => (
            <span key={s} className="chip">
              {s}
              <button className="btn ghost icon" style={{ padding: 0, minHeight: 0, height: 18, width: 18 }} title={`Remove ${s}`} aria-label={`Remove ${s}`} onClick={() => onChange(sites.filter((x) => x !== s))}>
                <X size={12} />
              </button>
            </span>
          ))}
        </div>
      )}
      <form
        className="row"
        style={{ gap: 6, marginTop: 6 }}
        onSubmit={(e) => {
          e.preventDefault();
          add();
        }}
      >
        <input
          className="input grow"
          value={text}
          placeholder="example.com"
          aria-label={`Add to ${label}`}
          aria-invalid={bad}
          onChange={(e) => {
            setText(e.target.value);
            setBad(false);
          }}
        />
        <button className="btn small" type="submit" disabled={!text.trim()}>
          <Plus size={12} /> Add
        </button>
      </form>
      {bad && (
        <div className="small" style={{ color: 'var(--danger, #ef4444)', marginTop: 4 }}>
          Enter a site such as example.com.
        </div>
      )}
    </div>
  );
}

/** Which websites agents may use in the user's Chrome. Part of the Olympus Chrome Extension card. */
export function BrowserSitesSettings() {
  const [sites, setSites] = useState<BrowserSites | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    void api
      .state()
      .then((s) => setSites(cleanBrowserSites(s.settings.browserSites ?? DEFAULT_BROWSER_SITES)))
      .catch((e: Error) => setError(e.message));
  }, []);

  if (!sites) return error ? <div className="small muted">{error}</div> : null;
  const save = (patch: Partial<BrowserSites>) => {
    const before = sites;
    const next = { ...sites, ...patch };
    setSites(next);
    setError('');
    api.updateSettings({ browserSites: next }).catch((e: Error) => {
      setSites(before); // the card must not show a rule that isn't in force
      setError(`Not saved: ${e.message}`);
    });
  };

  return (
    <div style={{ marginTop: 10 }} data-testid="browser-sites">
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <span className="small muted">Sites agents may use:</span>
        <div className="seg">
          <button className={sites.mode === 'all' ? 'active' : ''} onClick={() => save({ mode: 'all' })} data-testid="browser-sites-all">
            All sites
          </button>
          <button className={sites.mode === 'ask' ? 'active' : ''} onClick={() => save({ mode: 'ask' })} data-testid="browser-sites-ask">
            Ask for each new site
          </button>
        </div>
      </div>
      {sites.mode === 'ask' && (
        <SiteList
          label="Always allowed"
          hint="Agents use these without asking, subdomains included. Pages on your own computer (localhost) are always allowed."
          sites={sites.allow}
          onChange={(allow) => save({ allow })}
          testid="browser-sites-allow"
        />
      )}
      <SiteList
        label="Blocked"
        hint="Agents can never open, read or click here, and don’t see these tabs’ titles or addresses."
        sites={sites.block}
        onChange={(block) => save({ block })}
        testid="browser-sites-block"
      />
      {error && (
        <div className="small" style={{ color: 'var(--danger, #ef4444)', marginTop: 4 }}>
          {error}
        </div>
      )}
    </div>
  );
}
