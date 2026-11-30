/** The explorer's part of state.json (top-level key `explorer`): expanded folders per workspace. */
import * as v from '../schema';

export const MAX_EXPANDED = 5000;

export const explorerStateSchema = v.object(
  {
    workspaces: v.record(v.object({ expanded: v.array(v.absolutePath(), { max: MAX_EXPANDED }) }), {
      maxKeys: 500,
      key: v.id(),
    }),
  },
  { unknownKeys: 'strip' },
);

export type ExplorerState = v.Infer<typeof explorerStateSchema>;

export const EMPTY_EXPLORER_STATE: ExplorerState = { workspaces: {} };
