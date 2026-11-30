import type { LocaleOf } from '../../types';
import type en from '../en/agents';

export default {
  /** Agent state after a tab title ("Claude — project · done"). */
  short: {
    working: 'pracuje',
    waiting: 'čeká',
    done: 'hotovo',
  },
  state: {
    idle: 'Nečinný',
    working: 'Pracuje',
    waiting: 'Čeká na vás',
    done: 'Skončil',
  },
  reason: {
    quiet: 'Čeká na vstup',
    bell: 'Zazvonil',
    notification: 'Poslal oznámení',
    permission: 'Potřebuje povolení',
    question: 'Má dotaz',
    auth: 'Potřebuje přihlášení',
    blocked: 'Zablokovaný',
    turnComplete: 'Dokončil práci',
    error: 'Skončil s chybou',
  },
  badge: '{agent}: {state}',
  since: '{state} · {time}',
  attention: {
    title: 'Agenti',
    open: 'Zobrazit agenty',
    openWithCount: {
      $plural: {
        one: 'Na vás čeká {count} agent',
        few: 'Na vás čekají {count} agenti',
        many: 'Na vás čeká {count} agenta',
        other: 'Na vás čeká {count} agentů',
      },
    },
    empty: 'Neběží žádný agent.',
    emptyHint: 'Spusťte v terminálu claude, codex nebo jiného agenta a jeho stav se objeví tady.',
    waiting: 'Potřebují vás',
    working: 'Pracují',
    finished: 'Nedávno skončili',
    idle: 'Nečinní',
    location: '{workspace} › {tab}',
    next: 'Další čekající agent',
  },
  noneWaiting: 'Žádný agent na vás nečeká.',
  workspaceState: {
    waiting: {
      $plural: {
        one: 'Čeká {count} agent',
        few: 'Čekají {count} agenti',
        many: 'Čeká {count} agenta',
        other: 'Čeká {count} agentů',
      },
    },
    working: {
      $plural: {
        one: 'Pracuje {count} agent',
        few: 'Pracují {count} agenti',
        many: 'Pracuje {count} agenta',
        other: 'Pracuje {count} agentů',
      },
    },
  },
  ago: {
    now: 'právě teď',
    seconds: 'před {n} s',
    minutes: 'před {n} min',
    hours: 'před {n} h',
  },
  duration: {
    seconds: '{s} s',
    minutes: '{m} min',
    minutesSeconds: '{m} min {s} s',
    hoursMinutes: '{h} h {m} min',
  },
  notify: {
    waitingTitle: '{agent} na vás čeká',
    permissionTitle: '{agent} potřebuje vaše povolení',
    questionTitle: '{agent} má dotaz',
    authTitle: '{agent} potřebuje, abyste se přihlásili',
    turnCompleteTitle: '{agent} je hotový',
    errorTitle: '{agent} skončil s chybou',
    doneTitle: '{agent} skončil',
    clickToShow: 'Kliknutím relaci zobrazíte.',
    commandTitle: 'Příkaz doběhl',
    commandFailedTitle: 'Příkaz skončil s návratovým kódem {code}',
    commandBody: '{command} běžel {duration}.',
    commandBodyNoName: 'Běžel {duration}.',
    summaryTitle: {
      $plural: {
        one: '{count} relace potřebuje vaši pozornost',
        few: '{count} relace potřebují vaši pozornost',
        many: '{count} relace potřebuje vaši pozornost',
        other: '{count} relací potřebuje vaši pozornost',
      },
    },
    summaryBody: 'Kliknutím zobrazíte první z nich.',
    testTitle: 'Oznámení fungují',
    testBody: 'Takhle vám vTerminal dá vědět, že vás agent potřebuje.',
  },
} satisfies LocaleOf<typeof en>;
