import { useEffect, useRef, useState } from 'react';

export interface InlineRenameProps {
  readonly value: string;
  readonly label: string;
  readonly onCommit: (value: string) => void;
  readonly onCancel: () => void;
  readonly className?: string;
}

/** Text field that replaces a label while renaming: ↩ commits, Esc cancels, blur commits. */
export function InlineRename({
  value,
  label,
  onCommit,
  onCancel,
  className,
}: InlineRenameProps): React.JSX.Element {
  const [text, setText] = useState(value);
  const ref = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);
  const finish = (commit: boolean): void => {
    if (done.current) return;
    done.current = true;
    if (commit) onCommit(text);
    else onCancel();
  };
  return (
    <input
      ref={ref}
      className={`inline-rename${className ? ` ${className}` : ''}`}
      value={text}
      aria-label={label}
      spellCheck={false}
      onChange={(event) => {
        setText(event.target.value);
      }}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === 'Enter') finish(true);
        else if (event.key === 'Escape') finish(false);
      }}
      onBlur={() => {
        finish(true);
      }}
      onClick={(event) => {
        event.stopPropagation();
      }}
      onDoubleClick={(event) => {
        event.stopPropagation();
      }}
    />
  );
}
