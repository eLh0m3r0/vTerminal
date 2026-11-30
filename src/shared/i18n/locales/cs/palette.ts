import type { LocaleOf } from '../../types';
import type en from '../en/palette';

export default {
  label: 'Paleta příkazů',
  placeholder: 'Napište příkaz',
  themePlaceholder: 'Vyberte motiv (šipkami ↑↓ zobrazíte náhled)',
  languagePlaceholder: 'Vyberte jazyk',
  noResults: 'Výrazu „{query}“ neodpovídá žádný příkaz.',
  unavailable: 'Tady není k dispozici',
  groups: {
    recent: 'Nedávno použité',
    commands: 'Příkazy',
    goto: 'Přejít na',
    dark: 'Tmavé motivy',
    light: 'Světlé motivy',
  },
  workspace: 'Pracovní prostor',
  tab: 'Karta v pracovním prostoru {workspace}',
  current: 'Aktuální',
  switchesAppearance: 'Přepne na {appearance} vzhled',
  appearance: { dark: 'tmavý', light: 'světlý' },
  languageSystem: 'Jazyk systému',
  hint: '↑↓ výběr · ↩ spustit · Esc zavřít',
} satisfies LocaleOf<typeof en>;
