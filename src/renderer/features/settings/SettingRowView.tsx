/** One setting: label, hint, state markers, the generated control and a reset button. */
import { UI_SIZE_PRESETS } from '../../theme/appearance-values';
import { useEffect, useId, useState } from 'react';
import { parse, formatIssues, type Schema } from '@shared/schema';
import { settingDefinitions, type SettingKey, type Settings } from '@shared/settings';
import { availableThemes } from '@shared/settings/theme';
import { WORKSPACE_COLORS } from '@shared/themes/types';
import { IconButton } from '../../components/Button';
import { Icon } from '../../components/Icon';
import { useT } from '../../i18n';
import { bridge, call } from '../../ipc';
import { useSettings } from '../../store/settings';
import { logWarning } from '../../workbench/report';
import {
  ColorField,
  JsonField,
  ListField,
  NumberField,
  Segmented,
  Select,
  Slider,
  TextField,
  Toggle,
  type Option,
} from './controls';
import { optionalMessage, optionLabel, settingHint, settingLabel } from './labels';
import { keyMessage, type SettingRow } from './model';
import { resetSetting, writeSetting } from './write';

const sameValue = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

let fontsPromise: Promise<string[]> | null = null;

/** Installed monospaced font families (asked once per app run, lazily). */
function useMonospaceFonts(enabled: boolean): string[] | null {
  const [fonts, setFonts] = useState<string[] | null>(null);
  useEffect(() => {
    if (!enabled) return;
    fontsPromise ??= call(bridge.appearance.monospaceFonts()).catch((error: unknown) => {
      logWarning('listing fonts failed', error);
      fontsPromise = null;
      return [];
    });
    let live = true;
    void fontsPromise.then((list) => {
      if (live) setFonts(list);
    });
    return () => {
      live = false;
    };
  }, [enabled]);
  return fonts;
}

const SYSTEM_MONO = '"SF Mono", Menlo, Monaco, monospace';

/** First family of a CSS font-family list, unquoted. */
function primaryFamily(list: string): string {
  return (list.split(',')[0] ?? '').trim().replace(/^["']|["']$/g, '');
}

function FontField({
  value,
  onChange,
  labelledBy,
  disabled,
  mono,
}: {
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly labelledBy: string;
  readonly disabled: boolean;
  readonly mono: boolean;
}): React.JSX.Element {
  const t = useT();
  const fonts = useMonospaceFonts(mono);
  const options: Option<string>[] = [
    { value: SYSTEM_MONO, label: t('settings.fonts.systemMono') },
    ...(fonts ?? []).map((family) => ({ value: `"${family}", ${SYSTEM_MONO}`, label: family })),
  ];
  const known =
    options.find((option) => option.value === value) ??
    options.find(
      (option) =>
        option.value !== SYSTEM_MONO && primaryFamily(option.value) === primaryFamily(value),
    );
  const [custom, setCustom] = useState(false);
  const showCustom = !mono || custom || (fonts !== null && !known);
  const preview = (
    <span
      className="font-field__preview"
      style={{ fontFamily: value || 'var(--font-ui)' }}
      aria-hidden="true"
    >
      {t('settings.fonts.preview')}
    </span>
  );
  return (
    <span className="font-field">
      {mono && (
        <span className="select">
          <select
            aria-labelledby={labelledBy}
            disabled={disabled}
            value={showCustom ? '__custom' : (known?.value ?? SYSTEM_MONO)}
            onChange={(event) => {
              if (event.target.value === '__custom') {
                setCustom(true);
                return;
              }
              setCustom(false);
              onChange(event.target.value);
            }}
          >
            {options.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
            {fonts === null && <option disabled>{t('settings.fonts.loading')}</option>}
            <option value="__custom">{t('settings.fonts.custom')}</option>
          </select>
        </span>
      )}
      {showCustom && (
        <TextField
          value={value}
          onChange={onChange}
          labelledBy={labelledBy}
          disabled={disabled}
          mono={mono}
          placeholder={mono ? t('settings.fonts.customPlaceholder') : t('settings.fonts.system')}
        />
      )}
      {preview}
    </span>
  );
}

/** The theme's own accent (before the user's override). */
function themeAccent(theme: ReturnType<typeof useSettings.getState>['theme']): string {
  const { values } = useSettings.getState();
  const own = availableThemes(values).find((candidate) => candidate.id === theme.id);
  return own?.ui.accent ?? theme.ui.accent;
}

function validator(key: SettingKey): (value: unknown) => string | null {
  return (value) => {
    const schema: Schema<unknown> = settingDefinitions[key].schema;
    const result = parse(schema, value);
    return result.ok ? null : formatIssues(result.issues);
  };
}

export function SettingRowView({ row }: { readonly row: SettingRow }): React.JSX.Element {
  const t = useT();
  const labelId = useId();
  const hintId = useId();
  const key = row.key;
  const value = useSettings((state) => state.values[key]);
  const invalid = useSettings((state) => state.invalidKeys.includes(key));
  const dependency = useSettings((state) => (row.dependsOn ? state.values[row.dependsOn] : true));
  const theme = useSettings((state) => state.theme);
  const disabled = dependency === false;
  const label = settingLabel(t, key);
  const hint = settingHint(t, key);
  const modified = !sameValue(value, row.defaultValue);
  const set = (next: unknown): void => {
    void writeSetting(key, next as Settings[typeof key]);
  };
  const meta = row.meta;
  const common = { labelledBy: labelId, disabled };

  const control = ((): React.JSX.Element => {
    const { control: spec } = row;
    switch (spec.kind) {
      case 'toggle':
        return <Toggle value={value === true} onChange={set} {...common} />;
      case 'choice': {
        const values = meta?.kind === 'oneOf' ? meta.values : [];
        const options = values.map((option) => ({
          value: option,
          label: optionLabel(t, key, option),
        }));
        const current = value as string | number;
        return spec.style === 'segmented' ? (
          <Segmented value={current} onChange={set} options={options} {...common} />
        ) : (
          <Select value={current} onChange={set} options={options} {...common} />
        );
      }
      case 'number': {
        const min = meta?.kind === 'number' ? meta.min : 0;
        const max = meta?.kind === 'number' ? meta.max : Number.MAX_SAFE_INTEGER;
        return (
          <NumberField
            value={value as number}
            onChange={set}
            min={min}
            max={max}
            step={spec.step}
            {...(spec.unit ? { unit: t(`settings.units.${spec.unit}`) } : {})}
            {...common}
          />
        );
      }
      case 'uiSize': {
        const min = meta?.kind === 'number' ? meta.min : 11;
        const max = meta?.kind === 'number' ? meta.max : 20;
        const size = value as number;
        const presets = Object.entries(UI_SIZE_PRESETS).map(([id, px]) => ({
          value: px,
          label: t(`settings.uiSize.${id as keyof typeof UI_SIZE_PRESETS}`),
        }));
        const matching = presets.some((preset) => preset.value === size);
        return (
          <span className="ui-size">
            <Segmented value={matching ? size : -1} onChange={set} options={presets} {...common} />
            <NumberField
              value={size}
              onChange={set}
              min={min}
              max={max}
              step={1}
              unit={t('settings.units.pixels')}
              {...common}
            />
          </span>
        );
      }
      case 'slider': {
        const min = meta?.kind === 'number' ? meta.min : 0;
        const max = meta?.kind === 'number' ? meta.max : 1;
        const format = (n: number): string =>
          spec.format === 'percent'
            ? t('settings.units.percent', { value: Math.round(n * 100) })
            : spec.format === 'ratio'
              ? t('settings.units.ratio', { value: n.toFixed(1) })
              : t('settings.units.times', { value: n.toFixed(2) });
        return (
          <Slider
            value={value as number}
            onChange={set}
            min={min}
            max={max}
            step={spec.step}
            format={format}
            {...common}
          />
        );
      }
      case 'text':
        return (
          <TextField
            value={value as string}
            onChange={set}
            {...(spec.mono ? { mono: true } : {})}
            {...(spec.placeholder ? { placeholder: spec.placeholder } : {})}
            validate={(text) => validator(key)(text)}
            {...common}
          />
        );
      case 'font':
        return <FontField value={value as string} onChange={set} mono={spec.mono} {...common} />;
      case 'color':
        return (
          <ColorField
            value={value as string}
            onChange={set}
            presets={WORKSPACE_COLORS.filter((color) => color !== 'gray').map(
              (color) => theme.workspace[color],
            )}
            fallback={themeAccent(theme)}
            {...common}
          />
        );
      case 'list':
        return (
          <ListField
            value={value as readonly string[]}
            onChange={set}
            placeholder={optionalMessage(t, keyMessage(key, 'placeholder')) ?? ''}
            addLabel={optionalMessage(t, keyMessage(key, 'add')) ?? t('settings.list.add')}
            removeLabel={(name) =>
              optionalMessage(t, keyMessage(key, 'remove'), { name }) ??
              t('settings.list.remove', { name })
            }
            validate={(text) =>
              validator(key)([text]) === null
                ? null
                : (optionalMessage(t, keyMessage(key, 'invalid')) ?? t('settings.list.invalid'))
            }
            {...common}
          />
        );
      case 'json':
      case 'panel':
        return <JsonField value={value} onChange={set} validate={validator(key)} {...common} />;
    }
  })();

  return (
    <div
      className={`setting-row${disabled ? ' setting-row--disabled' : ''}${row.control.kind === 'list' || row.control.kind === 'json' || row.control.kind === 'font' || row.control.kind === 'color' || row.control.kind === 'uiSize' ? ' setting-row--wide' : ''}`}
      data-setting={key}
      data-modified={modified ? 'true' : undefined}
    >
      <div className="setting-row__text">
        <span className="setting-row__label" id={labelId}>
          {label}
          {modified && (
            <span className="setting-row__modified" title={t('settings.modified')}>
              <span className="visually-hidden">{t('settings.modified')}</span>
            </span>
          )}
        </span>
        {hint && (
          <span className="setting-row__hint" id={hintId}>
            {hint}
          </span>
        )}
        {invalid && (
          <span className="setting-row__invalid" role="note">
            <Icon name="warning" size={12} />
            {t('settings.invalid')}
          </span>
        )}
      </div>
      <div className="setting-row__control">
        {control}
        <IconButton
          size="sm"
          icon="restart"
          className={`setting-row__reset${modified || invalid ? '' : ' setting-row__reset--hidden'}`}
          label={t('settings.resetLabel', { setting: label })}
          tabIndex={modified || invalid ? 0 : -1}
          aria-hidden={modified || invalid ? undefined : true}
          onClick={() => {
            void resetSetting(key);
          }}
        />
      </div>
    </div>
  );
}
