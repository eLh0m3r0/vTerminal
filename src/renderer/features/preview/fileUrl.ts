import { FILE_SCHEME } from '@shared/security/requests';

/** URL of a file on a workspace's host for <img> (served by main, images only). */
export function fileUrl(workspaceId: string, path: string, version?: number): string {
  const encoded = path.split('/').map(encodeURIComponent).join('/');
  return `${FILE_SCHEME}://${workspaceId}${encoded}${version ? `?v=${version}` : ''}`;
}
