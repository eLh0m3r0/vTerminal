import { readFile } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import { app, protocol, session, type Session, type WebContents } from 'electron';
import { contentSecurityPolicy } from '@shared/security/csp';
import {
  APP_HOST,
  APP_SCHEME,
  FILE_SCHEME,
  isAllowedRequestUrl,
  type RequestPolicy,
} from '@shared/security/requests';
import type { Logger } from '../log';

/** Chromium features that would phone home. Must run before `ready`. */
export function applyChromiumSwitches(): void {
  const switches = [
    'disable-background-networking',
    'disable-component-update',
    'disable-domain-reliability',
    'disable-client-side-phishing-detection',
    'disable-default-apps',
    'disable-sync',
    'no-pings',
    'no-default-browser-check',
  ];
  for (const name of switches) app.commandLine.appendSwitch(name);
  app.commandLine.appendSwitch(
    'disable-features',
    [
      'AutofillServerCommunication',
      'CertificateTransparencyComponentUpdater',
      'DialMediaRouteProvider',
      'InterestFeedContentSuggestions',
      'MediaRouter',
      'NetworkTimeServiceQuerying',
      'OptimizationHints',
      'SafeBrowsingEnhancedProtection',
      'SpareRendererForSitePerProcess',
      'Translate',
      'UseDnsHttpsSvcb',
    ].join(','),
  );
  app.enableSandbox();
}

/**
 * Switches we refuse to run with: those that disable the renderer sandbox (a hard requirement,
 * SPEC §9) and Chromium's launcher switches, which make the app start its helper processes
 * through any program (`--renderer-cmd-prefix=…`, …) — code that would then run as part of
 * vTerminal. No legitimate use of vTerminal needs them.
 */
const REFUSED_SWITCHES = [
  'no-sandbox',
  'disable-setuid-sandbox',
  'disable-gpu-sandbox',
  'renderer-cmd-prefix',
  'gpu-launcher',
  'utility-cmd-prefix',
  'plugin-launcher',
  'ppapi-plugin-launcher',
  'browser-subprocess-path',
];

export function sandboxDisabledSwitch(): string | null {
  for (const name of REFUSED_SWITCHES) {
    if (app.commandLine.hasSwitch(name)) return name;
  }
  return null;
}

export function registerAppScheme(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: APP_SCHEME,
      privileges: { standard: true, secure: true, supportFetchAPI: true, codeCache: true },
    },
    // Preview file content (handled by services/documents/fileProtocol.ts).
    { scheme: FILE_SCHEME, privileges: { standard: true, secure: true, stream: true } },
  ]);
}

const MIME: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
};

/** Serves the built renderer from `app://vterminal/…` with path validation. */
export function serveAppProtocol(rendererDir: string, logger: Logger): void {
  const root = normalize(rendererDir) + sep;
  const csp = contentSecurityPolicy({ dev: false });
  protocol.handle(APP_SCHEME, async (request) => {
    const url = new URL(request.url);
    if (url.host !== APP_HOST || request.method !== 'GET')
      return new Response(null, { status: 403 });
    const relative = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
    const file = normalize(join(root, relative));
    if (!file.startsWith(root) || relative.includes('\0'))
      return new Response(null, { status: 403 });
    try {
      const body = await readFile(file);
      const type = MIME[extname(file)] ?? 'application/octet-stream';
      const headers: Record<string, string> = {
        'Content-Type': type,
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-cache',
      };
      if (type.startsWith('text/html')) headers['Content-Security-Policy'] = csp;
      return new Response(body, { status: 200, headers });
    } catch (error) {
      logger.warn('app protocol: not found', { path: relative, error: String(error) });
      return new Response(null, { status: 404 });
    }
  });
}

export function hardenSession(target: Session, policy: RequestPolicy, logger: Logger): void {
  target.webRequest.onBeforeRequest((details, callback) => {
    const allowed = isAllowedRequestUrl(details.url, policy);
    if (!allowed) logger.warn('blocked request', { url: details.url.slice(0, 200) });
    callback({ cancel: !allowed });
  });
  target.setPermissionRequestHandler((_contents, _permission, callback) => {
    callback(false);
  });
  target.setPermissionCheckHandler(() => false);
  target.setDevicePermissionHandler(() => false);
  target.setDisplayMediaRequestHandler((_request, callback) => {
    callback({});
  });
  target.setSpellCheckerEnabled(false);
  target.on('will-download', (event) => {
    event.preventDefault();
  });
}

function hardenWebContents(contents: WebContents, logger: Logger): void {
  contents.on('will-navigate', (event, url) => {
    event.preventDefault();
    logger.warn('blocked navigation', { url: url.slice(0, 200) });
  });
  contents.on('will-redirect', (event) => {
    event.preventDefault();
  });
  contents.on('will-attach-webview', (event) => {
    event.preventDefault();
  });
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
}

export function installSecurityHandlers(policy: RequestPolicy, logger: Logger): void {
  hardenSession(session.defaultSession, policy, logger);
  app.on('web-contents-created', (_event, contents) => {
    hardenWebContents(contents, logger);
  });
}
