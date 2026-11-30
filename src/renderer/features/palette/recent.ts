/** Recently run palette commands, persisted in state.json (`paletteRecent`). */
import { useWorkspaces } from '../../store/workspace';

const MAX = 6;

export function readRecent(): string[] {
  return (useWorkspaces.getState().paletteRecent ?? []).slice(0, MAX);
}

export function pushRecent(commandId: string): void {
  const current = useWorkspaces.getState().paletteRecent ?? [];
  useWorkspaces.setState({
    paletteRecent: [commandId, ...current.filter((id) => id !== commandId)].slice(0, MAX),
  });
}
