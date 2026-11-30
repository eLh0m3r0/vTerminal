import type { MessageTree } from '../../types';

/** Diff items: working tree vs HEAD, and unsaved buffer vs disk (track M2b). */
export default {
  title: {
    head: '{name} (Changes)',
    disk: '{name} (Unsaved ↔ Disk)',
  },
  label: 'Changes in {name}',
  side: {
    head: 'HEAD',
    workingTree: 'Working Tree',
    disk: 'On Disk',
    buffer: 'Your Unsaved Version',
  },
  layout: {
    label: 'Diff layout',
    split: 'Side by Side',
    unified: 'Unified',
  },
  state: {
    loading: 'Loading changes…',
    notARepo: 'This file is not inside a git repository, so there is nothing to compare it with.',
    noGit: 'git is not available on this machine.',
    added: 'New file — it is not part of HEAD yet.',
    deleted: 'This file was deleted in the working tree.',
    binary: 'Binary files cannot be compared.',
    identical: 'No changes against HEAD.',
    identicalDisk: 'Your version and the file on disk are identical.',
    failed: 'The changes could not be loaded: {message}',
    notOpen: 'The file is not open in an editor anymore.',
    tooLarge: 'The file is too large to compare.',
  },
  stats: '+{added} −{removed}',
  openFile: 'Open File',
  useDisk: 'Discard Mine',
  keepMine: 'Keep Mine',
} as const satisfies MessageTree;
