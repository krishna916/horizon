import { StrictMode, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { MermaidPreview } from '../../src/note/attachments/preview/MermaidPreview';
import type { PreviewIdentity } from '../../src/note/attachments/preview/useAttachmentPreview';

const identity: PreviewIdentity = {
  noteId: 80,
  fileId: 'd31c7fa1-86f4-4c45-a940-a932cc28d32a',
  sessionEpoch: 1,
  ownerRevision: 1,
  requestGeneration: 1,
};

const rootElement = document.getElementById('root');

if (!rootElement) {
  throw new Error('The Mermaid component harness is incomplete.');
}

export function MermaidComponentHarness() {
  const [draft, setDraft] = useState('flowchart TD\n  A[Alpha] --> B[Beta]');
  const [source, setSource] = useState(draft);
  const [theme, setTheme] = useState<'light' | 'dark'>('light');

  return (
    <>
      <label htmlFor="diagram-source">Diagram source</label>
      <textarea
        id="diagram-source"
        rows={6}
        cols={60}
        value={draft}
        onChange={(event) => setDraft(event.currentTarget.value)}
      />
      <label htmlFor="diagram-theme">Theme</label>
      <select
        id="diagram-theme"
        value={theme}
        onChange={(event) => setTheme(event.currentTarget.value === 'dark' ? 'dark' : 'light')}
      >
        <option value="light">Light</option>
        <option value="dark">Dark</option>
      </select>
      <button type="button" onClick={() => setSource(draft)}>
        Update diagram
      </button>
      <MermaidPreview
        source={source}
        theme={theme}
        identity={identity}
        renderEnabled
        onSettled={() => {}}
      />
    </>
  );
}

createRoot(rootElement).render(
  <StrictMode>
    <MermaidComponentHarness />
  </StrictMode>
);
