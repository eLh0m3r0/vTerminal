import { plural, type LocaleOf } from '../../types';
import type en from '../en/sessions';

export default {
  quit: {
    message: 'Ponechat relace terminálu spuštěné i po ukončení?',
    detail: 'Spuštěné relace poběží na pozadí a znovu se objeví, až vTerminal opět otevřete.',
    keep: 'Ponechat spuštěné',
    end: 'Ukončit všechny relace',
    cancel: 'Zrušit',
  },
  closeRunning: {
    message: '„{process}“ stále běží',
    detail: 'Zavřením se proces ukončí.',
    confirm: 'Zavřít',
    cancel: 'Zrušit',
  },
  closeWorkspace: {
    message: 'Zavřít pracovní prostor „{name}“?',
    detail: 'Všechny jeho relace terminálu budou ukončeny.',
    confirm: 'Zavřít pracovní prostor',
    cancel: 'Zrušit',
  },
  recovered: {
    workspace: 'Obnovené relace',
    workspaceRemote: 'Obnovené relace na serveru {host}',
    message: plural({
      one: '{count} běžící relace nebyla zobrazena v žádném pracovním prostoru. Najdete ji v pracovním prostoru „{name}“.',
      few: '{count} běžící relace nebyly zobrazeny v žádném pracovním prostoru. Najdete je v pracovním prostoru „{name}“.',
      many: '{count} běžící relace nebylo zobrazeno v žádném pracovním prostoru. Najdete je v pracovním prostoru „{name}“.',
      other:
        '{count} běžících relací nebylo zobrazeno v žádném pracovním prostoru. Najdete je v pracovním prostoru „{name}“.',
    }),
    show: 'Zobrazit',
    remoteFolder: 'vzdálená relace',
    detail: 'Terminály bez složky',
    remoteEnded:
      'Tato relace SSH skončila. vTerminal nezná její server, a proto ji tady nelze znovu spustit – pro nové připojení otevřete pracovní prostor SSH pro daný server.',
  },
  service: {
    unavailable: 'Služba relací není dostupná: {message}',
    lost: 'Služba relací se nečekaně ukončila. Terminály se obnovují.',
    mismatch: 'Spuštěná služba relací pochází z jiné verze aplikace vTerminal.',
    mismatchDetail: 'Jejím restartováním se ukončí všechny spuštěné relace.',
    outdated:
      'Spuštěnou službu relací spustilo jiné sestavení aplikace vTerminal (například před aktualizací), takže se na ni opravy z této verze zatím nevztahují.',
    moved:
      'Služba relací běží z kopie aplikace vTerminal, která byla přesunuta nebo smazána. Nové terminály se nespustí, dokud se služba nerestartuje.',
    restartDetail:
      'Restart uloží všechny terminály a obnoví je v nových shellech: obrazovka i historie zůstanou, programy spuštěné v terminálech skončí. Když zvolíte „Teď ne“, služba poběží dál, dokud vTerminal neukončíte.',
    restart: 'Restartovat službu relací',
    cancel: 'Teď ne',
  },
} satisfies LocaleOf<typeof en>;
