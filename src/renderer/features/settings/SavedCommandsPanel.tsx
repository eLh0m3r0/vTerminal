/**
 * Settings › Saved Commands (SPEC §4.2): the list of saved commands with Run, Edit and reorder;
 * an editor for a new or existing one (name, command, where it runs, start folder, scope,
 * shortcut) that validates before saving. Writes `savedCommands`, and the command's shortcut to
 * `keybindings` under `savedCommands.run.<id>` (so the keybindings editor shows it too).
 */
import { useEffect, useId, useMemo, useState } from 'react';
import { commandDescriptors, effectiveKeybindings } from '@shared/commands';
import {
  bindingFromEvent,
  conflictsFor,
  keybindingText,
  needsModifier,
  withBindings,
} from '@shared/commands/editing';
import { formatKeybinding, type Keybinding } from '@shared/commands/keybinding';
import type { Translate } from '@shared/i18n';
import {
  MAX_COMMAND_LENGTH,
  sameScope,
  savedCommandCommandId,
  savedCommandDescriptor,
  scopeOf,
  type SavedCommand,
  type SavedCommandFolder,
  type SavedCommandScope,
  type SavedCommandTarget,
} from '@shared/savedCommands/model';
import { normalizeSavedCommand, savedCommandProblems } from '@shared/savedCommands/plan';
import { Button, IconButton } from '../../components/Button';
import { Icon } from '../../components/Icon';
import { useT } from '../../i18n';
import { useSettings } from '../../store/settings';
import { closeSettings } from '../../store/ui';
import { newId, useWorkspaces } from '../../store/workspace';
import { runMainCommand } from '../../workbench/actions';
import { useSavedCommandsUi } from '../savedCommands';
import { runSavedCommand } from '../savedCommands/run';
import { Segmented, Select } from './controls';
import { writeSetting } from './write';

type Editing = { readonly id: string; readonly isNew: boolean } | null;

function summary(t: Translate, command: SavedCommand): string {
  const target = command.target ?? 'tab';
  const parts = [t(`settings.savedCommands.summary.${target}`)];
  if (target !== 'active') {
    const folder = command.folder ?? 'home';
    parts.push(
      folder === 'path'
        ? (command.path ?? '')
        : t(`settings.savedCommands.summary.${folder === 'home' ? 'home' : 'workspace'}`),
    );
  }
  parts.push(command.scope ? command.scope.root : t('settings.savedCommands.summary.everywhere'));
  return parts.join(' · ');
}

export function SavedCommandsPanel(): React.JSX.Element {
  const t = useT();
  const list = useSettings((state) => state.values.savedCommands);
  const keybindings = useSettings((state) => state.values.keybindings);
  const invalid = useSettings((state) => state.invalidKeys.includes('savedCommands'));
  const pending = useSavedCommandsUi((state) => state.pending);
  const [editing, setEditing] = useState<Editing>(null);
  const [prefill, setPrefill] = useState('');
  const [taken, setTaken] = useState<typeof pending>(null);
  // Save Command… (palette, the + menu): a new command, with the terminal's selection as text.
  if (pending !== null && pending !== taken) {
    setTaken(pending);
    setEditing({ id: newId(), isNew: true });
    setPrefill(pending.command);
  }
  useEffect(() => {
    if (pending !== null) useSavedCommandsUi.setState({ pending: null });
  }, [pending]);
  const shortcutOf = (id: string): Keybinding | undefined =>
    effectiveKeybindings(keybindings, [savedCommandDescriptor({ id, name: id, command: id })]).get(
      savedCommandCommandId(id),
    )?.[0];

  const move = (index: number, delta: number): void => {
    const next = [...list];
    const [moved] = next.splice(index, 1);
    if (!moved) return;
    next.splice(index + delta, 0, moved);
    void writeSetting('savedCommands', next);
  };

  if (invalid) {
    return (
      <div className="saved-commands">
        <p className="saved-commands__invalid" role="alert">
          <Icon name="warning" size={14} />
          {t('settings.savedCommands.invalid')}
        </p>
        <Button
          icon="file"
          onClick={() => {
            runMainCommand('app.openSettingsFile');
          }}
        >
          {t('settings.openFile')}
        </Button>
      </div>
    );
  }

  return (
    <div className="saved-commands">
      <p className="saved-commands__intro">{t('settings.savedCommands.intro')}</p>
      <div className="settings-card">
        {list.length === 0 && !editing?.isNew && (
          <p className="settings-card__empty">{t('settings.savedCommands.empty')}</p>
        )}
        {list.map((command, index) =>
          editing?.id === command.id ? (
            <SavedCommandEditor
              key={command.id}
              initial={command}
              isNew={false}
              onDone={() => {
                setEditing(null);
              }}
            />
          ) : (
            <div className="saved-command" key={command.id} data-saved-command={command.id}>
              <div className="saved-command__text">
                <span className="saved-command__name">{command.name}</span>
                <code className="saved-command__command" title={command.command}>
                  {command.command}
                </code>
                <span className="saved-command__meta">{summary(t, command)}</span>
              </div>
              <div className="saved-command__actions">
                {(() => {
                  const binding = shortcutOf(command.id);
                  return binding ? <kbd className="keycap">{formatKeybinding(binding)}</kbd> : null;
                })()}
                <IconButton
                  size="sm"
                  icon="arrowUp"
                  label={t('settings.savedCommands.moveUp', { name: command.name })}
                  disabled={index === 0}
                  onClick={() => {
                    move(index, -1);
                  }}
                />
                <IconButton
                  size="sm"
                  icon="arrowDown"
                  label={t('settings.savedCommands.moveDown', { name: command.name })}
                  disabled={index === list.length - 1}
                  onClick={() => {
                    move(index, 1);
                  }}
                />
                <IconButton
                  size="sm"
                  icon="pencil"
                  className="saved-command__edit"
                  label={t('settings.savedCommands.edit', { name: command.name })}
                  onClick={() => {
                    setEditing({ id: command.id, isNew: false });
                  }}
                />
                <IconButton
                  size="sm"
                  icon="play"
                  className="saved-command__run"
                  label={t('settings.savedCommands.run', { name: command.name })}
                  onClick={() => {
                    // The sheet goes first: the terminal it opens is what the user wants to see.
                    closeSettings();
                    void runSavedCommand(command);
                  }}
                />
              </div>
            </div>
          ),
        )}
        {editing?.isNew && (
          <SavedCommandEditor
            key={editing.id}
            initial={{ id: editing.id, name: '', command: prefill }}
            isNew
            onDone={() => {
              setEditing(null);
            }}
          />
        )}
      </div>
      {!editing?.isNew && (
        <Button
          icon="plus"
          className="saved-commands__add"
          onClick={() => {
            setPrefill('');
            setEditing({ id: newId(), isNew: true });
          }}
        >
          {t('settings.savedCommands.add')}
        </Button>
      )}
    </div>
  );
}

interface EditorProps {
  readonly initial: SavedCommand;
  readonly isNew: boolean;
  readonly onDone: () => void;
}

function SavedCommandEditor({ initial, isNew, onDone }: EditorProps): React.JSX.Element {
  const t = useT();
  const ids = {
    name: useId(),
    command: useId(),
    target: useId(),
    folder: useId(),
    scope: useId(),
    shortcut: useId(),
    path: useId(),
  };
  const list = useSettings((state) => state.values.savedCommands);
  const keybindings = useSettings((state) => state.values.keybindings);
  const workspaces = useWorkspaces((state) => state.workspaces);
  const [draft, setDraft] = useState<SavedCommand>(initial);
  const [showProblems, setShowProblems] = useState(false);
  const commandId = savedCommandCommandId(initial.id);
  const allCommands = useMemo(
    () => [
      ...commandDescriptors,
      ...list.filter((c) => c.id !== initial.id).map(savedCommandDescriptor),
      savedCommandDescriptor(initial.name ? initial : { ...initial, name: initial.id }),
    ],
    [list, initial],
  );
  const effective = useMemo(
    () => effectiveKeybindings(keybindings, allCommands),
    [keybindings, allCommands],
  );
  const [binding, setBinding] = useState<Keybinding | null>(
    () => effective.get(commandId)?.[0] ?? null,
  );
  const [recording, setRecording] = useState(false);
  const [modifierProblem, setModifierProblem] = useState(false);

  const problems = savedCommandProblems(draft);
  const target: SavedCommandTarget = draft.target ?? 'tab';
  const folder: SavedCommandFolder = draft.folder ?? 'home';
  const conflicts = binding
    ? conflictsFor(commandId, binding, allCommands, effective).map((id) => {
        const other = allCommands.find((command) => command.id === id);
        return other ? t(other.titleKey, other.titleParams) : id;
      })
    : [];

  // Scopes: every workspace with a folder, plus the stored one when that workspace is not open.
  const scopeOptions: { value: string; label: string; scope: SavedCommandScope | null }[] = [
    { value: 'all', label: t('settings.savedCommands.allWorkspaces'), scope: null },
  ];
  for (const workspace of workspaces) {
    const scope = scopeOf(workspace);
    if (!scope) continue;
    scopeOptions.push({
      value: `ws:${workspace.id}`,
      label: scope.host !== undefined ? `${workspace.name} (${scope.host})` : workspace.name,
      scope,
    });
  }
  const stored = draft.scope;
  if (stored && !scopeOptions.some((option) => option.scope && sameScope(option.scope, stored))) {
    scopeOptions.push({
      value: 'stored',
      label: t('settings.savedCommands.notOpen', {
        path: stored.host !== undefined ? `${stored.host}:${stored.root}` : stored.root,
      }),
      scope: stored,
    });
  }
  const scopeValue = stored
    ? (scopeOptions.find((option) => option.scope && sameScope(option.scope, stored))?.value ??
      'all')
    : 'all';

  const save = async (): Promise<void> => {
    if (Object.keys(problems).length > 0) {
      setShowProblems(true);
      return;
    }
    const next = normalizeSavedCommand(draft);
    const current = useSettings.getState().values;
    const exists = current.savedCommands.some((command) => command.id === next.id);
    const saved = exists
      ? current.savedCommands.map((command) => (command.id === next.id ? next : command))
      : [...current.savedCommands, next];
    if (!(await writeSetting('savedCommands', saved))) return;
    const descriptor = savedCommandDescriptor(next);
    const before = effectiveKeybindings(current.keybindings, [descriptor]).get(commandId)?.[0];
    const changed =
      (before ? keybindingText(before) : null) !== (binding ? keybindingText(binding) : null);
    if (changed)
      await writeSetting(
        'keybindings',
        withBindings(current.keybindings, descriptor, binding ? [keybindingText(binding)] : []),
      );
    onDone();
  };

  const remove = async (): Promise<void> => {
    const current = useSettings.getState().values;
    if (
      !(await writeSetting(
        'savedCommands',
        current.savedCommands.filter((command) => command.id !== initial.id),
      ))
    )
      return;
    if (Object.hasOwn(current.keybindings, commandId)) {
      const { [commandId]: _gone, ...rest } = current.keybindings;
      await writeSetting('keybindings', rest);
    }
    onDone();
  };

  const error = (text: string | null, id: string): React.JSX.Element | null =>
    showProblems && text ? (
      <span className="field-error" id={id} role="alert">
        {text}
      </span>
    ) : null;
  const nameError = problems.name ? t('settings.savedCommands.errors.name') : null;
  const commandError =
    problems.command === 'tooLong'
      ? t('settings.savedCommands.errors.commandTooLong', { max: MAX_COMMAND_LENGTH })
      : problems.command
        ? t('settings.savedCommands.errors.command')
        : null;
  const pathError =
    problems.path === 'notAbsolute'
      ? t('settings.savedCommands.errors.pathNotAbsolute')
      : problems.path
        ? t('settings.savedCommands.errors.path')
        : null;

  return (
    <form
      className="saved-command-editor"
      data-saved-command-editor={isNew ? 'new' : initial.id}
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      {isNew && (
        <h4 className="saved-command-editor__title">{t('settings.savedCommands.newTitle')}</h4>
      )}
      <div className="saved-command-editor__field">
        <label className="setting-row__label" htmlFor={ids.name}>
          {t('settings.savedCommands.name')}
        </label>
        <input
          id={ids.name}
          className="text-field saved-command-editor__input"
          name="name"
          spellCheck={false}
          autoFocus
          placeholder={t('settings.savedCommands.namePlaceholder')}
          value={draft.name}
          aria-invalid={showProblems && nameError ? 'true' : undefined}
          aria-describedby={showProblems && nameError ? `${ids.name}-error` : undefined}
          onChange={(event) => {
            setDraft({ ...draft, name: event.target.value });
          }}
        />
        {error(nameError, `${ids.name}-error`)}
      </div>
      <div className="saved-command-editor__field">
        <label className="setting-row__label" htmlFor={ids.command}>
          {t('settings.savedCommands.command')}
        </label>
        <textarea
          id={ids.command}
          className="text-field text-field--mono json-field saved-command-editor__input"
          name="command"
          rows={3}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          placeholder={t('settings.savedCommands.commandPlaceholder')}
          value={draft.command}
          aria-invalid={showProblems && commandError ? 'true' : undefined}
          aria-describedby={`${ids.command}-hint`}
          onChange={(event) => {
            setDraft({ ...draft, command: event.target.value });
          }}
          onKeyDown={(event) => {
            // ⌘↩ saves from the command field (↩ alone is a line break in the command).
            if (event.key === 'Enter' && event.metaKey) {
              event.preventDefault();
              void save();
            }
          }}
        />
        <span className="setting-row__hint" id={`${ids.command}-hint`}>
          {t('settings.savedCommands.commandHint')}
        </span>
        {error(commandError, `${ids.command}-error`)}
      </div>
      <div className="saved-command-editor__field">
        <span className="setting-row__label" id={ids.target}>
          {t('settings.savedCommands.target')}
        </span>
        <Segmented<SavedCommandTarget>
          labelledBy={ids.target}
          value={target}
          options={(['tab', 'split', 'active'] as const).map((value) => ({
            value,
            label: t(`settings.savedCommands.targets.${value}`),
          }))}
          onChange={(value) => {
            setDraft({ ...draft, target: value });
          }}
        />
        <span className="setting-row__hint">{t('settings.savedCommands.targetHint')}</span>
      </div>
      <div
        className={`saved-command-editor__field${target === 'active' ? ' saved-command-editor__field--disabled' : ''}`}
      >
        <span className="setting-row__label" id={ids.folder}>
          {t('settings.savedCommands.folder')}
        </span>
        <span className="saved-command-editor__row">
          <Segmented<SavedCommandFolder>
            labelledBy={ids.folder}
            value={folder}
            disabled={target === 'active'}
            options={(['home', 'workspace', 'path'] as const).map((value) => ({
              value,
              label: t(`settings.savedCommands.folders.${value}`),
            }))}
            onChange={(value) => {
              setDraft({ ...draft, folder: value });
            }}
          />
          {folder === 'path' && target !== 'active' && (
            <input
              className="text-field text-field--mono"
              name="path"
              aria-label={t('settings.savedCommands.pathLabel')}
              spellCheck={false}
              placeholder={t('settings.savedCommands.pathPlaceholder')}
              value={draft.path ?? ''}
              aria-invalid={showProblems && pathError ? 'true' : undefined}
              onChange={(event) => {
                setDraft({ ...draft, path: event.target.value });
              }}
            />
          )}
        </span>
        <span className="setting-row__hint">{t('settings.savedCommands.folderHint')}</span>
        {target !== 'active' && error(pathError, `${ids.path}-error`)}
      </div>
      <div className="saved-command-editor__field">
        <span className="setting-row__label" id={ids.scope}>
          {t('settings.savedCommands.scope')}
        </span>
        <Select<string>
          labelledBy={ids.scope}
          value={scopeValue}
          options={scopeOptions}
          onChange={(value) => {
            const scope = scopeOptions.find((option) => option.value === value)?.scope ?? null;
            const { scope: _old, ...rest } = draft;
            setDraft(scope ? { ...rest, scope } : rest);
          }}
        />
      </div>
      <div className="saved-command-editor__field">
        <span className="setting-row__label" id={ids.shortcut}>
          {t('settings.savedCommands.shortcut')}
        </span>
        <span className="saved-command-editor__row">
          {recording ? (
            <span
              className="keybinding-recorder"
              data-keyboard-capture
              tabIndex={0}
              role="textbox"
              aria-label={t('settings.savedCommands.recording')}
              ref={(element) => {
                if (element && document.activeElement !== element) element.focus();
              }}
              onKeyDown={(event) => {
                event.preventDefault();
                event.stopPropagation();
                const plain = !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey;
                if (event.key === 'Escape' && plain) {
                  setRecording(false);
                  return;
                }
                const captured = bindingFromEvent(event);
                if (!captured) return;
                if (needsModifier(captured)) {
                  setModifierProblem(true);
                  return;
                }
                setModifierProblem(false);
                setBinding(captured);
                setRecording(false);
              }}
              onBlur={() => {
                setRecording(false);
              }}
            >
              {t('settings.savedCommands.recording')}
            </span>
          ) : (
            <button
              type="button"
              className="keybinding-row__keys"
              aria-label={t('settings.savedCommands.record', {
                name: draft.name.trim() || t('settings.savedCommands.newTitle'),
              })}
              onClick={() => {
                setModifierProblem(false);
                setRecording(true);
              }}
            >
              {binding ? (
                <kbd className="keycap">{formatKeybinding(binding)}</kbd>
              ) : (
                <span className="keybinding-row__none">
                  {t('settings.savedCommands.noShortcut')}
                </span>
              )}
            </button>
          )}
          {binding && !recording && (
            <IconButton
              size="sm"
              icon="close"
              label={t('settings.savedCommands.removeShortcut')}
              onClick={() => {
                setBinding(null);
              }}
            />
          )}
        </span>
        {modifierProblem && (
          <span className="field-error" role="alert">
            {t('settings.savedCommands.needsModifier')}
          </span>
        )}
        {conflicts.length > 0 && (
          <span className="saved-command-editor__conflict" role="status">
            <Icon name="warning" size={12} />
            {t('settings.savedCommands.conflict', { commands: conflicts.join(', ') })}
          </span>
        )}
      </div>
      <div className="saved-command-editor__buttons">
        {!isNew && (
          <Button
            variant="ghost"
            icon="trash"
            className="saved-command-editor__delete"
            onClick={() => {
              void remove();
            }}
          >
            {t('settings.savedCommands.delete')}
          </Button>
        )}
        <Button variant="ghost" onClick={onDone}>
          {t('settings.savedCommands.cancel')}
        </Button>
        <Button variant="primary" type="submit">
          {t('settings.savedCommands.save')}
        </Button>
      </div>
    </form>
  );
}
