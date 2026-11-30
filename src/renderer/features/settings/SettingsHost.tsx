import { deferred } from '../../components/deferred';
import { useUi } from '../../store/ui';

/** The Settings sheet's chunk (settings model, panels, theme catalog): loads when first opened. */
export const settingsSheetChunk = deferred(() =>
  import('./SettingsView').then((module) => module.default),
);

/** Mount point of the Settings sheet (an app-level modal, see ./SettingsView). */
export function SettingsHost(): React.JSX.Element | null {
  const request = useUi((state) => state.settings);
  return request ? <settingsSheetChunk.Component request={request} /> : null;
}
