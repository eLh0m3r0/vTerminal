import type { MessageTree } from '../../types';

/** Markdown, image and PDF previews (track M2b). */
export default {
  titleSuffix: '{name} (Preview)',
  mode: {
    label: 'View',
    preview: 'Preview',
    split: 'Side by Side',
    source: 'Source',
  },
  markdown: {
    label: 'Markdown preview of {name}',
    empty: 'This document is empty.',
    remoteImage: 'Remote image not loaded: {url}',
    linkHint: 'Click to open {url} in your browser',
  },
  image: {
    label: 'Image {name}',
    fit: 'Fit',
    actualSize: 'Actual Size',
    zoomIn: 'Zoom In',
    zoomOut: 'Zoom Out',
    zoom: '{percent} %',
    dimensions: '{width} × {height} px',
    failed: 'The image could not be displayed. It may be damaged or in an unsupported format.',
    editSource: 'Edit as Text',
  },
  pdf: {
    label: 'PDF {name}',
    loading: 'Loading PDF…',
    failed: 'The PDF could not be displayed: {message}',
    previous: 'Previous Page',
    next: 'Next Page',
    page: 'Page',
    pageOf: 'of {count}',
    pageLabel: 'Page {page}',
    zoomIn: 'Zoom In',
    zoomOut: 'Zoom Out',
    fitWidth: 'Fit Width',
    zoom: '{percent} %',
    passwordProtected: 'This PDF is password protected and cannot be shown.',
  },
  toolbar: 'Preview toolbar',
  openPreviewOf: 'Open preview of {name}',
} as const satisfies MessageTree;
