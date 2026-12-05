/**
 * Keyboard shortcuts editor: every command with its shortcuts, search, recording a new shortcut,
 * conflict detection with resolution, reset one / reset all. Writes `keybindings` overrides.
 */
import { useMemo, useState } from 'react';
import { commandDescriptors, effectiveKeybindings, type CommandDescriptor } from '@shared/commands';
import {
  bindingFromEvent,
  conflictsFor,
  findConflicts,
  keybindingText,
  needsModifier,
  withBindings,
} from '@shared/commands/editing';
import { formatKeybinding, keybindingId, type Keybinding } from '@shared/commands/keybinding';
import type { MessageKey, Translate } from '@shared/i18n';
import { savedCommandDescriptor, type SavedCommand } from '@shared/savedCommands/model';
import { Button, IconButton } from '../../components/Button';
import { Icon } from '../../components/Icon';
import { useT } from '../../i18n';
import { bridge, call } from '../../ipc';
import { useSettings } from '../../store/settings';
import { fold } from '../../components/palette/fuzzy';
import { humanize, optionalMessage } from './labels';
import { resetSetting, writeSetting } from './write';

/** Every command, saved commands (SPEC §4.2) included — in every scope. */
const visibleCommands = (saved: readonly SavedCommand[]): CommandDescriptor[] => [
  ...commandDescriptors.filter((command) => !(command.devOnly && import.meta.env.PROD)),
  ...saved.map(savedCommandDescriptor),
];

function categoryOf(t: Translate, id: string): string {
  const prefix = id.split('.')[0] ?? id;
  return (
    optionalMessage(t, `settings.keybindingsPanel.categories.${prefix}` as MessageKey) ??
    humanize(prefix)
  );
}

const title = (t: Translate, command: CommandDescriptor): string =>
  t(command.titleKey, command.titleParams);

interface Recording {
  readonly commandId: string;
  /** Index of the binding being replaced; -1 adds a binding. */
  readonly index: number;
  readonly captured: Keybinding | null;
  readonly problem: 'modifier' | null;
  readonly conflicts: readonly string[];
}

function Keycap({ binding }: { readonly binding: Keybinding }): React.JSX.Element {
  return <kbd className="keycap">{formatKeybinding(binding)}</kbd>;
}

export function KeybindingsPanel(): React.JSX.Element {
  const t = useT();
  const overrides = useSettings((state) => state.values.keybindings);
  const [query, setQuery] = useState('');
  const [recording, setRecording] = useState<Recording | null>(null);
  const saved = useSettings((state) => state.values.savedCommands);
  const commands = useMemo(() => visibleCommands(saved), [saved]);
  const effective = useMemo(() => effectiveKeybindings(overrides, commands), [overrides, commands]);
  const conflicts = useMemo(() => findConflicts(commands, effective), [commands, effective]);
  const conflictCount = conflicts.size;

  const textsOf = (id: string): string[] => (effective.get(id) ?? []).map(keybindingText);
  const commandById = (id: string): CommandDescriptor | undefined =>
    commands.find((command) => command.id === id);

  const save = (next: Record<string, string | string[] | null>): void => {
    void writeSetting('keybindings', next);
  };

  const apply = (rec: Recording, binding: Keybinding, removeFromOthers: boolean): void => {
    const command = commandById(rec.commandId);
    if (!command) return;
    const texts = textsOf(command.id);
    const text = keybindingText(binding);
    const nextTexts =
      rec.index < 0
        ? [...texts, text]
        : texts.map((existing, i) => (i === rec.index ? text : existing));
    // Keep each shortcut once per command.
    const unique = nextTexts.filter((value, i) => nextTexts.indexOf(value) === i);
    let next = withBindings(overrides, command, unique);
    if (removeFromOthers) {
      for (const otherId of rec.conflicts) {
        const other = commandById(otherId);
        if (!other) continue;
        const remaining = textsOf(otherId).filter(
          (existing) => keybindingText(binding) !== existing,
        );
        next = withBindings(next, other, remaining);
      }
    }
    save(next);
    setRecording(null);
  };

  const remove = (command: CommandDescriptor, index: number): void => {
    save(
      withBindings(
        overrides,
        command,
        textsOf(command.id).filter((_, i) => i !== index),
      ),
    );
  };

  const onRecordKey = (event: React.KeyboardEvent, rec: Recording): void => {
    event.preventDefault();
    event.stopPropagation();
    const plain = !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey;
    if (event.key === 'Escape' && plain) {
      setRecording(null);
      return;
    }
    if (rec.conflicts.length > 0) return;
    const binding = bindingFromEvent(event);
    if (!binding) return;
    if (needsModifier(binding)) {
      setRecording({ ...rec, captured: binding, problem: 'modifier' });
      return;
    }
    const clashes = conflictsFor(rec.commandId, binding, commands, effective);
    if (clashes.length > 0) {
      setRecording({ ...rec, captured: binding, problem: null, conflicts: clashes });
      return;
    }
    apply(rec, binding, false);
  };

  const terms = fold(query).trim().split(/\s+/).filter(Boolean);
  const rows = commands.filter((command) => {
    if (terms.length === 0) return true;
    const haystack = fold(
      [
        title(t, command),
        command.id,
        categoryOf(t, command.id),
        ...(effective.get(command.id) ?? []).flatMap((binding) => [
          formatKeybinding(binding),
          keybindingText(binding),
        ]),
      ].join(' '),
    );
    return terms.every((term) => haystack.includes(term));
  });
  const categories = [...new Set(rows.map((command) => categoryOf(t, command.id)))];

  return (
    <div className="keybindings">
      <div className="keybindings__toolbar">
        <span className="keybindings__search">
          <Icon name="search" size={14} />
          <input
            type="search"
            className="keybindings__search-input"
            placeholder={t('settings.keybindingsPanel.search')}
            aria-label={t('settings.keybindingsPanel.search')}
            value={query}
            spellCheck={false}
            onChange={(event) => {
              setQuery(event.target.value);
            }}
          />
        </span>
        {conflictCount > 0 && (
          <span className="keybindings__conflicts" role="status">
            <Icon name="warning" size={13} />
            {t('settings.keybindingsPanel.conflictCount', { count: conflictCount })}
          </span>
        )}
        <Button
          variant="ghost"
          icon="restart"
          disabled={Object.keys(overrides).length === 0}
          onClick={() => {
            void (async () => {
              if (await call(bridge.dialogs.confirm({ kind: 'resetKeybindings' })))
                await resetSetting('keybindings');
            })();
          }}
        >
          {t('settings.keybindingsPanel.resetAll')}
        </Button>
      </div>
      {rows.length === 0 && (
        <p className="keybindings__empty" role="status">
          {t('settings.keybindingsPanel.noResults', { query: query.trim() })}
        </p>
      )}
      {categories.map((category) => (
        <div className="settings-group" key={category} role="group" aria-label={category}>
          <h3 className="settings-group__title">{category}</h3>
          <div className="settings-card">
            {rows
              .filter((command) => categoryOf(t, command.id) === category)
              .map((command) => {
                const bindings = effective.get(command.id) ?? [];
                const name = title(t, command);
                const customised = Object.hasOwn(overrides, command.id);
                const rec = recording?.commandId === command.id ? recording : null;
                const conflicting = bindings.some((binding) =>
                  conflicts.get(keybindingId(binding))?.includes(command.id),
                );
                return (
                  <div
                    className={`keybinding-row${conflicting ? ' keybinding-row--conflict' : ''}`}
                    key={command.id}
                    data-command={command.id}
                  >
                    <span className="keybinding-row__title">
                      {name}
                      {customised && (
                        <span className="keybinding-row__tag">
                          {t('settings.keybindingsPanel.customised')}
                        </span>
                      )}
                      {conflicting && (
                        <Icon name="warning" size={12} className="keybinding-row__warning" />
                      )}
                    </span>
                    <span className="keybinding-row__bindings">
                      {bindings.length === 0 && !rec && (
                        <span className="keybinding-row__none">
                          {t('settings.keybindingsPanel.unbound')}
                        </span>
                      )}
                      {bindings.map((binding, index) =>
                        rec?.index === index ? null : (
                          <span className="keybinding-row__binding" key={keybindingId(binding)}>
                            <button
                              type="button"
                              className="keybinding-row__keys"
                              aria-label={t('settings.keybindingsPanel.record', { command: name })}
                              onClick={() => {
                                setRecording({
                                  commandId: command.id,
                                  index,
                                  captured: null,
                                  problem: null,
                                  conflicts: [],
                                });
                              }}
                            >
                              <Keycap binding={binding} />
                            </button>
                            <IconButton
                              size="sm"
                              icon="close"
                              className="keybinding-row__remove"
                              label={t('settings.keybindingsPanel.remove', {
                                shortcut: formatKeybinding(binding),
                                command: name,
                              })}
                              onClick={() => {
                                remove(command, index);
                              }}
                            />
                          </span>
                        ),
                      )}
                      {rec && (
                        <span
                          className="keybinding-recorder"
                          data-keyboard-capture
                          tabIndex={0}
                          role="textbox"
                          aria-label={t('settings.keybindingsPanel.recording')}
                          ref={(element) => {
                            if (
                              element &&
                              document.activeElement !== element &&
                              rec.conflicts.length === 0
                            )
                              element.focus();
                          }}
                          onKeyDown={(event) => {
                            onRecordKey(event, rec);
                          }}
                          onBlur={(event) => {
                            if (
                              rec.conflicts.length === 0 &&
                              !event.currentTarget.parentElement?.contains(event.relatedTarget)
                            )
                              setRecording(null);
                          }}
                        >
                          {rec.captured ? (
                            <Keycap binding={rec.captured} />
                          ) : (
                            t('settings.keybindingsPanel.recording')
                          )}
                        </span>
                      )}
                      {!rec && (
                        <IconButton
                          size="sm"
                          icon="plus"
                          className="keybinding-row__add"
                          label={t('settings.keybindingsPanel.add', { command: name })}
                          onClick={() => {
                            setRecording({
                              commandId: command.id,
                              index: -1,
                              captured: null,
                              problem: null,
                              conflicts: [],
                            });
                          }}
                        />
                      )}
                      <IconButton
                        size="sm"
                        icon="restart"
                        className={`keybinding-row__reset${customised ? '' : ' keybinding-row__reset--hidden'}`}
                        label={t('settings.keybindingsPanel.resetOne', { command: name })}
                        tabIndex={customised ? 0 : -1}
                        aria-hidden={customised ? undefined : true}
                        onClick={() => {
                          save(withBindings(overrides, command, command.keybindings));
                        }}
                      />
                    </span>
                    {rec?.problem === 'modifier' && (
                      <span className="keybinding-row__message" role="alert">
                        {t('settings.keybindingsPanel.needsModifier')}
                      </span>
                    )}
                    {rec && rec.captured && rec.conflicts.length > 0 && (
                      <span
                        className="keybinding-row__message keybinding-row__message--conflict"
                        role="alert"
                      >
                        <span>
                          {t('settings.keybindingsPanel.conflict', {
                            shortcut: formatKeybinding(rec.captured),
                            command: rec.conflicts
                              .map((id) => {
                                const other = commandById(id);
                                return other ? title(t, other) : id;
                              })
                              .join(', '),
                          })}
                        </span>
                        <span className="keybinding-row__actions">
                          <Button
                            variant="primary"
                            onClick={() => {
                              if (rec.captured) apply(rec, rec.captured, true);
                            }}
                          >
                            {t('settings.keybindingsPanel.replace')}
                          </Button>
                          <Button
                            onClick={() => {
                              if (rec.captured) apply(rec, rec.captured, false);
                            }}
                          >
                            {t('settings.keybindingsPanel.keepBoth')}
                          </Button>
                          <Button
                            variant="ghost"
                            onClick={() => {
                              setRecording(null);
                            }}
                          >
                            {t('settings.keybindingsPanel.cancel')}
                          </Button>
                        </span>
                      </span>
                    )}
                  </div>
                );
              })}
          </div>
        </div>
      ))}
    </div>
  );
}
