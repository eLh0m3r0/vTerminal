import * as v from '../../schema';
import type { AppState } from '../../state/schema';
import { defineService, invoke, send } from '../define';

export const stateService = defineService(
  'state',
  {
    load: invoke().returns<AppState>(),
    /** Renderer-owned part of the state; validated in main, written debounced + atomically. */
    save: send(v.unknown()),
  },
  {},
);
