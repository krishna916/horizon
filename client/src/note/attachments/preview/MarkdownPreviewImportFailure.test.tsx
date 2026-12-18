import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { lazy } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PreviewIdentity } from './useAttachmentPreview';

const importMocks = vi.hoisted(() => ({
  createMermaid: vi.fn(),
  loadMermaid: vi.fn(),
  mermaidLazy: undefined as unknown,
}));

vi.mock('./previewRendererImports', () => ({
  getMermaidPreviewLazy: () => importMocks.mermaidLazy,
  resetMermaidPreviewLazy: (rejectedRenderer: unknown) => {
    if (importMocks.mermaidLazy === rejectedRenderer) {
      importMocks.mermaidLazy = importMocks.createMermaid();
    }
  },
}));
vi.mock('./mermaidSandbox', () => ({ createMermaidSandbox: vi.fn() }));

import { MarkdownPreview } from './MarkdownPreview';

const identity: PreviewIdentity = {
  noteId: 41,
  fileId: 'ab60a55b-d254-4d3f-a886-2c65fffc51ba',
  sessionEpoch: 7,
  ownerRevision: 3,
  requestGeneration: 1,
};

function LoadedMermaidPreview({
  renderEnabled,
  onSettled,
}: {
  readonly renderEnabled: boolean;
  readonly onSettled: () => void;
}) {
  return (
    <>
      <div data-state={renderEnabled ? 'ready' : 'waiting'}>Diagram renderer loaded</div>
      <button type="button" onClick={onSettled}>
        Finish Mermaid renderer
      </button>
    </>
  );
}

function fencedDiagram(label: string): string {
  return `\`\`\`mermaid\nflowchart TD\nA[${label}] --> B\n\`\`\``;
}

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  importMocks.createMermaid.mockReset().mockImplementation(() => lazy(importMocks.loadMermaid));
  importMocks.mermaidLazy = importMocks.createMermaid();
  importMocks.loadMermaid
    .mockReset()
    .mockRejectedValueOnce(new Error('renderer chunk unavailable'))
    .mockResolvedValue({ default: LoadedMermaidPreview });
});

afterEach(() => vi.restoreAllMocks());

describe('MarkdownPreview embedded renderer import failures', () => {
  it('fails only the imported diagram, releases its queue slot, and retries with a new import', async () => {
    const onFailure = vi.fn();
    let rejectFirstImport: ((error: Error) => void) | undefined;
    importMocks.loadMermaid
      .mockReset()
      .mockImplementationOnce(
        () =>
          new Promise<{ default: typeof LoadedMermaidPreview }>((_resolve, reject) => {
            rejectFirstImport = reject;
          })
      )
      .mockResolvedValue({ default: LoadedMermaidPreview });

    render(
      <MarkdownPreview
        source={
          '# Before import failure\n\nText before.\n\n' +
          fencedDiagram('first') +
          '\n\nText between diagrams.\n\n' +
          fencedDiagram('second') +
          '\n\nText after diagrams.'
        }
        theme="light"
        identity={identity}
        onFailure={onFailure}
      />
    );

    const failedSlot = screen.getByTestId('markdown-mermaid-slot-0');
    const laterSlot = screen.getByTestId('markdown-mermaid-slot-1');
    await waitFor(() => expect(rejectFirstImport).toBeTypeOf('function'));
    const waitingRegion = laterSlot.querySelector('section');
    expect(waitingRegion).toHaveClass('flex', 'min-h-64', 'flex-col', 'gap-4');
    const waitingStatus = waitingRegion?.querySelector('[data-state="waiting"]');
    expect(waitingStatus).toHaveAttribute('role', 'status');
    expect(waitingStatus).toHaveAttribute('aria-live', 'polite');
    expect(waitingStatus).toHaveClass('relative', 'min-h-64');
    expect(waitingStatus).toHaveTextContent('Waiting to render diagram.');

    rejectFirstImport?.(new Error('renderer chunk unavailable'));
    await waitFor(() =>
      expect(failedSlot).toHaveTextContent(/temporarily unavailable.*try again/i)
    );
    const failedRegion = failedSlot.querySelector('section');
    expect(failedRegion).toHaveClass('flex', 'min-h-64', 'flex-col', 'gap-4');
    const failedStatus = failedRegion?.querySelector('[data-state="failed"]');
    expect(failedStatus).toHaveAttribute('role', 'status');
    expect(failedStatus).toHaveAttribute('aria-live', 'polite');
    expect(failedStatus).toHaveClass('mx-auto', 'min-h-64', 'max-w-xl');
    expect(failedStatus).toHaveTextContent('Preview is temporarily unavailable. Try again.');
    expect(
      within(failedStatus as HTMLElement).getByRole('button', { name: 'Retry preview' })
    ).toBeVisible();
    expect(screen.getByRole('heading', { name: 'Before import failure' })).toBeInTheDocument();
    expect(screen.getByText('Text before.')).toBeInTheDocument();
    expect(screen.getByText('Text between diagrams.')).toBeInTheDocument();
    expect(screen.getByText('Text after diagrams.')).toBeInTheDocument();
    await waitFor(() =>
      expect(laterSlot.querySelector('[data-state="ready"]')).toBeInTheDocument()
    );
    expect(onFailure).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Finish Mermaid renderer' }));
    fireEvent.click(screen.getByRole('button', { name: 'Retry preview' }));
    await waitFor(() =>
      expect(failedSlot.querySelector('[data-state="ready"]')).toBeInTheDocument()
    );
    expect(importMocks.createMermaid).toHaveBeenCalledTimes(2);
    expect(importMocks.loadMermaid).toHaveBeenCalledTimes(2);
    expect(onFailure).not.toHaveBeenCalled();
  });
});
