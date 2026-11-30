import { useEffect, useRef, useSyncExternalStore } from 'react';
import { formatKeybinding } from '@shared/commands/keybinding';
import { IconButton } from '../../components/Button';
import { keybindingFor } from '../../commands/registry';
import { useT } from '../../i18n';
import { closeFind, updateFind, useUi, type FindState } from '../../store/ui';
import type { TerminalController } from './controller';
import { findColors, runFind } from './find';

export interface FindBarProps {
  readonly itemId: string;
  readonly controller: TerminalController;
}

const MAX_REPORTED = 1000;

export function FindBar({ itemId, controller }: FindBarProps): React.JSX.Element | null {
  const t = useT();
  const state = useUi((ui) => ui.finds[itemId]);
  const view = useSyncExternalStore(controller.subscribe, controller.getView);
  const inputRef = useRef<HTMLInputElement>(null);
  const focusRequest = state?.focusRequest ?? 0;

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [focusRequest]);

  if (!state) return null;

  const search = (
    patch: Partial<Omit<FindState, 'focusRequest'>>,
    direction: 'next' | 'previous',
    incremental: boolean,
  ): void => {
    const next = { ...state, ...patch };
    updateFind(itemId, patch);
    runFind(controller, next, direction, incremental, findColors());
  };

  const close = (): void => {
    closeFind(itemId);
    controller.closeFind();
  };

  const shortcut = (id: string): string | undefined => {
    const binding = keybindingFor(id);
    return binding ? formatKeybinding(binding) : undefined;
  };

  const result = view.find;
  const status =
    !state.query || result === null
      ? ''
      : result.count === 0
        ? t('terminal.find.noResults')
        : result.count >= MAX_REPORTED
          ? t('terminal.find.tooMany', { index: result.index + 1 })
          : t('terminal.find.results', { index: result.index + 1, count: result.count });

  /** Option toggles show the conventional glyphs ("Aa", "ab", ".*"); their names are localised. */
  const toggle = (
    key: 'caseSensitive' | 'wholeWord' | 'regex',
    label: string,
    glyph: string,
  ): React.JSX.Element => (
    <button
      type="button"
      className="find-bar__toggle"
      aria-pressed={state[key]}
      aria-label={label}
      title={label}
      onClick={() => {
        search({ [key]: !state[key] }, 'next', true);
        inputRef.current?.focus();
      }}
    >
      {glyph}
    </button>
  );

  return (
    <div className="find-bar" role="search" aria-label={t('terminal.find.label')}>
      <input
        ref={inputRef}
        className="find-bar__input"
        type="text"
        spellCheck={false}
        placeholder={t('terminal.find.placeholder')}
        aria-label={t('terminal.find.placeholder')}
        value={state.query}
        onChange={(event) => {
          search({ query: event.target.value }, 'next', true);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            search({}, event.shiftKey ? 'previous' : 'next', false);
          } else if (event.key === 'Escape') {
            event.preventDefault();
            close();
          }
        }}
      />
      {toggle('caseSensitive', t('terminal.find.caseSensitive'), 'Aa')}
      {toggle('wholeWord', t('terminal.find.wholeWord'), 'ab')}
      {toggle('regex', t('terminal.find.regex'), '.*')}
      <span className="find-bar__status" aria-live="polite">
        {status}
      </span>
      <IconButton
        size="sm"
        icon="arrowUp"
        label={t('terminal.find.previous')}
        {...(shortcut('edit.findPrevious') ? { shortcut: shortcut('edit.findPrevious') } : {})}
        onClick={() => {
          search({}, 'previous', false);
        }}
      />
      <IconButton
        size="sm"
        icon="arrowDown"
        label={t('terminal.find.next')}
        {...(shortcut('edit.findNext') ? { shortcut: shortcut('edit.findNext') } : {})}
        onClick={() => {
          search({}, 'next', false);
        }}
      />
      <IconButton size="sm" icon="close" label={t('terminal.find.close')} onClick={close} />
    </div>
  );
}
