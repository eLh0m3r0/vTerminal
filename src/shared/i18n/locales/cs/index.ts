/** Czech. One import per feature file; shape is checked against English. */
import type { LocaleOf } from '../../types';
import type { Messages } from '../en';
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
import settings from './settings';
import shell from './shell';
import ssh from './ssh';
import tabs from './tabs';
import terminal from './terminal';
import usage from './usage';
import workspaces from './workspaces';

export const cs: LocaleOf<Messages> = {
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
  settings,
  shell,
  ssh,
  tabs,
  terminal,
  usage,
  workspaces,
};
