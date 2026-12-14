import { StrictMode, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import '../../src/index.css';
import { AttachmentPreviewDialog } from '../../src/note/attachments/preview/AttachmentPreviewDialog';
import type {
  PreviewIdentity,
  PreviewPayload,
  PreviewState,
} from '../../src/note/attachments/preview/useAttachmentPreview';
import type { Attachment } from '../../src/note/attachments/types';

interface AttachmentPreviewHarnessApi {
  setMarkdown(source: string): void;
  setMermaid(source: string): void;
  setImage(base64: string, mimeType: string, format: 'PNG' | 'GIF', filename: string): void;
  open(): void;
  close(): void;
}

declare global {
  interface Window {
    __horizonAttachmentPreviewHarness?: AttachmentPreviewHarnessApi;
  }
}

const initialSource = [
  '# Safe preview',
  '',
  '| Item | Status |',
  '| --- | --- |',
  '| Itinerary | Ready |',
  '',
  '- [ ] Visit the museum',
  '',
  '```mermaid',
  'flowchart TD',
  '  A[Start] --> B[Finish]',
  '```',
].join('\n');

const rootElement = document.getElementById('root');
const sourceInput = document.getElementById('markdown-source') as HTMLTextAreaElement | null;
const applyButton = document.getElementById('apply-source') as HTMLButtonElement | null;
const themeSelect = document.getElementById('preview-theme') as HTMLSelectElement | null;
const openButton = document.getElementById('open-preview') as HTMLButtonElement | null;

if (!rootElement || !sourceInput || !applyButton || !themeSelect || !openButton) {
  throw new Error('The attachment preview integration harness is incomplete.');
}

sourceInput.value = initialSource;

export function IntegratedAttachmentPreviewHarness() {
  const [payload, setPayload] = useState<PreviewPayload>({
    kind: 'markdown',
    source: initialSource,
  });
  const [format, setFormat] = useState<Attachment['format']>('MD');
  const [filename, setFilename] = useState('preview.md');
  const [sizeBytes, setSizeBytes] = useState(new TextEncoder().encode(initialSource).byteLength);
  const [generation, setGeneration] = useState(1);
  const [open, setOpen] = useState(true);
  const imageUrlRef = useRef<string | null>(null);
  const identity: PreviewIdentity = useMemo(
    () => ({
      noteId: 80,
      fileId: 'd31c7fa1-86f4-4c45-a940-a932cc28d32a',
      sessionEpoch: 1,
      ownerRevision: 1,
      requestGeneration: generation,
    }),
    [generation]
  );
  const attachment: Attachment = {
    fileId: identity.fileId,
    originalFilename: filename,
    format,
    sizeBytes,
    attachedAt: '2026-12-13T12:00:00Z',
  };
  const state: PreviewState = { status: 'ready', identity, payload };

  useEffect(() => {
    const publish = (
      nextPayload: PreviewPayload,
      nextFormat: Attachment['format'],
      nextName: string,
      nextSize: number
    ) => {
      setPayload(nextPayload);
      setFormat(nextFormat);
      setFilename(nextName);
      setSizeBytes(nextSize);
      setGeneration((current) => current + 1);
      setOpen(true);
    };
    const api: AttachmentPreviewHarnessApi = {
      setMarkdown(nextSource) {
        sourceInput.value = nextSource;
        publish(
          { kind: 'markdown', source: nextSource },
          'MD',
          'preview.md',
          new TextEncoder().encode(nextSource).byteLength
        );
      },
      setMermaid(nextSource) {
        publish(
          { kind: 'mermaid', source: nextSource },
          'MERMAID',
          'diagram.mmd',
          new TextEncoder().encode(nextSource).byteLength
        );
      },
      setImage(base64, mimeType, nextFormat, nextName) {
        if (imageUrlRef.current) URL.revokeObjectURL(imageUrlRef.current);
        const binary = atob(base64);
        const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
        const url = URL.createObjectURL(new Blob([bytes], { type: mimeType }));
        imageUrlRef.current = url;
        publish({ kind: 'image', url }, nextFormat, nextName, bytes.byteLength);
      },
      open() {
        setOpen(true);
      },
      close() {
        setOpen(false);
      },
    };
    window.__horizonAttachmentPreviewHarness = api;

    const applySource = () => api.setMarkdown(sourceInput.value);
    const changeTheme = () => {
      document.documentElement.classList.toggle('dark', themeSelect.value === 'dark');
      setGeneration((current) => current + 1);
    };
    const openPreview = () => api.open();
    applyButton.addEventListener('click', applySource);
    themeSelect.addEventListener('change', changeTheme);
    openButton.addEventListener('click', openPreview);
    changeTheme();

    return () => {
      applyButton.removeEventListener('click', applySource);
      themeSelect.removeEventListener('change', changeTheme);
      openButton.removeEventListener('click', openPreview);
      delete window.__horizonAttachmentPreviewHarness;
      if (imageUrlRef.current) URL.revokeObjectURL(imageUrlRef.current);
    };
  }, []);

  useEffect(() => {
    const generationOutput = document.querySelector<HTMLOutputElement>(
      '[data-testid="harness-generation"]'
    );
    if (generationOutput) generationOutput.value = String(generation);
  }, [generation]);

  return (
    <AttachmentPreviewDialog
      attachment={attachment}
      open={open}
      state={state}
      onClose={() => setOpen(false)}
      onRetry={() => setGeneration((current) => current + 1)}
      downloading={false}
      downloadError={null}
      onDownload={() => undefined}
      onRestoreFallbackFocus={() => openButton.focus()}
    />
  );
}

createRoot(rootElement).render(
  <StrictMode>
    <IntegratedAttachmentPreviewHarness />
  </StrictMode>
);
