/**
 * "Connect to SSH Host": pick a host from the OpenSSH config (filter as you type) or type
 * `user@host[:port]`, then a remote folder. vTerminal first tries to connect without any prompt
 * (agent / keys). When the host needs a password, passphrase or host-key confirmation, the
 * workspace is created and that interaction happens in its first terminal — the app never sees
 * secrets and never accepts host keys by itself.
 */
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { normalizePath } from '@shared/explorer/paths';
import type { RemoteFolder, SshHostEntry, SshHostList } from '@shared/ipc/services/ssh';
import { isInteractiveProblem, type ConnectionStatus } from '@shared/ssh/connection';
import { formatTarget, parseTarget, type TargetError } from '@shared/ssh/target';
import { Button, IconButton } from '../../components/Button';
import { Icon } from '../../components/Icon';
import { useAppInfo } from '../../app/appInfo';
import { useT } from '../../i18n';
import { bridge, call } from '../../ipc';
import { basename } from '../../workbench/paths';
import { reportError } from '../../workbench/report';
import { addSshWorkspace } from './actions';
import { ProblemNotice } from './ProblemNotice';
import { closeAddSshDialog, setConnectionStatus, useConnection, useSsh } from './store';
import './ssh.css';
import { userMessage } from '../../workbench/errors';
import { claimTypeahead } from '../../workbench/typeahead';

const VALIDATE_DELAY_MS = 250;

const TARGET_ERRORS: Record<TargetError, 'empty' | 'user' | 'host' | 'port'> = {
  empty: 'empty',
  'invalid-user': 'user',
  'invalid-host': 'host',
  'invalid-port': 'port',
};

interface Option {
  readonly target: string;
  readonly detail: string | null;
  readonly typed: boolean;
}

function entryDetail(entry: SshHostEntry): string | null {
  const host = entry.hostName ?? null;
  if (host === null && entry.user === undefined && entry.port === undefined) return null;
  return `${entry.user !== undefined ? `${entry.user}@` : ''}${host ?? entry.alias}${entry.port !== undefined ? `:${entry.port}` : ''}`;
}

function matches(entry: SshHostEntry, query: string): boolean {
  const q = query.toLowerCase();
  return [entry.alias, entry.hostName ?? '', entry.user ?? ''].some((v) =>
    v.toLowerCase().includes(q),
  );
}

export function AddSshDialog(): React.JSX.Element | null {
  const open = useSsh((state) => state.dialogOpen);
  return open ? <Dialog /> : null;
}

type FolderCheck =
  | { readonly kind: 'idle' }
  | { readonly kind: 'checking' }
  | { readonly kind: 'ok' }
  | { readonly kind: 'missing' }
  | { readonly kind: 'file' }
  | { readonly kind: 'relative' }
  | { readonly kind: 'failed'; readonly message: string };

function Dialog(): React.JSX.Element {
  const t = useT();
  const titleId = useId();
  const listId = useId();
  const folderHintId = useId();
  const localUser = basename(useAppInfo().userHome);
  const dialogRef = useRef<HTMLDivElement>(null);
  const hostInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);

  const [hosts, setHosts] = useState<SshHostList | null>(null);
  const [hostsError, setHostsError] = useState<string | null>(null);
  // What was typed while the dialog was loading goes into the host field (QA Q2).
  const [query, setQuery] = useState(() => claimTypeahead()?.text ?? '');
  const [highlight, setHighlight] = useState(0);
  const [target, setTarget] = useState<string | null>(null);
  const [requested, setRequested] = useState<ConnectionStatus | null>(null);
  const live = useConnection(target ?? undefined);
  const [folder, setFolder] = useState('');
  const [home, setHome] = useState<string | null>(null);
  const [browsing, setBrowsing] = useState(false);
  const [browsePath, setBrowsePath] = useState('/');

  // Restore focus to where it was when the dialog closes.
  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    hostInput.current?.focus();
    return () => previous?.focus();
  }, []);

  // Escape closes the dialog wherever focus is (buttons come and go while connecting).
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      closeAddSshDialog();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
    };
  }, []);

  useEffect(() => {
    call(bridge.ssh.listHosts()).then(setHosts, (error: unknown) => {
      setHostsError(userMessage(error));
    });
  }, []);

  // Connects (without prompts) when a host is chosen or the user retries; stale answers are ignored.
  const attemptRef = useRef(0);
  const startConnect = (chosen: string): void => {
    attemptRef.current += 1;
    const attemptId = attemptRef.current;
    setRequested({ target: chosen, state: 'connecting' });
    call(bridge.ssh.connect(chosen)).then(
      (result) => {
        setConnectionStatus(result);
        if (attemptRef.current === attemptId) setRequested(result);
      },
      (error: unknown) => {
        if (attemptRef.current === attemptId)
          setRequested({
            target: chosen,
            state: 'disconnected',
            problem: 'other',
            message: userMessage(error),
          });
      },
    );
  };

  // The dialog's own attempt decides while it runs; afterwards live updates (e.g. a terminal elsewhere) win.
  const status: ConnectionStatus | null =
    requested?.state === 'connecting' ? requested : live?.state === 'connected' ? live : requested;
  const connected = status?.state === 'connected';

  // A prefill that lands while the user is in the (empty) field is selected, so whatever they type
  // or paste next replaces it instead of being appended to it.
  const prefilled = useRef(false);
  useLayoutEffect(() => {
    if (!prefilled.current) return;
    prefilled.current = false;
    const input = folderInput.current;
    if (input && document.activeElement === input) input.select();
  }, [folder]);

  // Once connected: default to the remote home folder.
  useEffect(() => {
    if (!connected || target === null) return undefined;
    let cancelled = false;
    call(bridge.ssh.home(target)).then(
      (path) => {
        if (cancelled) return;
        setHome(path);
        setFolder((current) => {
          if (current !== '') return current;
          prefilled.current = true;
          return path;
        });
      },
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, [connected, target]);

  // Validate the folder (debounced, only while connected); the answer is kept per folder.
  const [checked, setChecked] = useState<{
    readonly folder: string;
    readonly check: FolderCheck;
  } | null>(null);
  const wantsCheck = connected && target !== null && folder.startsWith('/');
  useEffect(() => {
    if (!wantsCheck) return undefined;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      call(bridge.ssh.inspect(target, normalizeFolder(folder))).then(
        (kind) => {
          if (cancelled) return;
          setChecked({
            folder,
            check:
              kind === 'directory'
                ? { kind: 'ok' }
                : kind === 'file'
                  ? { kind: 'file' }
                  : { kind: 'missing' },
          });
        },
        (error: unknown) => {
          if (!cancelled)
            setChecked({ folder, check: { kind: 'failed', message: userMessage(error) } });
        },
      );
    }, VALIDATE_DELAY_MS);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [wantsCheck, folder, target]);
  const check: FolderCheck =
    folder === ''
      ? { kind: 'idle' }
      : !folder.startsWith('/')
        ? { kind: 'relative' }
        : !wantsCheck
          ? { kind: 'idle' }
          : checked?.folder === folder
            ? checked.check
            : { kind: 'checking' };

  const options = useMemo((): Option[] => {
    const list = (hosts?.hosts ?? []).filter((entry) => matches(entry, query.trim()));
    const out: Option[] = list.map((entry) => ({
      target: entry.alias,
      detail: entryDetail(entry),
      typed: false,
    }));
    const parsed = parseTarget(query);
    if (parsed.ok) {
      const typed = formatTarget(parsed.target);
      // Matching config aliases come first; the typed destination is the last resort.
      if (!out.some((o) => o.target === typed))
        out.push({ target: typed, detail: null, typed: true });
    }
    return out;
  }, [hosts, query]);

  const parsedQuery = parseTarget(query);
  const queryError =
    query.trim() !== '' && !parsedQuery.ok && options.length === 0 ? parsedQuery.error : null;

  const choose = (option: Option | undefined): void => {
    if (!option) return;
    setTarget(option.target);
    startConnect(option.target);
    setFolder('');
    setHome(null);
    setBrowsing(false);
    window.requestAnimationFrame(() => folderInput.current?.focus());
  };

  const reset = (): void => {
    attemptRef.current += 1;
    setTarget(null);
    setRequested(null);
    setFolder('');
    setHome(null);
    setBrowsing(false);
    window.requestAnimationFrame(() => hostInput.current?.focus());
  };

  const userForExample = (): string => {
    if (target === null) return localUser;
    const parsed = parseTarget(target);
    const configUser = hosts?.hosts.find((h) => h.alias === target)?.user;
    return (parsed.ok ? parsed.target.user : undefined) ?? configUser ?? localUser;
  };

  const interactive =
    status !== null && status.state !== 'connected' && status.state !== 'connecting';
  const canSignIn =
    interactive &&
    (isInteractiveProblem(status.problem) ||
      status.problem === 'other' ||
      status.problem === undefined);
  const folderValid = connected
    ? check.kind === 'ok'
    : folder.startsWith('/') && !folder.includes('\0');

  const submit = (): void => {
    if (target === null) return;
    const checked = connected && check.kind === 'ok';
    if (!checked && !(canSignIn && folderValid)) return;
    // Declining the confirmation for the remote "/" leaves the dialog open to pick another folder.
    addSshWorkspace(target, normalizeFolder(folder), checked ? home : null).then(
      (added) => {
        if (added) closeAddSshDialog();
      },
      (error: unknown) => {
        reportError('notices.openFailed', { target, message: userMessage(error) }, error);
      },
    );
  };

  return (
    <div
      className="ssh-modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) closeAddSshDialog();
      }}
    >
      <div
        ref={dialogRef}
        className="ssh-modal ssh-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onKeyDown={(event) => {
          if (event.key === 'Tab') {
            trapFocus(event, dialogRef.current);
          }
        }}
      >
        <header className="ssh-modal__header">
          <Icon name="server" size={16} className="ssh-modal__icon" />
          <h2 id={titleId} className="ssh-modal__title">
            {t('ssh.dialog.title')}
          </h2>
          <IconButton
            size="sm"
            icon="close"
            label={t('ssh.dialog.close')}
            onClick={closeAddSshDialog}
          />
        </header>

        <div className="ssh-modal__body">
          {target === null ? (
            <div className="ssh-dialog__section">
              <label className="ssh-label" htmlFor={`${listId}-input`}>
                {t('ssh.dialog.hostLabel')}
              </label>
              <input
                id={`${listId}-input`}
                ref={hostInput}
                className="ssh-field"
                role="combobox"
                aria-expanded="true"
                aria-controls={listId}
                aria-autocomplete="list"
                aria-activedescendant={options[highlight] ? `${listId}-${highlight}` : undefined}
                autoComplete="off"
                spellCheck={false}
                placeholder={t('ssh.dialog.hostPlaceholder')}
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setHighlight(0);
                }}
                onKeyDown={(event) => {
                  if (event.key === 'ArrowDown') {
                    event.preventDefault();
                    setHighlight((h) => Math.min(h + 1, Math.max(0, options.length - 1)));
                  } else if (event.key === 'ArrowUp') {
                    event.preventDefault();
                    setHighlight((h) => Math.max(0, h - 1));
                  } else if (event.key === 'Enter') {
                    event.preventDefault();
                    choose(options[highlight]);
                  }
                }}
              />
              {queryError !== null && (
                <p className="ssh-message ssh-message--error" role="alert">
                  {t(`ssh.dialog.invalid.${TARGET_ERRORS[queryError]}`)}
                </p>
              )}
              {hosts && hosts.hosts.length > 0 && (
                <p className="ssh-dialog__source">
                  {t('ssh.dialog.hostsFrom', { file: hosts.configFile })}
                </p>
              )}
              <ul
                id={listId}
                className="ssh-dialog__hosts"
                role="listbox"
                aria-label={t('ssh.dialog.hostLabel')}
              >
                {options.map((option, index) => (
                  <li
                    key={`${option.typed ? 'typed' : 'alias'}:${option.target}`}
                    id={`${listId}-${index}`}
                    role="option"
                    aria-selected={index === highlight}
                    className={`ssh-dialog__host${index === highlight ? ' ssh-dialog__host--active' : ''}`}
                    data-target={option.target}
                    onMouseMove={() => {
                      setHighlight(index);
                    }}
                    onMouseDown={(event) => {
                      event.preventDefault();
                      choose(option);
                    }}
                  >
                    <Icon
                      name={option.typed ? 'arrowRight' : 'server'}
                      size={14}
                      className="ssh-dialog__host-icon"
                    />
                    <span className="ssh-dialog__host-name">
                      {option.typed
                        ? t('ssh.dialog.useTyped', { text: option.target })
                        : option.target}
                    </span>
                    {option.detail !== null && (
                      <span className="ssh-dialog__host-detail">{option.detail}</span>
                    )}
                  </li>
                ))}
              </ul>
              {hosts && hosts.hosts.length === 0 && query.trim() === '' && (
                <p className="ssh-dialog__empty">
                  {t('ssh.dialog.noHosts', { file: hosts.configFile })}
                </p>
              )}
              {hosts && hosts.hosts.length > 0 && options.length === 0 && queryError === null && (
                <p className="ssh-dialog__empty">{t('ssh.dialog.noMatches')}</p>
              )}
              {hostsError !== null && (
                <p className="ssh-message ssh-message--error" role="alert">
                  {hostsError}
                </p>
              )}
            </div>
          ) : (
            <>
              <div className="ssh-dialog__chosen">
                <Icon name="server" size={14} />
                <span className="ssh-dialog__chosen-name">{target}</span>
                <ConnectionLine status={status} target={target} />
                <Button variant="ghost" onClick={reset}>
                  {t('ssh.dialog.change')}
                </Button>
              </div>
              {status?.problem !== undefined && status.state !== 'connected' && (
                <ProblemNotice status={status} target={target} />
              )}
              {(connected || status === null || status.state === 'connecting' || canSignIn) && (
                <div className="ssh-dialog__section">
                  <label className="ssh-label" htmlFor={`${folderHintId}-input`}>
                    {t('ssh.dialog.folderLabel')}
                  </label>
                  <div className="ssh-dialog__folder-row">
                    <input
                      id={`${folderHintId}-input`}
                      ref={folderInput}
                      className="ssh-field ssh-field--mono"
                      aria-describedby={folderHintId}
                      autoComplete="off"
                      spellCheck={false}
                      value={folder}
                      placeholder={connected ? (home ?? '') : `/home/${userForExample()}`}
                      onChange={(event) => {
                        setFolder(event.target.value);
                      }}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') {
                          event.preventDefault();
                          submit();
                        }
                      }}
                    />
                    {connected && (
                      <Button
                        aria-expanded={browsing}
                        onClick={() => {
                          setBrowsePath(
                            check.kind === 'ok' ? normalizeFolder(folder) : (home ?? '/'),
                          );
                          setBrowsing((value) => !value);
                        }}
                      >
                        {browsing ? t('ssh.dialog.hideBrowser') : t('ssh.dialog.browse')}
                      </Button>
                    )}
                  </div>
                  <FolderMessage
                    id={folderHintId}
                    check={check}
                    connected={connected}
                    target={target}
                    example={`/home/${userForExample()}`}
                  />
                  {connected && browsing && (
                    <FolderBrowser
                      target={target}
                      path={browsePath}
                      onPick={(path) => {
                        setBrowsePath(path);
                        setFolder(path);
                      }}
                    />
                  )}
                </div>
              )}
            </>
          )}
        </div>

        <footer className="ssh-modal__footer">
          <Button onClick={closeAddSshDialog}>{t('ssh.dialog.cancel')}</Button>
          {target !== null &&
            status !== null &&
            status.state !== 'connected' &&
            status.state !== 'connecting' && (
              <Button
                variant={canSignIn ? 'secondary' : 'primary'}
                icon="restart"
                onClick={() => {
                  startConnect(target);
                }}
              >
                {t('ssh.dialog.retry')}
              </Button>
            )}
          {target !== null && canSignIn && (
            <Button variant="primary" icon="terminal" disabled={!folderValid} onClick={submit}>
              {t('ssh.dialog.signIn')}
            </Button>
          )}
          {target !== null && (connected || status?.state === 'connecting') && (
            <Button variant="primary" disabled={!connected || check.kind !== 'ok'} onClick={submit}>
              {t('ssh.dialog.add')}
            </Button>
          )}
        </footer>
      </div>
    </div>
  );
}

/** The typed folder as a canonical remote path ("/srv//app/" → "/srv/app"). */
function normalizeFolder(path: string): string {
  return normalizePath(path.trim());
}

function trapFocus(event: React.KeyboardEvent, root: HTMLElement | null): void {
  if (!root) return;
  const focusable = [
    ...root.querySelectorAll<HTMLElement>('button:not([disabled]), input, [tabindex="0"]'),
  ];
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  if (!first || !last) return;
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
}

function ConnectionLine({
  status,
  target,
}: {
  readonly status: ConnectionStatus | null;
  readonly target: string;
}): React.JSX.Element {
  const t = useT();
  const state = status?.state ?? 'connecting';
  return (
    <span className={`ssh-dialog__state ssh-state--${state}`} role="status" data-state={state}>
      {state === 'connecting' && <span className="ssh-spinner" aria-hidden="true" />}
      {state === 'connected' && <Icon name="check" size={12} />}
      {state === 'connecting'
        ? t('ssh.dialog.connecting', { host: target })
        : state === 'connected'
          ? t('ssh.dialog.connected', { host: target })
          : t(state === 'needs-auth' ? 'ssh.states.needsAuth' : `ssh.states.${state}`)}
    </span>
  );
}

function FolderMessage({
  id,
  check,
  connected,
  target,
  example,
}: {
  readonly id: string;
  readonly check: FolderCheck;
  readonly connected: boolean;
  readonly target: string;
  readonly example: string;
}): React.JSX.Element {
  const t = useT();
  if (check.kind === 'relative')
    return (
      <p id={id} className="ssh-message ssh-message--error">
        {t('ssh.dialog.folderRelative')}
      </p>
    );
  if (!connected)
    return (
      <p id={id} className="ssh-message">
        {t('ssh.dialog.folderHintSignIn', { example })}
      </p>
    );
  switch (check.kind) {
    case 'checking':
      return (
        <p id={id} className="ssh-message">
          {t('ssh.dialog.folderChecking')}
        </p>
      );
    case 'ok':
      return (
        <p id={id} className="ssh-message ssh-message--ok">
          {t('ssh.dialog.folderOk')}
        </p>
      );
    case 'missing':
      return (
        <p id={id} className="ssh-message ssh-message--error">
          {t('ssh.dialog.folderMissing', { host: target })}
        </p>
      );
    case 'file':
      return (
        <p id={id} className="ssh-message ssh-message--error">
          {t('ssh.dialog.folderIsFile')}
        </p>
      );
    case 'failed':
      return (
        <p id={id} className="ssh-message ssh-message--error">
          {t('ssh.dialog.folderCheckFailed', { message: check.message })}
        </p>
      );
    case 'idle':
      return <p id={id} className="ssh-message" />;
  }
}

type FolderList =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ok'; readonly folders: readonly RemoteFolder[] }
  | { readonly kind: 'failed'; readonly message: string };

function parentOf(path: string): string | null {
  if (path === '/') return null;
  const parent = path.replace(/\/+$/, '').slice(0, path.replace(/\/+$/, '').lastIndexOf('/'));
  return parent === '' ? '/' : parent;
}

function FolderBrowser({
  target,
  path,
  onPick,
}: {
  readonly target: string;
  readonly path: string;
  readonly onPick: (path: string) => void;
}): React.JSX.Element {
  const t = useT();
  const [loaded, setLoaded] = useState<{ readonly path: string; readonly list: FolderList } | null>(
    null,
  );
  useEffect(() => {
    let cancelled = false;
    call(bridge.ssh.folders(target, path)).then(
      (folders) => {
        if (!cancelled) setLoaded({ path, list: { kind: 'ok', folders } });
      },
      (error: unknown) => {
        if (!cancelled) setLoaded({ path, list: { kind: 'failed', message: userMessage(error) } });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [target, path]);
  const list: FolderList = loaded?.path === path ? loaded.list : { kind: 'loading' };
  const parent = parentOf(path);
  return (
    <div className="ssh-folders" aria-label={t('ssh.dialog.foldersLabel', { path })} role="group">
      <div className="ssh-folders__path">
        <IconButton
          size="sm"
          icon="arrowUp"
          label={t('ssh.dialog.up')}
          disabled={parent === null}
          onClick={() => {
            if (parent !== null) onPick(parent);
          }}
        />
        <span className="ssh-folders__current">{path}</span>
      </div>
      {list.kind === 'loading' && (
        <p className="ssh-folders__note">{t('ssh.dialog.loadingFolders')}</p>
      )}
      {list.kind === 'failed' && (
        <p className="ssh-folders__note ssh-message--error">
          {t('ssh.dialog.foldersFailed', { message: list.message })}
        </p>
      )}
      {list.kind === 'ok' && list.folders.length === 0 && (
        <p className="ssh-folders__note">{t('ssh.dialog.noFolders')}</p>
      )}
      {list.kind === 'ok' && list.folders.length > 0 && (
        <ul className="ssh-folders__list">
          {list.folders.map((entry) => (
            <li key={entry.path}>
              <button
                type="button"
                className={`ssh-folders__item${entry.hidden ? ' ssh-folders__item--hidden' : ''}`}
                onClick={() => {
                  onPick(entry.path);
                }}
              >
                <Icon name="folder" size={14} />
                <span>{entry.name}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
