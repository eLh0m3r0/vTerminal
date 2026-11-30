/**
 * The standard row of a palette list: highlighted label, optional colour swatch, detail text,
 * check mark and shortcut hint. Quick open renders its own rows (file name + folder).
 */
import { Fragment } from 'react';
import { highlightRuns } from './fuzzy';

export interface PaletteRowProps {
  readonly label: string;
  /** Matched character indices in `label`. */
  readonly positions?: readonly number[];
  readonly detail?: string;
  /** Right-aligned hint, e.g. a shortcut. */
  readonly hint?: string;
  /** A small colour swatch (themes, workspaces). */
  readonly swatch?: readonly string[];
  readonly checked?: boolean;
}

export function PaletteRow({
  label,
  positions,
  detail,
  hint,
  swatch,
  checked,
}: PaletteRowProps): React.JSX.Element {
  return (
    <>
      {swatch && (
        <span className="palette__swatch" aria-hidden="true">
          {swatch.map((color, index) => (
            <span key={index} style={{ background: color }} />
          ))}
        </span>
      )}
      <span className="palette__label">
        {highlightRuns(label, positions ?? []).map((run, index) =>
          run.match ? (
            <mark key={index}>{run.text}</mark>
          ) : (
            <Fragment key={index}>{run.text}</Fragment>
          ),
        )}
      </span>
      {detail && <span className="palette__detail">{detail}</span>}
      {checked && <span className="palette__check" aria-hidden="true" />}
      {hint && <kbd className="palette__hint">{hint}</kbd>}
    </>
  );
}
