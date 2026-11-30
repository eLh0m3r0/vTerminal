/** Writing settings from the UI: errors become a toast naming the setting, never silent. */
import type { SettingKey, Settings } from '@shared/settings';
import { bridge, call } from '../../ipc';
import { reportError } from '../../workbench/report';
import { userMessage } from '../../workbench/errors';

export async function writeSetting<K extends SettingKey>(
  key: K,
  value: Settings[K],
): Promise<boolean> {
  try {
    await call(bridge.settings.set(key, value));
    return true;
  } catch (error) {
    reportError('settings.saveFailed', { setting: key, message: userMessage(error) }, error);
    return false;
  }
}

export async function resetSetting(key: SettingKey): Promise<boolean> {
  try {
    await call(bridge.settings.reset(key));
    return true;
  } catch (error) {
    reportError('settings.saveFailed', { setting: key, message: userMessage(error) }, error);
    return false;
  }
}
