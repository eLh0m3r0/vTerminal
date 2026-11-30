/**
 * The renderer's Content-Security-Policy. Single source used by the build (meta tag) and by the
 * main process (response header of the app protocol), so both layers always agree.
 *
 * - `style-src 'unsafe-inline'`: xterm.js and CodeMirror inject <style> elements at runtime.
 *   Styles cannot execute code; scripts stay restricted to the app's own origin.
 * - `img-src vterm-file:`: previews show local images through main's path-validated file protocol.
 * - Dev mode additionally allows the Vite client: inline React-refresh preamble and the HMR
 *   websocket on localhost. Packaged/built apps never use the dev policy.
 */
export interface CspOptions {
  readonly dev: boolean;
}

export function contentSecurityPolicy({ dev }: CspOptions): string {
  const directives: Record<string, string[]> = {
    'default-src': ["'none'"],
    'script-src': dev ? ["'self'", "'unsafe-inline'"] : ["'self'"],
    'style-src': ["'self'", "'unsafe-inline'"],
    'img-src': ["'self'", 'data:', 'blob:', 'vterm-file:'],
    'font-src': ["'self'", 'data:'],
    'connect-src': dev ? ["'self'", 'ws://localhost:*', 'http://localhost:*'] : ["'self'"],
    'worker-src': ["'self'", 'blob:'],
    'media-src': ["'none'"],
    'object-src': ["'none'"],
    'frame-src': ["'none'"],
    'child-src': ["'none'"],
    'manifest-src': ["'none'"],
    'base-uri': ["'none'"],
    'form-action': ["'none'"],
  };
  return Object.entries(directives)
    .map(([name, values]) => `${name} ${values.join(' ')}`)
    .join('; ');
}
