import { useEffect, useRef, useState } from 'react';
import { nameProblem, splitExtension } from '@shared/explorer/paths';
import type { MessageKey } from '@shared/i18n';
import { useT } from '../../i18n';

export interface NameInputProps {
  readonly initial: string;
  readonly label: string;
  readonly isDirectory: boolean;
  /** Whether a sibling already uses the name (case-insensitively, the edited entry excluded). */
  readonly taken: (name: string) => boolean;
  readonly showsHiddenFiles: boolean;
  /** Resolves false to keep editing (e.g. the operation failed). */
  readonly onSubmit: (name: string) => Promise<boolean>;
  readonly onCancel: () => void;
}

const PROBLEM_KEYS = {
  empty: 'explorer.names.empty',
  slash: 'explorer.names.slash',
  dots: 'explorer.names.dots',
  tooLong: 'explorer.names.tooLong',
  control: 'explorer.names.control',
} as const satisfies Record<string, MessageKey>;

/**
 * Inline name field for rename / new file / new folder: validates as you type, ↩ commits,
 * Esc cancels, leaving the field commits a valid change and cancels otherwise. For files the
 * name without its extension is preselected (like Finder).
 */
export function NameInput({
  initial,
  label,
  isDirectory,
  taken,
  showsHiddenFiles,
  onSubmit,
  onCancel,
}: NameInputProps): React.JSX.Element {
  const t = useT();
  const [value, setValue] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const ref = useRef<HTMLInputElement>(null);
  const finished = useRef(false);
  const pending = useRef(false);

  useEffect(() => {
    const input = ref.current;
    if (!input) return;
    input.focus();
    const end = isDirectory ? initial.length : splitExtension(initial).stem.length;
    input.setSelectionRange(0, end);
  }, [initial, isDirectory]);

  const problem = nameProblem(value);
  const error =
    problem !== null
      ? problem === 'empty' && !attempted
        ? null
        : t(PROBLEM_KEYS[problem])
      : value !== initial && taken(value)
        ? t('explorer.names.exists', { name: value })
        : null;
  const hint =
    error === null && !showsHiddenFiles && value.startsWith('.')
      ? t('explorer.names.hiddenHint')
      : null;

  const submit = async (): Promise<void> => {
    if (finished.current || pending.current) return;
    setAttempted(true);
    if (problem !== null || (value !== initial && taken(value))) return;
    if (value === initial && initial !== '') {
      finished.current = true;
      onCancel();
      return;
    }
    pending.current = true;
    setBusy(true);
    const ok = await onSubmit(value);
    pending.current = false;
    setBusy(false);
    if (ok) finished.current = true;
    else ref.current?.focus();
  };

  const cancel = (): void => {
    if (finished.current) return;
    finished.current = true;
    onCancel();
  };

  return (
    <span className="explorer-name">
      <input
        ref={ref}
        className={`explorer-name__input${error ? ' explorer-name__input--invalid' : ''}`}
        value={value}
        aria-label={label}
        aria-invalid={error !== null}
        aria-describedby={error || hint ? 'explorer-name-message' : undefined}
        spellCheck={false}
        disabled={busy}
        onChange={(event) => {
          setValue(event.target.value);
        }}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key === 'Enter') {
            event.preventDefault();
            void submit();
          } else if (event.key === 'Escape') {
            event.preventDefault();
            cancel();
          }
        }}
        onBlur={() => {
          if (pending.current) return;
          if (problem === null && value !== initial && !taken(value)) void submit();
          else cancel();
        }}
        onClick={(event) => {
          event.stopPropagation();
        }}
        onDoubleClick={(event) => {
          event.stopPropagation();
        }}
        onDragStart={(event) => {
          event.preventDefault();
          event.stopPropagation();
        }}
      />
      {(error ?? hint) !== null && (
        <span
          id="explorer-name-message"
          className={`explorer-name__message${error ? ' explorer-name__message--error' : ''}`}
          role={error ? 'alert' : 'status'}
        >
          {error ?? hint}
        </span>
      )}
    </span>
  );
}
