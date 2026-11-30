import type { LocaleOf } from '../../types';
import type en from '../en/access';

export default {
  launch: {
    message: 'Otevřít „{name}“?',
    detail:
      'Jde o program, skript nebo spouštěč, takže se po otevření spustí s vašimi oprávněními. Pokračujte, jen pokud mu důvěřujete.',
    open: 'Otevřít',
  },
} satisfies LocaleOf<typeof en>;
