import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useRef, useState } from 'react';
import { describe, expect, it } from 'vitest';
import { useNoteModal } from './useNoteModal';

function ModalFocusHarness({
  initialOpen = false,
  restoreFallbackWhenPreviousFocusIsUnsafe = false,
}: {
  readonly initialOpen?: boolean;
  readonly restoreFallbackWhenPreviousFocusIsUnsafe?: boolean;
}) {
  const [open, setOpen] = useState(initialOpen);
  const [openerDisabled, setOpenerDisabled] = useState(false);
  const fallbackRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useNoteModal(
    open,
    () => setOpen(false),
    () => fallbackRef.current?.focus(),
    restoreFallbackWhenPreviousFocusIsUnsafe
  );

  return (
    <>
      <button type="button" disabled={openerDisabled} onClick={() => setOpen(true)}>
        Open modal
      </button>
      <button type="button" ref={fallbackRef}>
        Files fallback
      </button>
      {open && (
        <dialog ref={dialogRef}>
          <button type="button" data-note-modal-initial-focus>
            Modal action
          </button>
          <button type="button" onClick={() => setOpenerDisabled(true)}>
            Disable opener
          </button>
          <button type="button" onClick={() => setOpen(false)}>
            Close modal
          </button>
        </dialog>
      )}
    </>
  );
}

function BusyModalFocusHarness() {
  const [open, setOpen] = useState(true);
  const [busy, setBusy] = useState(true);
  const dialogRef = useNoteModal(open, () => {
    if (!busy) setOpen(false);
  });

  return (
    <>
      <button type="button" onClick={() => queueMicrotask(() => setBusy(false))}>
        Finish busy work
      </button>
      {open && (
        <dialog ref={dialogRef}>
          <p data-testid="busy-state">{busy ? 'Busy' : 'Ready'}</p>
        </dialog>
      )}
    </>
  );
}

describe('useNoteModal', () => {
  it('uses its fallback when a connected opener became disabled before close', () => {
    render(<ModalFocusHarness />);
    const opener = screen.getByRole('button', { name: 'Open modal' });
    opener.focus();
    fireEvent.click(opener);
    fireEvent.click(screen.getByRole('button', { name: 'Disable opener' }));

    fireEvent.click(screen.getByRole('button', { name: 'Close modal' }));

    expect(opener).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Files fallback' })).toHaveFocus();
  });

  it('returns focus to an enabled opener after close', () => {
    render(<ModalFocusHarness />);
    const opener = screen.getByRole('button', { name: 'Open modal' });
    opener.focus();
    fireEvent.click(opener);

    fireEvent.click(screen.getByRole('button', { name: 'Close modal' }));

    expect(opener).toHaveFocus();
  });

  it('uses the fallback when an opted-in guard opened from document body closes', () => {
    render(<ModalFocusHarness initialOpen restoreFallbackWhenPreviousFocusIsUnsafe />);

    fireEvent.click(screen.getByRole('button', { name: 'Close modal' }));

    expect(screen.getByRole('button', { name: 'Files fallback' })).toHaveFocus();
  });

  it('keeps the body as the prior focus for other Note modals', () => {
    render(<ModalFocusHarness initialOpen />);

    fireEvent.click(screen.getByRole('button', { name: 'Close modal' }));

    expect(screen.getByRole('button', { name: 'Files fallback' })).not.toHaveFocus();
  });

  it('uses the current cancel callback when Escape arrives at a DOM commit', async () => {
    render(<BusyModalFocusHarness />);
    const busyState = screen.getByTestId('busy-state');
    const observer = new MutationObserver(() => {
      observer.disconnect();
      screen
        .getByRole('dialog')
        .dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    observer.observe(busyState, { childList: true, characterData: true, subtree: true });

    fireEvent.click(screen.getByRole('button', { name: 'Finish busy work' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });
});
