import axios from 'axios';

const previewApi = axios.create({ baseURL: '/api/v1', withCredentials: true });

const state = document.querySelector<HTMLOutputElement>('[data-testid="pdf-preview-state"]');
const viewerHost = document.querySelector<HTMLDivElement>('[data-testid="pdf-viewer-host"]');
const download = document.querySelector<HTMLAnchorElement>('[data-testid="download-original"]');
const params = new URLSearchParams(window.location.search);
const mode = params.get('mode');
const viewerVariant = params.get('viewer') ?? 'sandbox-allow-scripts';
const fileId = params.get('fileId') ?? '00000000-0000-0000-0000-000000000001';
const maxPdfBytes = 20_971_520;

if (!state || !viewerHost || !download) {
  throw new Error('The native PDF preview harness is incomplete.');
}

let objectUrl: string | null = null;
let controller: AbortController | null = null;
let disposed = false;

download.href = `/api/v1/notes/80/files/${fileId}/download`;

function setState(nextState: 'attached' | 'error' | 'fallback', message: string) {
  state!.dataset.state = nextState;
  state!.textContent = message;
}

function showError(code: string, message: string) {
  state!.dataset.errorCode = code;
  viewerHost!.hidden = true;
  viewerHost!.replaceChildren();
  setState('error', message);
}

function isValidPdfBytes(bytes: Uint8Array): boolean {
  if (bytes.length < 8 || bytes.length > maxPdfBytes) return false;
  const header = new TextDecoder('ascii').decode(bytes.slice(0, 5));
  const tailStart = Math.max(0, bytes.length - 1024);
  const tail = new TextDecoder('ascii').decode(bytes.slice(tailStart));
  return header === '%PDF-' && tail.includes('%%EOF');
}

function createViewer(blobUrl: string): HTMLElement {
  let viewer: HTMLIFrameElement | HTMLEmbedElement | HTMLObjectElement;
  switch (viewerVariant) {
    case 'sandbox-allow-scripts': {
      viewer = document.createElement('iframe');
      viewer.setAttribute('sandbox', 'allow-scripts');
      viewer.setAttribute('referrerpolicy', 'no-referrer');
      break;
    }
    case 'sandbox-no-permissions': {
      viewer = document.createElement('iframe');
      viewer.setAttribute('sandbox', '');
      viewer.setAttribute('referrerpolicy', 'no-referrer');
      break;
    }
    case 'sandbox-allow-scripts-same-origin': {
      viewer = document.createElement('iframe');
      viewer.setAttribute('sandbox', 'allow-scripts allow-same-origin');
      viewer.setAttribute('referrerpolicy', 'no-referrer');
      break;
    }
    case 'iframe-unsandboxed': {
      viewer = document.createElement('iframe');
      viewer.setAttribute('referrerpolicy', 'no-referrer');
      break;
    }
    case 'embed': {
      viewer = document.createElement('embed');
      viewer.type = 'application/pdf';
      break;
    }
    case 'object': {
      viewer = document.createElement('object');
      viewer.type = 'application/pdf';
      break;
    }
    default:
      throw new Error('Unknown native PDF viewer variant.');
  }

  viewer.dataset.testid = 'pdf-viewer-element';
  viewer.setAttribute('title', 'PDF attachment preview');
  viewer.dataset.viewerVariant = viewerVariant;
  viewer.addEventListener(
    'load',
    () => {
      viewer.dataset.loadEvent = 'observed';
    },
    { once: true }
  );
  viewer.addEventListener(
    'error',
    () => {
      viewer.dataset.loadError = 'observed';
    },
    { once: true }
  );

  if (viewer instanceof HTMLIFrameElement || viewer instanceof HTMLEmbedElement) {
    viewer.src = blobUrl;
  } else {
    viewer.data = blobUrl;
  }

  viewerHost!.replaceChildren(viewer);
  viewerHost!.hidden = false;
  return viewer;
}

async function createNativePdfPreview(): Promise<void> {
  if (mode === 'unsupported' || (!mode && navigator.pdfViewerEnabled === false)) {
    setState('fallback', 'This browser cannot display PDF previews. Download the original file.');
    return;
  }

  controller = new AbortController();
  try {
    const response = await previewApi.get<Blob>(`/notes/80/files/${fileId}/preview`, {
      responseType: 'blob',
      signal: controller.signal,
    });
    if (disposed || controller.signal.aborted) return;

    const headerMime = String(response.headers['content-type'] ?? '')
      .split(';', 1)[0]
      ?.trim()
      .toLowerCase();
    if (response.status !== 200 || headerMime !== 'application/pdf') {
      showError('invalid-response', 'The PDF preview is unavailable. Download the original file.');
      return;
    }
    if (response.data.type.toLowerCase() !== 'application/pdf') {
      showError('invalid-blob-type', 'The PDF preview is unavailable. Download the original file.');
      return;
    }

    const bytes = new Uint8Array(await response.data.arrayBuffer());
    if (!isValidPdfBytes(bytes)) {
      showError('invalid-pdf-bytes', 'The PDF preview is unavailable. Download the original file.');
      return;
    }

    objectUrl = URL.createObjectURL(response.data);
    state!.dataset.previewBytes = String(response.data.size);
    state!.dataset.viewerVariant = viewerVariant;
    createViewer(objectUrl);
    if (disposed || controller.signal.aborted) return;
    setState('attached', 'PDF Blob attached to native viewer; visible rendering is unverified');
  } catch {
    if (!disposed) {
      showError(
        'preview-unavailable',
        'The PDF preview is unavailable. Download the original file.'
      );
    }
  }
}

void createNativePdfPreview();

window.addEventListener(
  'pagehide',
  () => {
    disposed = true;
    controller?.abort();
    viewerHost?.replaceChildren();
    if (objectUrl) URL.revokeObjectURL(objectUrl);
  },
  { once: true }
);
