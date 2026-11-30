/** Form controls of the settings item. All are keyboard-operable and labelled by their row. */
import { useId, useState } from 'react';
import { isColor, parseColor, toHex } from '@shared/themes/color';
import { IconButton } from '../../components/Button';
import { useT } from '../../i18n';

/**
 * Local editing text that follows `value` when it changes from outside (another window of the
 * settings, settings.json edited by hand) — adjusted during render, not in an effect.
 */
function useDraft<T>(value: T, format: (value: T) => string): [string, (text: string) => void] {
  const [draft, setDraft] = useState(() => format(value));
  const [source, setSource] = useState(value);
  if (!Object.is(source, value)) {
    setSource(value);
    setDraft(format(value));
  }
  return [draft, setDraft];
}

export interface ControlProps<T> {
  readonly value: T;
  readonly onChange: (value: T) => void;
  /** id of the element labelling the control. */
  readonly labelledBy: string;
  readonly disabled?: boolean;
}

export function Toggle({
  value,
  onChange,
  labelledBy,
  disabled,
}: ControlProps<boolean>): React.JSX.Element {
  return (
    <button
      type="button"
      role="switch"
      className="toggle"
      aria-checked={value}
      aria-labelledby={labelledBy}
      disabled={disabled}
      onClick={() => {
        onChange(!value);
      }}
    >
      <span className="toggle__thumb" />
    </button>
  );
}

export interface Option<T> {
  readonly value: T;
  readonly label: string;
}

export function Segmented<T extends string | number>({
  value,
  onChange,
  labelledBy,
  disabled,
  options,
}: ControlProps<T> & { readonly options: readonly Option<T>[] }): React.JSX.Element {
  const move = (delta: number): void => {
    const index = options.findIndex((option) => option.value === value);
    const next = options[(index + delta + options.length) % options.length];
    if (next) onChange(next.value);
  };
  return (
    <div
      className="segmented"
      role="radiogroup"
      aria-labelledby={labelledBy}
      aria-disabled={disabled ? 'true' : undefined}
      onKeyDown={(event) => {
        if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
          event.preventDefault();
          move(1);
        } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
          event.preventDefault();
          move(-1);
        }
      }}
    >
      {options.map((option) => {
        const checked = option.value === value;
        return (
          <button
            key={String(option.value)}
            type="button"
            role="radio"
            aria-checked={checked}
            tabIndex={checked ? 0 : -1}
            disabled={disabled}
            className={`segmented__option${checked ? ' segmented__option--checked' : ''}`}
            onClick={() => {
              onChange(option.value);
            }}
            ref={(element) => {
              if (checked && element && element.parentElement?.contains(document.activeElement))
                element.focus();
            }}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

export function Select<T extends string | number>({
  value,
  onChange,
  labelledBy,
  disabled,
  options,
}: ControlProps<T> & { readonly options: readonly Option<T>[] }): React.JSX.Element {
  return (
    <span className="select">
      <select
        aria-labelledby={labelledBy}
        disabled={disabled}
        value={String(value)}
        onChange={(event) => {
          const option = options.find(
            (candidate) => String(candidate.value) === event.target.value,
          );
          if (option) onChange(option.value);
        }}
      >
        {options.map((option) => (
          <option key={String(option.value)} value={String(option.value)}>
            {option.label}
          </option>
        ))}
      </select>
    </span>
  );
}

const clamp = (n: number, min: number, max: number): number => Math.min(max, Math.max(min, n));
const roundTo = (n: number, step: number): number => {
  const decimals = (String(step).split('.')[1] ?? '').length;
  return Number((Math.round(n / step) * step).toFixed(decimals));
};

export function NumberField({
  value,
  onChange,
  labelledBy,
  disabled,
  min,
  max,
  step,
  unit,
}: ControlProps<number> & {
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly unit?: string;
}): React.JSX.Element {
  const t = useT();
  const [text, setText] = useDraft(value, String);
  const commit = (raw: string): void => {
    const parsed = Number(raw.replace(',', '.'));
    if (raw.trim() === '' || !Number.isFinite(parsed)) {
      setText(String(value));
      return;
    }
    const next = clamp(roundTo(parsed, step), min, max);
    setText(String(next));
    if (next !== value) onChange(next);
  };
  const bump = (delta: number): void => {
    const next = clamp(roundTo(value + delta, step), min, max);
    if (next !== value) onChange(next);
  };
  return (
    <span className={`number-field${disabled ? ' number-field--disabled' : ''}`}>
      <IconButton
        size="sm"
        icon="minus"
        label={t('settings.decrease')}
        tabIndex={-1}
        disabled={(disabled ?? false) || value <= min}
        onClick={() => {
          bump(-step);
        }}
      />
      <input
        className="number-field__input"
        inputMode="decimal"
        aria-labelledby={labelledBy}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={value}
        role="spinbutton"
        disabled={disabled}
        value={text}
        onChange={(event) => {
          setText(event.target.value);
        }}
        onBlur={(event) => {
          commit(event.target.value);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter') commit(event.currentTarget.value);
          else if (event.key === 'Escape') setText(String(value));
          else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
            event.preventDefault();
            bump(event.key === 'ArrowUp' ? step : -step);
          }
        }}
      />
      {unit && <span className="number-field__unit">{unit}</span>}
      <IconButton
        size="sm"
        icon="plus"
        label={t('settings.increase')}
        tabIndex={-1}
        disabled={(disabled ?? false) || value >= max}
        onClick={() => {
          bump(step);
        }}
      />
    </span>
  );
}

export function Slider({
  value,
  onChange,
  labelledBy,
  disabled,
  min,
  max,
  step,
  format,
}: ControlProps<number> & {
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly format: (value: number) => string;
}): React.JSX.Element {
  const [localText, setLocal] = useDraft(value, String);
  const local = Number(localText);
  const fraction = (local - min) / (max - min);
  return (
    <span className="slider">
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={local}
        disabled={disabled}
        aria-labelledby={labelledBy}
        aria-valuetext={format(local)}
        style={{ '--fraction': fraction } as React.CSSProperties}
        onChange={(event) => {
          setLocal(event.target.value);
          onChange(Number(event.target.value));
        }}
      />
      <span className="slider__value" aria-hidden="true">
        {format(local)}
      </span>
    </span>
  );
}

export function TextField({
  value,
  onChange,
  labelledBy,
  disabled,
  mono,
  placeholder,
  validate,
}: ControlProps<string> & {
  readonly mono?: boolean;
  readonly placeholder?: string;
  readonly validate?: (text: string) => string | null;
}): React.JSX.Element {
  const [text, setText] = useDraft(value, (v: string) => v);
  const [problem, setProblem] = useState<string | null>(null);
  const errorId = useId();
  const commit = (raw: string): void => {
    const error = validate?.(raw) ?? null;
    setProblem(error);
    if (error === null && raw !== value) onChange(raw);
  };
  return (
    <span className="text-field-wrap">
      <input
        className={`text-field${mono ? ' text-field--mono' : ''}`}
        aria-labelledby={labelledBy}
        aria-invalid={problem ? 'true' : undefined}
        aria-describedby={problem ? errorId : undefined}
        disabled={disabled}
        spellCheck={false}
        placeholder={placeholder}
        value={text}
        onChange={(event) => {
          setText(event.target.value);
          setProblem(null);
        }}
        onBlur={(event) => {
          commit(event.target.value);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter') commit(event.currentTarget.value);
          else if (event.key === 'Escape') {
            setText(value);
            setProblem(null);
          }
        }}
      />
      {problem && (
        <span className="field-error" id={errorId} role="alert">
          {problem}
        </span>
      )}
    </span>
  );
}

/** Colour value with presets, a native picker and a hex field; '' = "theme default". */
export function ColorField({
  value,
  onChange,
  labelledBy,
  disabled,
  presets,
  fallback,
}: ControlProps<string> & {
  readonly presets: readonly string[];
  /** Shown when the value is empty (the theme's own colour). */
  readonly fallback: string;
}): React.JSX.Element {
  const t = useT();
  const shown = value || fallback;
  const hex = parseColor(shown)
    ? toHex(parseColor(shown) ?? { r: 0, g: 0, b: 0, a: 1 })
    : '#000000';
  return (
    <span className="color-field" role="group" aria-labelledby={labelledBy}>
      <button
        type="button"
        className={`color-field__swatch color-field__swatch--default${value === '' ? ' color-field__swatch--checked' : ''}`}
        style={{ '--swatch': fallback } as React.CSSProperties}
        aria-label={t('settings.color.themeDefault')}
        aria-pressed={value === ''}
        title={t('settings.color.themeDefault')}
        disabled={disabled}
        onClick={() => {
          onChange('');
        }}
      />
      {presets.map((preset) => (
        <button
          key={preset}
          type="button"
          className={`color-field__swatch${value.toLowerCase() === preset.toLowerCase() ? ' color-field__swatch--checked' : ''}`}
          style={{ '--swatch': preset } as React.CSSProperties}
          aria-label={preset}
          aria-pressed={value.toLowerCase() === preset.toLowerCase()}
          title={preset}
          disabled={disabled}
          onClick={() => {
            onChange(preset);
          }}
        />
      ))}
      <label className="color-field__picker" title={t('settings.color.pick')}>
        <span className="visually-hidden">{t('settings.color.pick')}</span>
        <input
          type="color"
          value={hex}
          disabled={disabled}
          onChange={(event) => {
            onChange(event.target.value);
          }}
        />
      </label>
      <TextField
        value={value}
        onChange={onChange}
        labelledBy={labelledBy}
        mono
        placeholder={fallback}
        {...(disabled ? { disabled } : {})}
        validate={(text) =>
          text === '' || (/^#[0-9a-f]{6}$/i.test(text) && isColor(text))
            ? null
            : t('settings.color.invalid')
        }
      />
    </span>
  );
}

/** Editable list of short strings (chips + add field). */
export function ListField({
  value,
  onChange,
  labelledBy,
  disabled,
  placeholder,
  addLabel,
  removeLabel,
  validate,
}: ControlProps<readonly string[]> & {
  readonly placeholder: string;
  readonly addLabel: string;
  readonly removeLabel: (item: string) => string;
  readonly validate: (text: string) => string | null;
}): React.JSX.Element {
  const t = useT();
  const [draft, setDraft] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const add = (): void => {
    const item = draft.trim();
    if (!item) return;
    const error = validate(item);
    if (error) {
      setProblem(error);
      return;
    }
    if (!value.includes(item)) onChange([...value, item]);
    setDraft('');
  };
  return (
    <span className="list-field" role="group" aria-labelledby={labelledBy}>
      <span className="list-field__chips">
        {value.length === 0 && (
          <span className="list-field__empty">{t('settings.list.empty')}</span>
        )}
        {value.map((item) => (
          <span key={item} className="chip">
            <span className="chip__text">{item}</span>
            <IconButton
              size="sm"
              icon="close"
              label={removeLabel(item)}
              disabled={disabled}
              onClick={() => {
                onChange(value.filter((other) => other !== item));
              }}
            />
          </span>
        ))}
      </span>
      <span className="list-field__add">
        <input
          className="text-field text-field--mono"
          aria-label={addLabel}
          placeholder={placeholder}
          disabled={disabled}
          spellCheck={false}
          value={draft}
          onChange={(event) => {
            setDraft(event.target.value);
            setProblem(null);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              add();
            }
          }}
        />
        <IconButton size="sm" icon="plus" label={addLabel} disabled={disabled} onClick={add} />
      </span>
      {problem && (
        <span className="field-error" role="alert">
          {problem}
        </span>
      )}
    </span>
  );
}

/** Raw JSON editor for settings no dedicated control exists for (validated on commit). */
export function JsonField({
  value,
  onChange,
  labelledBy,
  disabled,
  validate,
}: ControlProps<unknown> & {
  readonly validate: (value: unknown) => string | null;
}): React.JSX.Element {
  const [text, setText] = useDraft(value, (v: unknown) => JSON.stringify(v, null, 2));
  const [problem, setProblem] = useState<string | null>(null);
  return (
    <span className="text-field-wrap text-field-wrap--block">
      <textarea
        className="text-field text-field--mono json-field"
        aria-labelledby={labelledBy}
        aria-invalid={problem ? 'true' : undefined}
        disabled={disabled}
        spellCheck={false}
        rows={Math.min(10, Math.max(2, text.split('\n').length))}
        value={text}
        onChange={(event) => {
          setText(event.target.value);
          setProblem(null);
        }}
        onBlur={(event) => {
          let parsed: unknown;
          try {
            parsed = JSON.parse(event.target.value);
          } catch (error) {
            setProblem(error instanceof Error ? error.message : String(error));
            return;
          }
          const error = validate(parsed);
          setProblem(error);
          if (error === null) onChange(parsed);
        }}
      />
      {problem && (
        <span className="field-error" role="alert">
          {problem}
        </span>
      )}
    </span>
  );
}
