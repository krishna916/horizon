import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { NoteImageEntry, NoteImagePhase } from './NoteImageCoordinator';
import { NoteImagesSection } from './NoteImagesSection';

function entry(overrides: Partial<NoteImageEntry> = {}): NoteImageEntry {
  return {
    id: 'image-1',
    filename: 'photo.png',
    sizeBytes: 12,
    phase: 'queued',
    progress: 0,
    fileId: null,
    error: null,
    retryable: false,
    requiresFile: false,
    placeholderVisible: false,
    ...overrides,
  };
}

function renderSection(entries: NoteImageEntry[], disabled = false) {
  const actions = {
    onRetry: vi.fn(),
    onCancel: vi.fn(),
    onReselect: vi.fn(),
    onReselectFile: vi.fn(),
  };
  const view = render(<NoteImagesSection entries={entries} disabled={disabled} {...actions} />);
  return { ...view, actions };
}

describe('NoteImagesSection', () => {
  it('hides the section when there are no active uploads', () => {
    const { rerender } = renderSection([entry({ phase: 'attached' })]);

    expect(screen.queryByRole('region', { name: 'Inline image uploads' })).not.toBeInTheDocument();

    rerender(
      <NoteImagesSection
        entries={[]}
        onRetry={vi.fn()}
        onCancel={vi.fn()}
        onReselect={vi.fn()}
        onReselectFile={vi.fn()}
      />
    );
    expect(screen.queryByRole('region', { name: 'Inline image uploads' })).not.toBeInTheDocument();
  });

  it.each([
    ['queued', 'Waiting to upload'],
    ['hashing', 'Checking image'],
    ['preparing', 'Preparing upload'],
    ['transferring', 'Uploading'],
    ['verifying', 'Verifying image'],
    ['finalizing', 'Saving image in note'],
    ['needs-placement', 'Choose a position'],
    ['needs-file', 'Select the image again'],
    ['attached', 'Added to note'],
    ['failed', 'Upload failed'],
    ['outcome-unknown', 'Checking save status'],
    ['expired', 'Upload expired'],
  ] satisfies Array<[NoteImagePhase, string]>)('shows the %s phase label', (phase, label) => {
    renderSection([entry({ phase })]);

    if (phase === 'attached') {
      expect(
        screen.queryByRole('region', { name: 'Inline image uploads' })
      ).not.toBeInTheDocument();
    } else {
      expect(screen.getByText(label, { exact: false })).toBeInTheDocument();
    }
  });

  it('shows transfer progress and a safe error alert', () => {
    renderSection([
      entry({
        phase: 'transferring',
        progress: 64,
        error: 'The transfer result is unknown.',
      }),
    ]);

    expect(screen.getByText('Uploading · 64%')).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: 'Uploading photo.png' })).toHaveAttribute(
      'value',
      '64'
    );
    expect(screen.getByRole('alert')).toHaveTextContent('The transfer result is unknown.');
  });

  it('reselects an insertion position and a required file', () => {
    const { actions } = renderSection([entry({ phase: 'needs-placement', requiresFile: true })]);

    fireEvent.click(screen.getByRole('button', { name: 'Reinsert at cursor' }));
    expect(actions.onReselect).toHaveBeenCalledWith('image-1');

    const file = new File(['image bytes'], 'photo.png', { type: 'image/png' });
    fireEvent.change(screen.getByLabelText('Select photo.png again'), {
      target: { files: [file] },
    });
    expect(actions.onReselectFile).toHaveBeenCalledWith('image-1', file);
  });

  it('retries retryable failures and keeps uncertain or finalizing requests uncancelable', () => {
    const { actions } = renderSection([
      entry({ id: 'failed', phase: 'failed', retryable: true, error: 'Retry available.' }),
      entry({ id: 'unknown', phase: 'outcome-unknown', retryable: true }),
      entry({ id: 'finalizing', phase: 'finalizing' }),
    ]);

    fireEvent.click(screen.getAllByRole('button', { name: 'Retry' })[0]!);
    expect(actions.onRetry).toHaveBeenCalledWith('failed');
    expect(screen.getAllByRole('button', { name: 'Cancel' })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(actions.onCancel).toHaveBeenCalledWith('failed');
  });

  it('keeps recovery actions on the mapped placeholder when it is still in the editor', () => {
    renderSection([entry({ phase: 'failed', retryable: true, placeholderVisible: true })]);

    const region = screen.getByRole('region', { name: 'Inline image uploads' });
    expect(region.querySelector('p[aria-live="off"]')).toHaveTextContent('Upload failed');
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cancel' })).not.toBeInTheDocument();
  });

  it('disables available actions when the save lane is locked', () => {
    renderSection([entry({ phase: 'failed', retryable: true })], true);

    expect(screen.getByRole('button', { name: 'Retry' })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('button', { name: 'Retry' })).toHaveProperty('disabled', false);
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveProperty('disabled', false);
  });

  it('hands a disappearing image action to the editor body', () => {
    const editorBody = document.createElement('div');
    editorBody.setAttribute('contenteditable', 'true');
    editorBody.setAttribute('role', 'textbox');
    editorBody.setAttribute('aria-label', 'Note content editor');
    document.body.append(editorBody);
    const actions = {
      onRetry: vi.fn(),
      onCancel: vi.fn(),
      onReselect: vi.fn(),
      onReselectFile: vi.fn(),
    };
    render(
      <NoteImagesSection
        entries={[entry({ phase: 'failed', retryable: true })]}
        {...actions}
        onFocusEditor={() => editorBody}
      />
    );
    const retry = screen.getByRole('button', { name: 'Retry' });
    retry.focus();

    fireEvent.click(retry);

    expect(actions.onRetry).toHaveBeenCalledWith('image-1');
    expect(editorBody).toHaveFocus();
    editorBody.remove();
  });

  it('moves a focused image control into the editor when it becomes blocked', () => {
    const editorBody = document.createElement('div');
    editorBody.setAttribute('contenteditable', 'true');
    editorBody.setAttribute('role', 'textbox');
    editorBody.setAttribute('aria-label', 'Note content editor');
    document.body.append(editorBody);
    const actions = {
      onRetry: vi.fn(),
      onCancel: vi.fn(),
      onReselect: vi.fn(),
      onReselectFile: vi.fn(),
    };
    const rendered = render(
      <NoteImagesSection
        entries={[entry({ phase: 'failed', retryable: true })]}
        {...actions}
        onFocusEditor={() => editorBody}
      />
    );
    const retry = screen.getByRole('button', { name: 'Retry' });
    retry.focus();

    rendered.rerender(
      <NoteImagesSection
        entries={[entry({ phase: 'failed', retryable: true })]}
        {...actions}
        disabled
        onFocusEditor={() => editorBody}
      />
    );

    expect(screen.getByRole('button', { name: 'Retry' })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('button', { name: 'Retry' })).toHaveProperty('disabled', false);
    expect(editorBody).toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(actions.onRetry).not.toHaveBeenCalled();
    editorBody.remove();
  });

  it('returns a blocked file-reselect control to the editor and ignores activation', () => {
    const editorBody = document.createElement('div');
    editorBody.setAttribute('contenteditable', 'true');
    editorBody.setAttribute('role', 'textbox');
    document.body.append(editorBody);
    const actions = {
      onRetry: vi.fn(),
      onCancel: vi.fn(),
      onReselect: vi.fn(),
      onReselectFile: vi.fn(),
    };
    render(
      <NoteImagesSection
        entries={[entry({ phase: 'needs-file', requiresFile: true })]}
        disabled
        onFocusEditor={() => editorBody}
        {...actions}
      />
    );
    const input = screen.getByLabelText('Select photo.png again');
    act(() => input.focus());
    expect(editorBody).toHaveFocus();
    fireEvent.click(input);
    fireEvent.change(input, {
      target: { files: [new File(['image bytes'], 'photo.png', { type: 'image/png' })] },
    });

    expect(actions.onReselectFile).not.toHaveBeenCalled();
    expect(editorBody).toHaveFocus();
    editorBody.remove();
  });

  it('hands a focused control to the editor if its image entry disappears', () => {
    const editorBody = document.createElement('div');
    editorBody.setAttribute('contenteditable', 'true');
    editorBody.setAttribute('role', 'textbox');
    document.body.append(editorBody);
    const actions = {
      onRetry: vi.fn(),
      onCancel: vi.fn(),
      onReselect: vi.fn(),
      onReselectFile: vi.fn(),
    };
    const rendered = render(
      <NoteImagesSection
        entries={[entry({ phase: 'failed', retryable: true })]}
        onFocusEditor={() => editorBody}
        {...actions}
      />
    );
    act(() => screen.getByRole('button', { name: 'Retry' }).focus());

    rendered.rerender(
      <NoteImagesSection entries={[]} onFocusEditor={() => editorBody} {...actions} />
    );

    expect(editorBody).toHaveFocus();
    editorBody.remove();
  });

  it('does not hand focus to the editor after the user moves away before removal', () => {
    const editorBody = document.createElement('div');
    editorBody.setAttribute('contenteditable', 'true');
    editorBody.setAttribute('role', 'textbox');
    document.body.append(editorBody);
    const actions = {
      onRetry: vi.fn(),
      onCancel: vi.fn(),
      onReselect: vi.fn(),
      onReselectFile: vi.fn(),
    };
    const rendered = render(
      <>
        <button type="button">Elsewhere</button>
        <NoteImagesSection
          entries={[entry({ phase: 'failed', retryable: true })]}
          onFocusEditor={() => editorBody}
          {...actions}
        />
      </>
    );
    const retry = screen.getByRole('button', { name: 'Retry' });
    const elsewhere = screen.getByRole('button', { name: 'Elsewhere' });
    act(() => retry.focus());
    act(() => elsewhere.focus());

    rendered.rerender(
      <>
        <button type="button">Elsewhere</button>
        <NoteImagesSection entries={[]} onFocusEditor={() => editorBody} {...actions} />
      </>
    );

    expect(elsewhere).toHaveFocus();
    editorBody.remove();
  });
});
