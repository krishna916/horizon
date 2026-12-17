import { fireEvent, render, screen } from '@testing-library/react';
import { useRef, useState } from 'react';
import { describe, expect, it } from 'vitest';
import { useNoteModal } from './useNoteModal';

function ModalFocusHarness() {
  const [open, setOpen] = useState(false);
  const [openerDisabled, setOpenerDisabled] = useState(false);
  const fallbackRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useNoteModal(
    open,
    () => setOpen(false),
    () => fallbackRef.current?.focus()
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
});
