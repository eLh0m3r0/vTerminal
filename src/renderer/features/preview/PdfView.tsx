/**
 * PDF viewer on pdf.js (lazy chunk, bundled worker, no network: the file's bytes come from the
 * workspace Host over IPC; no font/cMap/wasm downloads are configured). Page navigation and zoom
 * (fit width, steps) in the toolbar.
 *
 * Virtualised, so a 500-page PDF costs what a few pages cost: only the first page's size is read
 * before the first paint (every other page is assumed to be that size), pages are laid out by
 * computed offsets, and only pages within about one screen of the viewport are mounted — each
 * with its canvas, released (and its pdf.js page cleaned up) when it scrolls away. A page whose
 * real size differs reports it when it renders; pages above the viewport keep it still.
 */
import { ToolbarOverflow } from '../../components/ToolbarOverflow';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  GlobalWorkerOptions,
  getDocument,
  type PDFDocumentLoadingTask,
  type PDFDocumentProxy,
  type PDFPageProxy,
  type RenderTask,
} from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type { Workspace } from '@shared/state/schema';
import { Button, IconButton } from '../../components/Button';
import { bridge, call } from '../../ipc';
import { useT } from '../../i18n';
import { basename } from '../../workbench/paths';
import { ItemMessage } from '../editor/ItemMessage';
import { watchFile } from '../editor/model';
import { nextZoom } from './ImageView';
import './preview.css';
import { errorDetail, userMessage } from '../../workbench/errors';

GlobalWorkerOptions.workerSrc = workerUrl;

export interface PageSize {
  readonly width: number;
  readonly height: number;
}

type Phase =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly pdf: PDFDocumentProxy; readonly estimate: PageSize }
  | {
      readonly kind: 'failed';
      readonly message: string;
      readonly detail: string;
      readonly password: boolean;
    };

const PAGE_GAP = 12;
/**
 * Largest canvas backing store (pixels): an A4 page at 1600 % on a Retina screen would need
 * ≈ 500 MB per canvas and exceed what Chromium can allocate (blank page).
 */
export const MAX_CANVAS_PIXELS = 2 ** 25;
/** Room for the page shadow, so fit width never needs a horizontal scrollbar. */
const FIT_SLACK = 4;

/** Top of each page (and the total height) for the given page heights at `scale`. */
export function pageOffsets(
  heights: readonly number[],
  scale: number,
): { tops: number[]; total: number } {
  const tops: number[] = [];
  let top = PAGE_GAP;
  for (const height of heights) {
    tops.push(top);
    top += height * scale + PAGE_GAP;
  }
  return { tops, total: top };
}

/** Index of the last page whose top is at or above `y` (0 for y above the first page). */
export function pageAt(tops: readonly number[], y: number): number {
  let low = 0;
  let high = tops.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if ((tops[middle] ?? 0) <= y) low = middle;
    else high = middle - 1;
  }
  return Math.max(0, low);
}

function PdfPage({
  pdf,
  index,
  size,
  scale,
  top,
  onSize,
}: {
  readonly pdf: PDFDocumentProxy;
  readonly index: number;
  readonly size: PageSize;
  readonly scale: number;
  readonly top: number;
  readonly onSize: (index: number, size: PageSize) => void;
}): React.JSX.Element {
  const t = useT();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [page, setPage] = useState<PDFPageProxy | null>(null);
  /** Whether the canvas holds a rendering (at any scale): zooming then only stretches it. */
  const painted = useRef(false);

  // The page itself: fetched once per document; its resources go back when the page unmounts.
  useEffect(() => {
    let cancelled = false;
    let loaded: PDFPageProxy | null = null;
    pdf.getPage(index + 1).then(
      (proxy) => {
        loaded = proxy;
        if (cancelled) {
          proxy.cleanup();
          return;
        }
        const natural = proxy.getViewport({ scale: 1 });
        onSize(index, { width: natural.width, height: natural.height });
        setPage(proxy);
      },
      () => {
        // The document was replaced or destroyed meanwhile (file changed): nothing to show.
      },
    );
    return () => {
      cancelled = true;
      loaded?.cleanup();
    };
  }, [pdf, index, onSize]);

  // Rendering: the first right away, after a zoom change when the renderer is idle (until then
  // the previous rendering is stretched by CSS). The backing store never exceeds
  // MAX_CANVAS_PIXELS: beyond that CSS scales a sharper-than-screen-resolution rendering up.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !page) return undefined;
    let task: RenderTask | null = null;
    const render = (): void => {
      const natural = page.getViewport({ scale: 1 });
      const ratio = window.devicePixelRatio || 1;
      const wanted = scale * ratio;
      const limit = Math.sqrt(MAX_CANVAS_PIXELS / Math.max(1, natural.width * natural.height));
      const viewport = page.getViewport({ scale: Math.min(wanted, limit) });
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      task = page.render({ canvas, viewport });
      task.promise.then(
        () => {
          painted.current = true;
        },
        () => undefined,
      );
    };
    if (!painted.current) {
      render();
      return () => {
        task?.cancel();
      };
    }
    const idle = window.requestIdleCallback(render, { timeout: 250 });
    return () => {
      window.cancelIdleCallback(idle);
      task?.cancel();
    };
  }, [page, scale]);

  // Give the backing store back on unmount rather than when the element is collected.
  useEffect(() => {
    const canvas = canvasRef.current;
    return () => {
      if (!canvas) return;
      canvas.width = 0;
      canvas.height = 0;
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      className="pdf-view__page"
      data-page={index + 1}
      aria-label={t('preview.pdf.pageLabel', { page: index + 1 })}
      role="img"
      style={{ top, width: size.width * scale, height: size.height * scale }}
    />
  );
}

export function PdfView({
  workspace,
  path,
}: {
  readonly workspace: Workspace;
  readonly path: string;
}): React.JSX.Element {
  const t = useT();
  const [phase, setPhase] = useState<Phase>({ kind: 'loading' });
  const [version, setVersion] = useState(0);
  const [zoom, setZoom] = useState<'fit' | number>('fit');
  const [page, setPage] = useState(1);
  const [viewport, setViewport] = useState({ width: 0, height: 0, top: 0 });
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
  /** The same element, for scroll position changes (state values must not be mutated). */
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const attachScroller = useCallback((element: HTMLDivElement | null) => {
    scrollerRef.current = element;
    setScroller(element);
  }, []);
  /** Real sizes of the pages rendered so far (others are assumed to be the first page's size). */
  const [known, setKnown] = useState<ReadonlyMap<number, PageSize>>(new Map());
  /** The loading task of the document on screen (destroyed when replaced or on unmount). */
  const shown = useRef<PDFDocumentLoadingTask | null>(null);
  const name = basename(path);

  useEffect(
    () =>
      watchFile(workspace.id, path, () => {
        setVersion((current) => current + 1);
      }),
    [workspace.id, path],
  );

  useEffect(() => {
    let cancelled = false;
    let task: PDFDocumentLoadingTask | null = null;
    const load = async (): Promise<void> => {
      try {
        const bytes = await call(bridge.documents.readBytes(workspace.id, path));
        task = getDocument({
          data: bytes,
          useSystemFonts: true,
          disableAutoFetch: true,
          disableStream: true,
          enableXfa: false,
        });
        const pdf = await task.promise;
        const first = (await pdf.getPage(1)).getViewport({ scale: 1 });
        if (cancelled) return;
        // The new document is shown first; the one it replaces (its pages still mounted until
        // this render commits) is destroyed after that, never under them.
        const previous = shown.current;
        shown.current = task;
        task = null;
        setKnown(new Map());
        setPhase({ kind: 'ready', pdf, estimate: { width: first.width, height: first.height } });
        if (previous) window.setTimeout(() => void previous.destroy(), 0);
      } catch (error) {
        if (cancelled) return;
        // No document on screen any more: the previous one can go.
        const previous = shown.current;
        shown.current = null;
        if (previous) window.setTimeout(() => void previous.destroy(), 0);
        const password = error instanceof Error && error.name === 'PasswordException';
        setPhase({
          kind: 'failed',
          message: userMessage(error),
          detail: errorDetail(error),
          password,
        });
      }
    };
    void load();
    return () => {
      cancelled = true;
      // Only a load still in progress; the shown document stays until replaced or unmounted.
      void task?.destroy();
    };
  }, [workspace.id, path, version]);

  useEffect(
    () => () => {
      void shown.current?.destroy();
      shown.current = null;
    },
    [],
  );

  useLayoutEffect(() => {
    if (!scroller) return undefined;
    const measure = (): void => {
      setViewport({
        width: scroller.clientWidth,
        height: scroller.clientHeight,
        top: scroller.scrollTop,
      });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(scroller);
    return () => {
      observer.disconnect();
    };
  }, [scroller]);

  const ready = phase.kind === 'ready' ? phase : null;
  const count = ready?.pdf.numPages ?? 0;
  const sizes = useMemo(() => {
    if (!ready) return [];
    return Array.from({ length: count }, (_, i) => known.get(i) ?? ready.estimate);
  }, [ready, count, known]);
  const widest = Math.max(
    1,
    ...[...known.values(), ready?.estimate ?? { width: 1 }].map((s) => s.width),
  );
  const fitScale =
    viewport.width > 0 ? Math.max(0.1, (viewport.width - 2 * PAGE_GAP - FIT_SLACK) / widest) : 1;
  const scale = zoom === 'fit' ? fitScale : zoom;
  const { tops, total } = useMemo(
    () =>
      pageOffsets(
        sizes.map((size) => size.height),
        scale,
      ),
    [sizes, scale],
  );

  // Keeps what the user is looking at in place when a page above it turns out taller/shorter.
  const latest = useRef({ tops, scale, sizes });
  // A new scale (zoom, or fit width after a wider page appeared) keeps the page under the top
  // edge where it was, instead of the same pixel offset (which is another page by then).
  useLayoutEffect(() => {
    const element = scrollerRef.current;
    const before = latest.current;
    if (!element || before.scale === scale || before.tops.length !== tops.length) return;
    const index = pageAt(before.tops, element.scrollTop);
    const within = (element.scrollTop - (before.tops[index] ?? 0)) / before.scale;
    element.scrollTop = (tops[index] ?? 0) + within * scale;
  }, [scale, tops]);
  useLayoutEffect(() => {
    latest.current = { tops, scale, sizes };
  }, [tops, scale, sizes]);
  const onSize = useCallback((index: number, size: PageSize) => {
    const current = latest.current;
    const before = current.sizes[index];
    if (!before || (before.width === size.width && before.height === size.height)) {
      setKnown((map) => (map.has(index) ? map : new Map(map).set(index, size)));
      return;
    }
    const top = current.tops[index] ?? 0;
    const delta = (size.height - before.height) * current.scale;
    const element = scrollerRef.current;
    if (element && top + before.height * current.scale <= element.scrollTop)
      element.scrollTop += delta;
    setKnown((map) => new Map(map).set(index, size));
  }, []);

  if (phase.kind === 'loading')
    return <ItemMessage icon="preview" busy title={t('preview.pdf.loading')} />;
  if (phase.kind === 'failed') {
    return (
      <ItemMessage
        icon="warning"
        tone="danger"
        title={name}
        body={
          phase.password
            ? t('preview.pdf.passwordProtected')
            : t('preview.pdf.failed', { message: phase.message })
        }
        {...(phase.password ? {} : { detail: phase.detail })}
      />
    );
  }

  const { pdf } = phase;
  // Mounted pages: the viewport plus one screen above and below.
  const margin = Math.max(viewport.height, 400);
  const first = pageAt(tops, viewport.top - margin);
  const last = pageAt(tops, viewport.top + viewport.height + margin);
  const mounted: number[] = [];
  for (let i = first; i <= last && i < count; i++) mounted.push(i);
  const trackWidth =
    Math.max(...mounted.map((i) => (sizes[i]?.width ?? 0) * scale), 0) + 2 * PAGE_GAP;

  const goTo = (target: number): void => {
    const pageNumber = Math.max(1, Math.min(count, target));
    setPage(pageNumber);
    const element = scrollerRef.current;
    if (element) element.scrollTop = (tops[pageNumber - 1] ?? 0) - PAGE_GAP;
  };

  const onScroll = (): void => {
    if (!scroller) return;
    setViewport((current) =>
      current.top === scroller.scrollTop ? current : { ...current, top: scroller.scrollTop },
    );
    const current = pageAt(tops, scroller.scrollTop + scroller.clientHeight / 3) + 1;
    if (page !== current) setPage(current);
  };

  return (
    <div className="pdf-view">
      <div className="preview-toolbar" role="toolbar" aria-label={t('preview.toolbar')}>
        <IconButton
          icon="chevronUp"
          size="sm"
          data-overflow="tight"
          label={t('preview.pdf.previous')}
          disabled={page <= 1}
          onClick={() => goTo(page - 1)}
        />
        <IconButton
          icon="chevronDown"
          size="sm"
          data-overflow="tight"
          label={t('preview.pdf.next')}
          disabled={page >= count}
          onClick={() => goTo(page + 1)}
        />
        <label className="preview-toolbar__page">
          <span className="visually-hidden">{t('preview.pdf.page')}</span>
          <input
            className="preview-toolbar__input"
            type="number"
            min={1}
            max={count}
            value={page}
            aria-label={t('preview.pdf.page')}
            onChange={(event) => {
              const value = Number(event.target.value);
              if (Number.isFinite(value)) goTo(value);
            }}
          />
          <span data-overflow="tight">{t('preview.pdf.pageOf', { count })}</span>
        </label>
        <span className="preview-toolbar__spacer" />
        <Button
          variant={zoom === 'fit' ? 'secondary' : 'ghost'}
          aria-pressed={zoom === 'fit'}
          data-overflow="narrow"
          onClick={() => setZoom('fit')}
        >
          {t('preview.pdf.fitWidth')}
        </Button>
        <IconButton
          icon="minus"
          size="sm"
          label={t('preview.pdf.zoomOut')}
          onClick={() => setZoom(nextZoom(scale, -1))}
        />
        <span className="preview-toolbar__value">
          {t('preview.pdf.zoom', { percent: Math.round(scale * 100) })}
        </span>
        <IconButton
          icon="plus"
          size="sm"
          label={t('preview.pdf.zoomIn')}
          onClick={() => setZoom(nextZoom(scale, 1))}
        />
        <ToolbarOverflow
          actions={[
            {
              id: 'fit',
              label: t('preview.pdf.fitWidth'),
              checked: zoom === 'fit',
              run: () => setZoom('fit'),
            },
            {
              id: 'previous',
              label: t('preview.pdf.previous'),
              enabled: page > 1,
              run: () => goTo(page - 1),
            },
            {
              id: 'next',
              label: t('preview.pdf.next'),
              enabled: page < count,
              run: () => goTo(page + 1),
            },
          ]}
        />
      </div>
      <div
        ref={attachScroller}
        className="pdf-view__scroll"
        tabIndex={0}
        aria-label={t('preview.pdf.label', { name })}
        onScroll={onScroll}
      >
        <div className="pdf-view__track" style={{ height: total, minWidth: trackWidth }}>
          {mounted.map((index) => (
            <PdfPage
              key={`${version}-${index}`}
              pdf={pdf}
              index={index}
              size={sizes[index] ?? phase.estimate}
              scale={scale}
              top={tops[index] ?? 0}
              onSize={onSize}
            />
          ))}
        </div>
      </div>
    </div>
  );
}
