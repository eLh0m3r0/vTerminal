import type { MessageTree } from '../../types';

export default {
  stateCorrupt:
    'The saved layout could not be read and was moved to {file}. vTerminal started with a fresh layout.',
  stateNewer:
    'The saved layout was written by a newer version of vTerminal. It was kept as {file}.',
  stateRepaired:
    'Some values in the saved layout were invalid and were repaired. The original file was kept as {file}.',
  stateAdjusted:
    'Some layout values were out of range and were adjusted before saving (details are in the log).',
  stateRejected:
    'The layout could not be saved because it is damaged. Recent changes may be lost when vTerminal quits.',
  serviceRestarting: 'Restarting the session service. Your terminals come back in a moment…',
  serviceRestartFailed:
    'The old session service did not stop, so terminals cannot start yet. Wait a moment and open the terminal again to retry; if it keeps failing, quit vTerminal from the menu and start it again.',
  restoreFailed:
    'A terminal could not be restored from its saved state; it starts fresh. The saved state was kept as a .bad file next to the others.',
  settingsCorrupt:
    'settings.json could not be read and was moved to {file}. Default settings are in use.',
  settingsInvalidJson:
    'settings.json has a syntax error at line {line}, column {column}. The last valid settings stay in effect.',
  settingsInvalidDocument:
    'settings.json is not a valid settings file. The last valid settings stay in effect.',
  settingsInvalidKeys: 'Some settings were ignored because their values are invalid: {keys}',
  settingsNewer:
    'settings.json was written by a newer version of vTerminal; unknown settings are kept.',
  saveFailed: 'Could not save {file}: {message}',
  openFailed: 'Could not open {target}: {message}',
} as const satisfies MessageTree;
