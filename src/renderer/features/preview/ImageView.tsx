/**
 * Image viewer: fit / actual size / zoom steps (toolbar, ⌘-scroll or pinch, keyboard + − 0 1),
 * checkerboard behind transparency, pixel dimensions, live reload when the file changes.
 */
import { ToolbarOverflow } from '../../components/ToolbarOverflow';
import { useEffect, useRef, useState } from 'react';
import type { Workspace } from '@shared/state/schema';
import { Button, IconButton } from '../../components/Button';
import { useT } from '../../i18n';
import { basename } from '../../workbench/paths';
import { ItemMessage } from '../editor/ItemMessage';
import { watchFile } from '../editor/model';
import { fileUrl } from './fileUrl';
import './preview.css';

const MIN_ZOOM = 0.1;
const MAX_ZOOM = 16;
const STEPS = [MIN_ZOOM, 0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4, 6, 8, MAX_ZOOM] as const;

export function nextZoom(current: number, direction: 1 | -1): number {
  if (direction > 0) return STEPS.find((step) => step > current + 1e-6) ?? MAX_ZOOM;
  return [...STEPS].reverse().find((step) => step < current - 1e-6) ?? MIN_ZOOM;
}

export interface ImageViewProps {
  readonly workspace: Workspace;
  readonly path: string;
  readonly onEditSource?: () => void;
}

export function ImageView({ workspace, path, onEditSource }: ImageViewProps): React.JSX.Element {
  const t = useT();
  const [version, setVersion] = useState(0);
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  /** The file version whose image failed to load (a newer version is tried again). */
  const [failedVersion, setFailedVersion] = useState<number | null>(null);
  const failed = failedVersion === version;
  const [zoom, setZoom] = useState<'fit' | number>('fit');
  const name = basename(path);

  useEffect(
    () =>
      watchFile(workspace.id, path, () => {
        setVersion((current) => current + 1);
      }),
    [workspace.id, path],
  );

  // While fitted, the toolbar shows the scale the image is really drawn at.
  const image = useRef<HTMLImageElement>(null);
  const [fitScale, setFitScale] = useState(1);
  useEffect(() => {
    const element = image.current;
    if (zoom !== 'fit' || !element) return undefined;
    const measure = (): void => {
      if (element.naturalWidth > 0) setFitScale(element.clientWidth / element.naturalWidth);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => {
      observer.disconnect();
    };
  }, [zoom, size]);
  const effective = zoom === 'fit' ? fitScale : zoom;
  const zoomBy = (direction: 1 | -1): void => {
    setZoom((current) => nextZoom(current === 'fit' ? fitScale : current, direction));
  };

  const onKeyDown = (event: React.KeyboardEvent): void => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === '+' || event.key === '=') zoomBy(1);
    else if (event.key === '-') zoomBy(-1);
    else if (event.key === '0') setZoom('fit');
    else if (event.key === '1') setZoom(1);
    else return;
    event.preventDefault();
  };

  const onWheel = (event: React.WheelEvent): void => {
    // Pinch gestures arrive as ctrl+wheel; ⌘+wheel zooms too.
    if (!event.ctrlKey && !event.metaKey) return;
    event.preventDefault();
    zoomBy(event.deltaY < 0 ? 1 : -1);
  };

  return (
    <div className="image-view">
      <div className="preview-toolbar" role="toolbar" aria-label={t('preview.toolbar')}>
        <Button
          variant={zoom === 'fit' ? 'secondary' : 'ghost'}
          aria-pressed={zoom === 'fit'}
          onClick={() => setZoom('fit')}
        >
          {t('preview.image.fit')}
        </Button>
        <Button
          variant={zoom === 1 ? 'secondary' : 'ghost'}
          aria-pressed={zoom === 1}
          data-overflow="narrow"
          onClick={() => setZoom(1)}
        >
          {t('preview.image.actualSize')}
        </Button>
        <IconButton
          icon="minus"
          size="sm"
          label={t('preview.image.zoomOut')}
          onClick={() => zoomBy(-1)}
        />
        <span className="preview-toolbar__value" aria-live="polite">
          {t('preview.image.zoom', { percent: Math.round(effective * 100) })}
        </span>
        <IconButton
          icon="plus"
          size="sm"
          label={t('preview.image.zoomIn')}
          onClick={() => zoomBy(1)}
        />
        <span className="preview-toolbar__spacer" />
        {size && (
          <span className="preview-toolbar__meta" data-image-size data-overflow="narrow">
            {t('preview.image.dimensions', { width: size.width, height: size.height })}
          </span>
        )}
        {onEditSource && (
          <Button variant="ghost" data-overflow="narrow" onClick={onEditSource}>
            {t('preview.image.editSource')}
          </Button>
        )}
        <ToolbarOverflow
          actions={[
            {
              id: 'actual',
              label: t('preview.image.actualSize'),
              checked: zoom === 1,
              run: () => setZoom(1),
            },
            ...(size
              ? [
                  {
                    id: 'size',
                    label: t('preview.image.dimensions', {
                      width: size.width,
                      height: size.height,
                    }),
                    info: true,
                  },
                ]
              : []),
            ...(onEditSource
              ? [{ id: 'source', label: t('preview.image.editSource'), run: onEditSource }]
              : []),
          ]}
        />
      </div>
      {failed ? (
        <ItemMessage icon="warning" title={name} body={t('preview.image.failed')} />
      ) : (
        <div
          className={`image-view__stage${zoom === 'fit' ? ' image-view__stage--fit' : ''}`}
          tabIndex={0}
          aria-label={t('preview.image.label', { name })}
          onKeyDown={onKeyDown}
          onWheel={onWheel}
        >
          <img
            ref={image}
            className="image-view__image"
            src={fileUrl(workspace.id, path, version)}
            alt={name}
            draggable={false}
            style={
              zoom === 'fit' || !size
                ? undefined
                : { width: size.width * effective, height: size.height * effective }
            }
            onLoad={(event) => {
              const image = event.currentTarget;
              setSize({ width: image.naturalWidth, height: image.naturalHeight });
            }}
            onError={() => {
              setFailedVersion(version);
            }}
          />
        </div>
      )}
    </div>
  );
}
