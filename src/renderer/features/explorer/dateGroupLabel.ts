import type { DateGroup } from '@shared/explorer/dates';
import type { Locale, Translate } from '@shared/i18n';

/** Header text of a date group: Finder's words, a month's name ("September") or the year. */
export function dateGroupLabel(group: DateGroup, t: Translate, locale: Locale): string {
  switch (group.kind) {
    case 'today':
      return t('explorer.groups.today');
    case 'yesterday':
      return t('explorer.groups.yesterday');
    case 'previous7':
      return t('explorer.groups.previousDays', { count: 7 });
    case 'previous30':
      return t('explorer.groups.previousDays', { count: 30 });
    case 'none':
      return t('explorer.groups.none');
    case 'month': {
      const name = new Intl.DateTimeFormat(locale, { month: 'long' }).format(
        new Date(group.year, group.month, 1),
      );
      // Czech month names are lower case; a header starts with a capital.
      return name.charAt(0).toLocaleUpperCase(locale) + name.slice(1);
    }
    case 'year':
      return String(group.year);
  }
}
