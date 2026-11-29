// Settings > MCP tokens: who may connect an agent (Claude Code, Codex), with what power, plus copy-ready setup.
import { useEffect, useState, type FormEvent } from 'react';
import { ApiError, type McpSetup, type TokenInfo, type TokenScope } from '@atlas/core/api';
import { atlas } from '../data/api';
import { ago } from '../data/time';
import { Icon } from './icons';

const SCOPE_INFO: Record<TokenScope, string> = {
  full: 'Full: the agent can read and change everything, and its changes apply right away.',
  propose: 'Propose: the agent can read everything, but its changes wait in your Suggestions for approval.',
  import: 'Import: the Windows importer can upload chat memories.',
};
const scopeName = (s: TokenScope) => ({ full: 'Full', propose: 'Propose', import: 'Import' })[s];

function Copy({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      className="btn sm"
      onClick={() => {
        void navigator.clipboard?.writeText(text).then(
          () => {
            setDone(true);
            setTimeout(() => setDone(false), 1500);
          },
          () => undefined,
        );
      }}
    >
      {done ? 'Copied' : label}
    </button>
  );
}

export function Tokens({ open }: { open: boolean }) {
  const [list, setList] = useState<TokenInfo[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [scope, setScope] = useState<TokenScope>('full');
  const [secret, setSecret] = useState<string | null>(null);
  const [setup, setSetup] = useState<McpSetup | null>(null);
  const [showSetup, setShowSetup] = useState(false);
  const [err, setErr] = useState('');
  const load = () =>
    atlas.listTokens().then(
      (r) => {
        setList(r.filter((t) => !t.revokedAt));
        setFailed(false);
      },
      () => setFailed(true),
    );
  useEffect(() => {
    if (open) void load();
  }, [open]);
  useEffect(() => {
    if (!showSetup || setup) return;
    atlas.mcpSetup().then(setSetup, () => setFailed(true));
  }, [showSetup, setup]);

  const create = async (e: FormEvent) => {
    e.preventDefault();
    setErr('');
    try {
      const r = await atlas.createToken({ name: name.trim(), scope });
      setSecret(r.secret);
      setAdding(false);
      setName('');
      void load();
    } catch (x) {
      setErr(x instanceof ApiError && x.isNetwork ? 'You’re offline.' : 'Couldn’t create it.');
    }
  };
  const revoke = async (id: string) => {
    setList((l) => l && l.filter((t) => t.id !== id));
    try {
      await atlas.revokeToken(id);
    } catch {
      void load();
    }
  };
  const codex = setup ? `${setup.codex.config}\n\n${setup.codex.env}` : '';

  return (
    <>
      <div className="pp-h">MCP tokens</div>
      <div className="pp-tokens">
        {failed && !list && <p className="why">Needs a connection.</p>}
        {list?.length === 0 && !secret && <p className="why">No tokens yet.</p>}
        {list?.map((t) => (
          <div className="pp-tok" key={t.id} data-testid="token-row">
            <span className="tx">
              <span className="tt">
                {t.name}
                <em title={SCOPE_INFO[t.scope]}>{scopeName(t.scope)}</em>
                <span className="info" tabIndex={0} aria-label={SCOPE_INFO[t.scope]} title={SCOPE_INFO[t.scope]}>
                  <Icon.info />
                </span>
              </span>
              <span className="tc">
                Created {ago(t.createdAt)} · {t.lastUsedAt ? `used ${ago(t.lastUsedAt)}` : 'never used'}
              </span>
            </span>
            <button className="btn sm" aria-label={`Revoke ${t.name}`} onClick={() => void revoke(t.id)}>
              Revoke
            </button>
          </div>
        ))}
        {secret && (
          <div className="pp-secret" role="status">
            <code data-testid="token-secret">{secret}</code>
            <div className="trow">
              <span className="why">You won’t see this again.</span>
              <Copy text={secret} />
              <button className="btn sm" onClick={() => setSecret(null)}>
                Done
              </button>
            </div>
          </div>
        )}
        {adding ? (
          <form className="pp-newtok" onSubmit={(e) => void create(e)}>
            <input placeholder="Name, e.g. Claude Code" aria-label="Token name" value={name} onChange={(e) => setName(e.target.value)} maxLength={64} required autoFocus />
            <div className="pp-scope" role="radiogroup" aria-label="Scope">
              {(['full', 'propose'] as const).map((k) => (
                <button type="button" key={k} className={`chip${scope === k ? ' on' : ''}`} role="radio" aria-checked={scope === k} onClick={() => setScope(k)}>
                  {scopeName(k)}
                </button>
              ))}
              <span className="info" tabIndex={0} aria-label="What the scopes mean" title={`${SCOPE_INFO.full}\n${SCOPE_INFO.propose}`}>
                <Icon.info />
              </span>
            </div>
            <div className="trow">
              <button type="button" className="btn" onClick={() => setAdding(false)}>
                Cancel
              </button>
              <button className="btn pri" disabled={!name.trim()}>
                Create
              </button>
            </div>
            {err && <p className="pp-msg">{err}</p>}
          </form>
        ) : (
          <div className="trow">
            <button
              className="btn"
              onClick={() => {
                setAdding(true);
                setSecret(null);
              }}
            >
              New token
            </button>
            <button className="btn" aria-expanded={showSetup} onClick={() => setShowSetup((v) => !v)}>
              Setup
            </button>
          </div>
        )}
        {showSetup && setup && (
          <div className="pp-snips">
            <div className="snip-h">
              Claude Code <Copy text={setup.claudeCode} />
            </div>
            <pre>{setup.claudeCode}</pre>
            <div className="snip-h">
              Codex <Copy text={codex} />
            </div>
            <pre>{codex}</pre>
          </div>
        )}
      </div>
    </>
  );
}
