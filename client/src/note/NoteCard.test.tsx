import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useLayoutEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { NoteSummary } from './types';
import { NoteCard } from './NoteCard';
import { NoteFocusProvider, useNoteFocus } from './NoteFocusContext';
import { useFocusHandoff } from '@/lib/useFocusHandoff';

const lifecycle = vi.hoisted(() => ({
  ownerId: 12,
  run: vi.fn(async () => null),
  stateFor: vi.fn(() => ({ pending: false, error: null, retry: vi.fn() })),
}));

vi.mock('./NoteLifecycleProvider', () => ({
  useNoteLifecycle: () => lifecycle,
}));

vi.mock('@tanstack/react-router', () => ({
  Link: ({
    to,
    params,
    children,
    className,
  }: {
    to: string;
    params?: Record<string, string>;
    children: ReactNode;
    className?: string;
  }) => (
    <a href={to.replace('$id', params?.id ?? '')} className={className}>
      {children}
    </a>
  ),
}));

const summary = (overrides: Partial<NoteSummary> = {}): NoteSummary => ({
  id: 7,
  title: 'Trip notes',
  preview: {
    type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Train leaves at nine.' }] }],
  },
  tags: [],
  attachmentCount: 0,
  imageCount: 0,
  version: 1,
  inbox: false,
  archivedAt: null,
  createdAt: '2026-11-08T10:00:00Z',
  updatedAt: '2026-11-09T10:00:00Z',
  ...overrides,
});

function TestNoteFocusOwner({ children }: { readonly children: ReactNode }) {
  const noteFocus = useNoteFocus();
  const { request } = useFocusHandoff();

  useLayoutEffect(
    () =>
      noteFocus?.registerWorkspaceFocus((candidateNoteIds, origin) => {
        const activeElement = document.activeElement;
        if (
          activeElement !== origin &&
          !(activeElement === document.body && origin !== null && !origin.isConnected)
        )
          return;

        request(() => {
          for (const noteId of candidateNoteIds) {
            const target = document.querySelector<HTMLElement>(
              `[data-note-id="${noteId}"] a[href]`
            );
            if (target) return target;
          }
          return null;
        });
      }),
    [noteFocus, request]
  );

  return children;
}

function renderWithNoteFocus(ui: ReactNode) {
  return render(
    <NoteFocusProvider>
      <TestNoteFocusOwner>{ui}</TestNoteFocusOwner>
    </NoteFocusProvider>
  );
}

describe('NoteCard', () => {
  // @covers AC-70.4
  it('shows a file count for attachment-only notes when files are committed', () => {
    render(<NoteCard note={summary({ title: null, preview: null, attachmentCount: 3 })} />);

    expect(screen.getByLabelText('3 attached files')).toBeInTheDocument();
    expect(screen.queryByLabelText('0 attached files')).toBeNull();
  });

  // @covers AC-70.4
  it('opens the canonical full-page route as a keyboard-focusable link', () => {
    render(<NoteCard note={summary()} />);
    const link = screen.getByRole('link', { name: /Trip notes/ });
    expect(link).toHaveAttribute('href', '/notes/7');
    link.focus();
    expect(link).toHaveFocus();
    expect(link).toHaveTextContent('Train leaves at nine.');
    expect(link).not.toContainElement(screen.queryByRole('button'));
  });

  // @covers AC-100.2
  it('keeps long mobile card titles available through the full note link name', () => {
    const title = 'Issue 100 mobile itinerary details '.repeat(5).trimEnd();
    render(<NoteCard note={summary({ title })} />);

    const link = screen.getByRole('link', { name: new RegExp(title) });
    expect(link).toHaveAttribute('href', '/notes/7');
    expect(screen.getByText(title)).toBeInTheDocument();
  });

  // @covers AC-70.5
  it.each([null, ' '])(
    'uses a display-only title fallback for %s and renders no invented metadata',
    (title) => {
      const note = Object.freeze(summary({ title, preview: null }));
      const { container } = render(<NoteCard note={note} />);

      expect(screen.getByRole('heading', { name: 'Untitled note' })).toBeInTheDocument();
      expect(note.title).toBe(title);
      expect(screen.getByRole('link')).toHaveAttribute('href', '/notes/7');
      expect(container.querySelector('img')).toBeNull();
      expect(
        screen.getByRole('button', { name: 'More actions for Untitled note' })
      ).toBeInTheDocument();
      expect(screen.queryByText(/tag|file/i)).toBeNull();
      expect(container.querySelector('article[data-note-row]')).toBeInTheDocument();
    }
  );

  // @covers AC-70.4
  it('shows the first two Tags in stable order with an overflow count inside the linked card', () => {
    render(
      <NoteCard
        note={summary({
          tags: [
            { id: 4, name: 'Travel' },
            { id: 2, name: 'books' },
            { id: 3, name: 'Work' },
            { id: 1, name: 'Art' },
          ],
        })}
      />
    );

    const link = screen.getByRole('link', { name: /Trip notes/ });
    expect(link).toHaveAttribute('href', '/notes/7');
    expect(link).toHaveTextContent('Art');
    expect(link).toHaveTextContent('books');
    expect(link).toHaveTextContent('+2');
    expect(link).not.toHaveTextContent('Travel');
    expect(link).not.toHaveTextContent('Work');
    expect(link.querySelector('time')).toHaveTextContent(/Updated/);
    expect(link.className).toContain('max-h-[440px]');
  });

  it('keeps lifecycle actions outside the note link and archives without opening the note', async () => {
    lifecycle.run.mockClear();
    let resolveArchive!: (result: { kind: 'note' }) => void;
    const pendingArchive = new Promise<{ kind: 'note' }>((resolve) => {
      resolveArchive = resolve;
    });
    lifecycle.run.mockReturnValueOnce(pendingArchive as never);
    renderWithNoteFocus(
      <ul>
        <li data-note-row>
          <NoteCard note={summary()} />
        </li>
        <li data-note-row>
          <NoteCard note={summary({ id: 8, title: 'Next note' })} />
        </li>
      </ul>
    );
    const link = screen.getByRole('link', { name: /Trip notes/ });
    const menu = screen.getByRole('button', { name: 'More actions for Trip notes' });
    expect(link).not.toContainElement(menu);

    fireEvent.keyDown(menu, { key: 'Enter' });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Archive' }));

    await waitFor(() =>
      expect(lifecycle.run).toHaveBeenCalledWith(
        12,
        { id: 7, version: 1, archivedAt: null },
        'archive'
      )
    );
    await waitFor(() => expect(menu).toHaveFocus());
    expect(menu).toHaveAttribute('aria-disabled', 'true');
    expect((menu as HTMLButtonElement).disabled).toBe(false);
    await act(async () => resolveArchive({ kind: 'note' }));
    await waitFor(() => expect(screen.getByRole('link', { name: /Next note/ })).toHaveFocus());
  });

  it('closes its menu with Escape and returns focus to the trigger', async () => {
    lifecycle.run.mockClear();
    render(<NoteCard note={summary()} />);
    const trigger = screen.getByRole('button', { name: 'More actions for Trip notes' });
    trigger.focus();
    fireEvent.keyDown(trigger, { key: 'Enter' });
    const menu = await screen.findByRole('menu');
    fireEvent.keyDown(menu, { key: 'Escape' });

    await waitFor(() => expect(trigger).toHaveFocus());
    expect(lifecycle.run).not.toHaveBeenCalled();
  });

  it('restores Card focus after Cancel and Escape without calling the API', async () => {
    lifecycle.run.mockClear();
    render(<NoteCard note={summary()} />);
    const trigger = screen.getByRole('button', { name: 'More actions for Trip notes' });
    fireEvent.keyDown(trigger, {
      key: 'Enter',
    });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Move to Trash' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(document.activeElement).toBe(trigger));

    fireEvent.keyDown(trigger, { key: 'Enter' });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Move to Trash' }));
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(document.activeElement).toBe(trigger));

    expect(lifecycle.run).not.toHaveBeenCalled();
  });

  it('focuses the next connected Card after a confirmed removal', async () => {
    const removeNote = vi.fn<() => void>();
    lifecycle.run.mockImplementationOnce(async () => {
      removeNote();
      return { kind: 'deleted' } as never;
    });
    function Cards() {
      const [notes, setNotes] = useState([summary(), summary({ id: 8, title: 'Next note' })]);
      useLayoutEffect(() => {
        removeNote.mockImplementation(() =>
          setNotes((current) => current.filter((note) => note.id !== 7))
        );
      }, [setNotes]);
      return (
        <div>
          {notes.map((note) => (
            <NoteCard key={note.id} note={note} />
          ))}
        </div>
      );
    }
    renderWithNoteFocus(<Cards />);
    const next = screen.getByRole('link', { name: /Next note/ });
    fireEvent.keyDown(screen.getByRole('button', { name: 'More actions for Trip notes' }), {
      key: 'Enter',
    });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Move to Trash' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Move to Trash' }));

    await waitFor(() =>
      expect(screen.queryByRole('link', { name: /Trip notes/ })).not.toBeInTheDocument()
    );
    await waitFor(() => expect(document.activeElement).toBe(next));
  });

  it('keeps the removal handoff after Escape closes its pending confirmation dialog', async () => {
    lifecycle.run.mockClear();
    let resolveDelete!: () => void;
    const pendingDelete = new Promise<void>((resolve) => {
      resolveDelete = resolve;
    });
    const removeNote = vi.fn<() => void>();
    lifecycle.run.mockImplementationOnce(async () => {
      await pendingDelete;
      removeNote();
      return { kind: 'deleted' } as never;
    });
    function Cards() {
      const [notes, setNotes] = useState([summary(), summary({ id: 8, title: 'Next note' })]);
      useLayoutEffect(() => {
        removeNote.mockImplementation(() =>
          setNotes((current) => current.filter((note) => note.id !== 7))
        );
      }, [setNotes]);
      return (
        <div>
          {notes.map((note) => (
            <NoteCard key={note.id} note={note} />
          ))}
        </div>
      );
    }
    renderWithNoteFocus(<Cards />);

    const trigger = screen.getByRole('button', { name: 'More actions for Trip notes' });
    const next = screen.getByRole('link', { name: /Next note/ });
    trigger.focus();
    fireEvent.keyDown(trigger, { key: 'Enter' });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Move to Trash' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Move to Trash' }));
    await waitFor(() => expect(lifecycle.run).toHaveBeenCalledOnce());

    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    await waitFor(() => expect(document.activeElement).not.toBe(document.body));
    trigger.focus();

    await act(async () => {
      resolveDelete();
      await pendingDelete;
    });
    expect(removeNote).toHaveBeenCalledOnce();
    await waitFor(() => expect(screen.queryByRole('link', { name: /Trip notes/ })).toBeNull());
    await waitFor(() => expect(next).toHaveFocus());
  });

  it('keeps safe rich-text links noninteractive inside the card navigation link', () => {
    render(
      <NoteCard
        note={summary({
          preview: {
            type: 'doc',
            content: [
              {
                type: 'paragraph',
                content: [
                  {
                    type: 'text',
                    text: 'Official site',
                    marks: [{ type: 'link', attrs: { href: 'https://example.com' } }],
                  },
                ],
              },
            ],
          },
        })}
      />
    );

    expect(screen.getAllByRole('link')).toHaveLength(1);
    expect(screen.getByRole('link', { name: /Official site/ })).toHaveAttribute('href', '/notes/7');
  });

  it('keeps a leading image and attachment-only card fixture in its reserved reading order', () => {
    const imageFirst = render(
      <NoteCard
        note={summary({
          preview: {
            type: 'doc',
            content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Before media' }] }],
          },
        })}
      />
    );
    expect(imageFirst.getByRole('link')).toHaveTextContent('Before media');

    const attachmentOnlyFixture = render(
      <div>
        <NoteCard note={summary({ title: null, preview: null })} />
        <span data-fixture="attachment">File: itinerary.pdf</span>
      </div>
    );
    expect(
      attachmentOnlyFixture.getByRole('heading', { name: 'Untitled note' })
    ).toBeInTheDocument();
    expect(attachmentOnlyFixture.getByText('File: itinerary.pdf')).toBeInTheDocument();
    expect(attachmentOnlyFixture.queryByText('No content yet')).toBeNull();
  });
});
