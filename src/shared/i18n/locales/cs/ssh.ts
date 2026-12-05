import type { LocaleOf } from '../../types';
import type en from '../en/ssh';

export default {
  badge: 'SSH',
  badgeLabel: 'SSH server {host}: {state}',
  paneDropHint:
    'Soubory tohoto pracovního prostoru jsou na {host}. Soubory k nahrání tam přetáhněte do průzkumníka souborů.',
  states: {
    disconnected: 'Nepřipojeno',
    connecting: 'Připojování…',
    needsAuth: 'Je třeba se přihlásit',
    connected: 'Připojeno',
    lost: 'Spojení přerušeno',
  },
  dialog: {
    title: 'Připojit se k serveru SSH',
    hostLabel: 'Server',
    hostPlaceholder: 'Hledejte v konfiguraci SSH nebo zadejte uživatel@server:port',
    hostsFrom: 'Servery ze souboru {file}',
    noHosts: 'Soubor {file} neobsahuje žádné servery. Zadejte cíl, například uživatel@example.com.',
    noMatches: 'Žádný server z konfigurace neodpovídá.',
    useTyped: 'Připojit k {text}',
    invalid: {
      empty: 'Zadejte server.',
      user: 'Uživatelské jméno obsahuje znaky, které ssh nepřijímá.',
      host: 'Toto není platný název serveru ani adresa.',
      port: 'Port musí být číslo od 1 do 65535.',
    },
    change: 'Změnit server',
    connecting: 'Připojování k {host}…',
    connected: 'Připojeno k {host}',
    sshSays: 'Hlášení ssh:',
    folderLabel: 'Vzdálená složka',
    folderHintSignIn: 'Zadejte celou cestu, například {example}. Ověří se, jakmile se přihlásíte.',
    folderChecking: 'Ověřování…',
    folderMissing: 'Tato složka na {host} neexistuje.',
    folderIsFile: 'Toto je soubor, ne složka.',
    folderRelative: 'Zadejte celou cestu začínající znakem /.',
    folderOk: 'Složka nalezena',
    folderCheckFailed: 'Složku se nepodařilo ověřit: {message}',
    browse: 'Procházet…',
    hideBrowser: 'Skrýt složky',
    foldersLabel: 'Složky v {path}',
    up: 'Nadřazená složka',
    loadingFolders: 'Načítání složek…',
    noFolders: 'Nejsou tu žádné podsložky.',
    foldersFailed: 'Složky se nepodařilo načíst: {message}',
    add: 'Přidat pracovní prostor',
    signIn: 'Přihlásit se v terminálu',
    retry: 'Zkusit znovu',
    cancel: 'Zrušit',
    close: 'Zavřít',
  },
  problems: {
    auth: {
      title: '{host} vyžaduje přihlášení',
      body: 'Je potřeba heslo, heslová fráze nebo jednorázový kód. Zadáte je do terminálu – vTerminal je nikdy nevidí ani neukládá.',
    },
    hostKeyUnknown: {
      title: '{host} zatím není známý server',
      body: 'ssh v terminálu zobrazí otisk klíče serveru. Porovnejte ho a potvrďte tam – vTerminal klíče serverů nikdy sám nepřijímá.',
    },
    hostKeyChanged: {
      title: 'Klíč serveru {host} se změnil',
      body: 'Může to znamenat, že někdo spojení odposlouchává, proto se vTerminal nepřipojí. Pokud změnu čekáte, odstraňte starý klíč sami (ssh-keygen -R) a zkuste to znovu.',
    },
    unreachable: {
      title: '{host} není dostupný',
      body: 'Zkontrolujte název serveru, síť a VPN a zkuste to znovu.',
    },
    other: {
      title: 'K {host} se nepodařilo připojit',
      body: 'Zkuste to znovu, nebo se přihlaste v terminálu a uvidíte, co ssh potřebuje.',
    },
  },
  terminal: {
    missingRoot:
      'vTerminal: složka {path} na tomto serveru neexistuje, terminál začíná v domovské složce.',
    runMissingFolder:
      'vTerminal: složka {path} na tomto serveru neexistuje, uložený příkaz se nespustil.',
    tmuxMissing: 'vTerminal: na tomto serveru není nainstalovaný tmux, spouští se obyčejný shell.',
    lost: 'Spojení přerušeno',
    ended: 'Vzdálená relace skončila s kódem {code}',
    endedSignal: 'Spojení ukončil signál {signal}',
    reconnect: 'Znovu připojit',
    reconnecting: 'Nové připojení za {seconds} s…',
    reconnectNow: 'Připojit hned',
    cancelReconnect: 'Zastavit',
    gaveUp: 'Automatické připojování skončilo po {count} pokusech.',
    dropHint:
      'Tento terminál běží na {host}. Soubory k nahrání tam přetáhněte do průzkumníka souborů.',
  },
  explorer: {
    title: 'Nepřipojeno k {host}',
    lost: 'Spojení s {host} se přerušilo',
    body: 'Soubory tohoto pracovního prostoru se zobrazí, jakmile bude spojení navázané.',
    connect: 'Připojit',
    connecting: 'Připojování k {host}…',
    signInHint: 'Přihlaste se v právě otevřeném terminálu. Soubory se po připojení zobrazí samy.',
    connected: 'Připojeno k {host}',
    refreshShort: 'Vzdálené složky se neaktualizují průběžně',
    refreshNote:
      'Vzdálené složky se neaktualizují průběžně. Obnoví se, když se vrátíte do okna, po vašich vlastních změnách nebo tlačítkem Obnovit.',
  },
  menu: {
    add: 'Přidat pracovní prostor',
    openFolder: 'Otevřít složku…',
    connectHost: 'Připojit se k serveru SSH…',
    connect: 'Připojit',
    signIn: 'Přihlásit se v terminálu',
    disconnect: 'Odpojit',
    tmux: 'Udržovat vzdálené relace v tmuxu',
  },
  disconnect: {
    message: 'Odpojit se od {host}?',
    detail:
      'Terminály na tomto serveru skončí. Se zapnutým tmuxem jejich vzdálené relace poběží dál.',
    confirm: 'Odpojit',
    cancel: 'Zrušit',
  },
  status: {
    label: 'Spojení SSH k {host}: {state}',
    text: '{host} · {state}',
  },
  remote: {
    gitMissing: 'Na {host} není nainstalovaný git, soubory proto nezobrazují stav v gitu.',
    rgMissing:
      'Na {host} není nainstalovaný ripgrep; hledá se pomocí grep (pomaleji, nejvýš {limit} výsledků).',
    filesCapped: 'Rychlé otevření nabízí prvních {limit} souborů na {host}.',
    findFallback:
      'Na {host} není nainstalovaný ripgrep; rychlé otevření vypisuje soubory pomocí find (soubory .gitignore se neuplatní).',
  },
} satisfies LocaleOf<typeof en>;
