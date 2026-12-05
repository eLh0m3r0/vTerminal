/**
 * English (source of truth). One import per feature file. `enCore` is everything but the
 * Settings texts, which only the (lazily loaded) Settings view and main need: the renderer's
 * initial chunk carries `enCore` and registers `settings` with the Settings chunk (./settings
 * via `@shared/i18n/settingsTexts`).
 */
import access from './access';
import agents from './agents';
import commands from './commands';
import common from './common';
import diff from './diff';
import editor from './editor';
import errors from './errors';
import explorer from './explorer';
import items from './items';
import menu from './menu';
import notices from './notices';
import palette from './palette';
import panes from './panes';
import preview from './preview';
import savedCommands from './savedCommands';
import search from './search';
import sessions from './sessions';
import shell from './shell';
import ssh from './ssh';
import tabs from './tabs';
import terminal from './terminal';
import usage from './usage';
import workspaces from './workspaces';

export const enCore = {
  access,
  agents,
  commands,
  common,
  diff,
  editor,
  errors,
  explorer,
  items,
  menu,
  notices,
  palette,
  panes,
  preview,
  savedCommands,
  search,
  sessions,
  shell,
  ssh,
  tabs,
  terminal,
  usage,
  workspaces,
} as const;
