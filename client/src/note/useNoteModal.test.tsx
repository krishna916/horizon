import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useRef, useState } from 'react';
import { beforeEach, describe, expect, it } from 'vitest';
import { useNoteModal } from './useNoteModal';
import { SessionPrivatePortalContext } from '@/user/session/SessionPrivatePortalContext';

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

function NavigatingModalFocusHarness() {
  const [open, setOpen] = useState(false);
  const dialogRef = useNoteModal(open, () => setOpen(false));

  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Open modal before navigation
      </button>
      {open && (
        <dialog ref={dialogRef}>
          <button
            type="button"
            onClick={() => {
              window.history.pushState({}, '', '/next');
              setOpen(false);
            }}
          >
            Navigate away
          </button>
        </dialog>
      )}
    </>
  );
}

function NewNoteModalFocusHarness({
  promotionMarker,
}: {
  readonly promotionMarker: 'matching' | 'stale' | 'none';
}) {
  const [open, setOpen] = useState(false);
  const dialogRef = useNoteModal(open, () => setOpen(false));

  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Open new Note guard
      </button>
      {open && (
        <dialog ref={dialogRef}>
          <button
            type="button"
            onClick={() => {
              window.history.replaceState(
                promotionMarker === 'none'
                  ? {}
                  : {
                      horizonNotePromotion: {
                        noteId: 123,
                        fromLocationKey:
                          promotionMarker === 'matching' ? 'new-note-key' : 'older-entry-key',
                      },
                    },
                '',
                '/notes/123'
              );
              setOpen(false);
            }}
          >
            Navigate from New note to saved Note
          </button>
        </dialog>
      )}
    </>
  );
}

function SessionModalContent({
  open,
  onCancel,
  disableRemembered,
}: {
  open: boolean;
  onCancel: () => void;
  disableRemembered: boolean;
}) {
  const dialogRef = useNoteModal(open, onCancel);

  return (
    <dialog ref={dialogRef} data-testid="session-modal">
      <button type="button" data-note-modal-initial-focus>
        Initial modal action
      </button>
      <button type="button" aria-label="Remembered modal action" disabled={disableRemembered}>
        Remembered modal action
      </button>
      <button type="button" onClick={onCancel}>
        Close modal
      </button>
    </dialog>
  );
}

function SessionModalFocusHarness() {
  const [open, setOpen] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [disableRemembered, setDisableRemembered] = useState(false);
  const [cancelCount, setCancelCount] = useState(0);

  return (
    <SessionPrivatePortalContext.Provider
      value={{ portalContainer: null, privateContentHidden: hidden }}
    >
      <button type="button" onClick={() => setOpen(true)}>
        Open session modal
      </button>
      <button type="button" data-testid="session-retry">
        Retry session verification
      </button>
      <button type="button" onClick={() => setHidden(true)}>
        Hide private content
      </button>
      <button type="button" onClick={() => setHidden(false)}>
        Show private content
      </button>
      <button type="button" onClick={() => setOpen(false)}>
        Close modal state
      </button>
      <button type="button" onClick={() => setDisableRemembered(true)}>
        Disable remembered action
      </button>
      <output data-testid="modal-open-state">{String(open)}</output>
      <output data-testid="modal-cancel-count">{String(cancelCount)}</output>
      <SessionModalContent
        open={open}
        disableRemembered={disableRemembered}
        onCancel={() => {
          setCancelCount((count) => count + 1);
          setOpen(false);
        }}
      />
      {disableRemembered && <output>Remembered action disabled</output>}
    </SessionPrivatePortalContext.Provider>
  );
}

describe('useNoteModal', () => {
  beforeEach(() => {
    window.history.replaceState({}, '', '/');
  });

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

  it('suspends a Note modal during private verification and restores its focused control', async () => {
    render(<SessionModalFocusHarness />);
    const opener = screen.getByRole('button', { name: 'Open session modal' });
    opener.focus();
    fireEvent.click(opener);
    const dialog = screen.getByTestId('session-modal');
    const remembered = screen.getByRole('button', { name: 'Remembered modal action' });
    await waitFor(() => expect(dialog).toHaveAttribute('open'));
    remembered.focus();

    fireEvent.click(screen.getByRole('button', { name: 'Hide private content' }));
    await waitFor(() => expect(dialog).not.toHaveAttribute('open'));
    const retry = screen.getByTestId('session-retry');
    retry.focus();
    fireEvent.keyDown(retry, { key: 'Escape', code: 'Escape' });
    expect(screen.getByTestId('modal-open-state')).toHaveTextContent('true');
    expect(screen.getByTestId('modal-cancel-count')).toHaveTextContent('0');

    fireEvent.click(screen.getByRole('button', { name: 'Show private content' }));
    await waitFor(() => expect(dialog).toHaveAttribute('open'));
    await waitFor(() => expect(remembered).toHaveFocus());

    fireEvent.click(screen.getByRole('button', { name: 'Close modal' }));
    await waitFor(() => expect(opener).toHaveFocus());
  });

  it('uses its initial control again when the remembered control is disabled during verification', async () => {
    render(<SessionModalFocusHarness />);
    const opener = screen.getByRole('button', { name: 'Open session modal' });
    fireEvent.click(opener);
    const dialog = screen.getByTestId('session-modal');
    const remembered = screen.getByRole('button', { name: 'Remembered modal action' });
    await waitFor(() => expect(dialog).toHaveAttribute('open'));
    remembered.focus();

    fireEvent.click(screen.getByRole('button', { name: 'Hide private content' }));
    await waitFor(() => expect(dialog).not.toHaveAttribute('open'));
    fireEvent.click(screen.getByRole('button', { name: 'Disable remembered action' }));
    fireEvent.click(screen.getByRole('button', { name: 'Show private content' }));

    const initial = screen.getByRole('button', { name: 'Initial modal action' });
    await waitFor(() => expect(initial).toHaveFocus());
  });

  it('does not restore an opener when a Note modal closes while private content is hidden', async () => {
    render(<SessionModalFocusHarness />);
    const opener = screen.getByRole('button', { name: 'Open session modal' });
    opener.focus();
    fireEvent.click(opener);
    const dialog = screen.getByTestId('session-modal');
    await waitFor(() => expect(dialog).toHaveAttribute('open'));
    fireEvent.click(screen.getByRole('button', { name: 'Hide private content' }));
    await waitFor(() => expect(dialog).not.toHaveAttribute('open'));
    const retry = screen.getByTestId('session-retry');
    retry.focus();

    fireEvent.click(screen.getByRole('button', { name: 'Close modal state' }));

    await waitFor(() => expect(screen.getByTestId('modal-open-state')).toHaveTextContent('false'));
    expect(retry).toHaveFocus();
    expect(opener).not.toHaveFocus();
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

  it('does not restore a connected opener after its page has changed', () => {
    render(<NavigatingModalFocusHarness />);
    const opener = screen.getByRole('button', { name: 'Open modal before navigation' });
    opener.focus();
    fireEvent.click(opener);

    fireEvent.click(screen.getByRole('button', { name: 'Navigate away' }));

    expect(opener).not.toHaveFocus();
  });

  it('restores focus after an explicitly marked new Note promotion', () => {
    window.history.replaceState({ __TSR_key: 'new-note-key' }, '', '/notes/new');
    render(<NewNoteModalFocusHarness promotionMarker="matching" />);
    const opener = screen.getByRole('button', { name: 'Open new Note guard' });
    opener.focus();
    fireEvent.click(opener);

    fireEvent.click(screen.getByRole('button', { name: 'Navigate from New note to saved Note' }));

    expect(opener).toHaveFocus();
  });

  it('does not treat a path-only navigation from New note as a promotion', () => {
    window.history.replaceState({ __TSR_key: 'new-note-key' }, '', '/notes/new');
    render(<NewNoteModalFocusHarness promotionMarker="none" />);
    const opener = screen.getByRole('button', { name: 'Open new Note guard' });
    opener.focus();
    fireEvent.click(opener);

    fireEvent.click(screen.getByRole('button', { name: 'Navigate from New note to saved Note' }));

    expect(opener).not.toHaveFocus();
  });

  it('does not accept a promotion marker from another New note history entry', () => {
    window.history.replaceState({ __TSR_key: 'new-note-key' }, '', '/notes/new');
    render(<NewNoteModalFocusHarness promotionMarker="stale" />);
    const opener = screen.getByRole('button', { name: 'Open new Note guard' });
    opener.focus();
    fireEvent.click(opener);

    fireEvent.click(screen.getByRole('button', { name: 'Navigate from New note to saved Note' }));

    expect(opener).not.toHaveFocus();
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
