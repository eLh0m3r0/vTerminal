import type { LocaleOf } from '../../types';
import type en from '../en/notices';

export default {
  stateCorrupt:
    'Uložené rozvržení se nepodařilo načíst a bylo přesunuto do {file}. vTerminal se spustil s novým rozvržením.',
  stateNewer:
    'Uložené rozvržení zapsala novější verze aplikace vTerminal. Bylo zachováno jako {file}.',
  stateRepaired:
    'Některé hodnoty v uloženém rozvržení byly neplatné a byly opraveny. Původní soubor zůstal zachován jako {file}.',
  stateAdjusted:
    'Některé hodnoty rozvržení byly mimo povolený rozsah a před uložením byly upraveny (podrobnosti jsou v protokolu).',
  stateRejected:
    'Rozvržení nelze uložit, protože je poškozené. Poslední změny se mohou při ukončení aplikace vTerminal ztratit.',
  serviceRestarting: 'Služba relací se restartuje. Vaše terminály se za chvíli vrátí…',
  serviceRestartFailed:
    'Stará služba relací se neukončila, a proto se terminály zatím nespustí. Chvíli počkejte a zkuste terminál otevřít znovu; pokud to nepomůže, ukončete vTerminal z nabídky a spusťte jej znovu.',
  restoreFailed:
    'Terminál se nepodařilo obnovit z uloženého stavu, a proto začíná znovu. Uložený stav zůstal zachován jako soubor .bad vedle ostatních.',
  settingsCorrupt:
    'Soubor settings.json se nepodařilo načíst a byl přesunut do {file}. Použije se výchozí nastavení.',
  settingsInvalidJson:
    'V souboru settings.json je chyba na řádku {line}, sloupci {column}. Platí poslední platné nastavení.',
  settingsInvalidDocument:
    'Soubor settings.json neobsahuje platné nastavení. Platí poslední platné nastavení.',
  settingsInvalidKeys: 'Některá nastavení byla ignorována, protože mají neplatné hodnoty: {keys}',
  settingsNewer:
    'Soubor settings.json zapsala novější verze aplikace vTerminal; neznámá nastavení zůstávají zachována.',
  saveFailed: 'Soubor {file} se nepodařilo uložit: {message}',
  openFailed: 'Nepodařilo se otevřít {target}: {message}',
  updateReady: 'vTerminal {version} je připravený. Nainstaluje se, až aplikaci ukončíte.',
  updateRestart: 'Restartovat a aktualizovat',
  updateNone: 'vTerminal {version} je aktuální.',
  updateDownloading: 'Stahuje se vTerminal {version}. Až bude připravený, dáme vědět.',
  updateFailed:
    'Aktualizace se nepodařilo zkontrolovat. Zkuste to později; podrobnosti jsou v logu.',
  updateDevelopment: 'Aktualizace jsou k dispozici jen v nainstalované aplikaci vTerminal.',
  updateUnsigned:
    'Toto sestavení aplikace vTerminal se neumí samo aktualizovat; nové verze stáhněte z GitHubu.',
} satisfies LocaleOf<typeof en>;
