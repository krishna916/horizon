import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveNotesFocusTarget } from './notesFocusTarget';

function setBounds(element: HTMLElement, top: number, bottom: number) {
  vi.spyOn(element, 'getBoundingClientRect').mockReturnValue({
    top,
    bottom,
    left: 0,
    right: 800,
    width: 800,
    height: bottom - top,
    x: 0,
    y: top,
    toJSON: () => ({}),
  } as DOMRect);
}

function buildNotesSurface() {
  const main = document.createElement('main');
  const heading = document.createElement('h1');
  heading.id = 'notes-heading';
  heading.tabIndex = -1;
  heading.textContent = 'Notes';
  const collectionButton = document.createElement('button');
  collectionButton.textContent = 'Active';
  const controls = document.createElement('fieldset');
  controls.dataset.noteCollectionControls = '';
  controls.append(collectionButton);
  const list = document.createElement('ul');
  list.innerHTML =
    '<li data-note-id="11"><a href="/notes/11">Visible Note</a></li><li data-note-id="12"><a href="/notes/12">Off-screen Note</a></li>';
  main.append(heading, controls, list);
  document.body.append(main);

  Object.defineProperty(main, 'clientHeight', { configurable: true, value: 400 });
  Object.defineProperty(main, 'clientWidth', { configurable: true, value: 800 });
  setBounds(main, 0, 400);
  const visibleNote = list.querySelector<HTMLElement>('[data-note-id="11"] a')!;
  const offScreenNote = list.querySelector<HTMLElement>('[data-note-id="12"] a')!;
  setBounds(heading, -80, -32);
  setBounds(collectionButton, -24, 12);
  setBounds(visibleNote, 100, 160);
  setBounds(offScreenNote, 420, 480);
  const scrollIntoView = vi.fn();
  for (const element of [heading, collectionButton, visibleNote, offScreenNote]) {
    element.scrollIntoView = scrollIntoView;
  }
  main.scrollTop = 300;

  return { main, heading, collectionButton, visibleNote, offScreenNote, scrollIntoView };
}

afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe('resolveNotesFocusTarget', () => {
  it('keeps a fully visible collection button as the target', () => {
    const { collectionButton, main, scrollIntoView } = buildNotesSurface();
    setBounds(collectionButton, 120, 156);

    expect(resolveNotesFocusTarget(null, 'collection')).toBe(collectionButton);
    expect(main.scrollTop).toBe(300);
    expect(scrollIntoView).not.toHaveBeenCalled();
  });

  it('uses the first fully visible Note when the collection button is off-screen', () => {
    const { collectionButton, main, visibleNote, scrollIntoView } = buildNotesSurface();
    setBounds(collectionButton, -60, -16);

    expect(resolveNotesFocusTarget(null, 'collection')).toBe(visibleNote);
    expect(main.scrollTop).toBe(300);
    expect(scrollIntoView).not.toHaveBeenCalled();
  });

  it('uses the Note link with the largest visible area when no Note fits the pane', () => {
    const { collectionButton, main, visibleNote, offScreenNote, scrollIntoView } =
      buildNotesSurface();
    setBounds(main, 0, 296);
    setBounds(collectionButton, -50, -14);
    setBounds(visibleNote, -30, 347);
    setBounds(offScreenNote, 200, 577);

    expect(resolveNotesFocusTarget(null, 'collection')).toBe(visibleNote);
    expect(main.scrollTop).toBe(300);
    expect(scrollIntoView).not.toHaveBeenCalled();
  });

  it('scrolls a preferred Note that is visible without enough room for its focus outline', () => {
    const { visibleNote, scrollIntoView } = buildNotesSurface();
    setBounds(visibleNote, 3, 63);

    expect(resolveNotesFocusTarget('11')).toBe(visibleNote);
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest', inline: 'nearest' });
  });

  it('scrolls the Notes heading when it is visible without enough room for its focus outline', () => {
    const { heading, collectionButton, visibleNote, offScreenNote, scrollIntoView } =
      buildNotesSurface();
    setBounds(heading, 3, 51);
    setBounds(collectionButton, -50, -14);
    setBounds(visibleNote, 410, 470);
    setBounds(offScreenNote, 420, 480);

    expect(resolveNotesFocusTarget('99')).toBe(heading);
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest', inline: 'nearest' });
  });

  it('scrolls the collection button with outline room when no Note is visible', () => {
    const { collectionButton, visibleNote, offScreenNote, scrollIntoView } = buildNotesSurface();
    setBounds(visibleNote, 410, 470);
    setBounds(offScreenNote, 420, 480);

    expect(resolveNotesFocusTarget(null, 'collection')).toBe(collectionButton);
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'center', inline: 'nearest' });
  });

  it('uses a fully visible Note when the preferred Note is gone and preserves scroll', () => {
    const { main, visibleNote, scrollIntoView } = buildNotesSurface();

    expect(resolveNotesFocusTarget('99')).toBe(visibleNote);
    expect(main.scrollTop).toBe(300);
    expect(scrollIntoView).not.toHaveBeenCalled();
  });

  it('keeps the Notes heading as the target when it is still visible', () => {
    const { heading, main, scrollIntoView } = buildNotesSurface();
    setBounds(heading, 40, 88);

    expect(resolveNotesFocusTarget('99')).toBe(heading);
    expect(main.scrollTop).toBe(300);
    expect(scrollIntoView).not.toHaveBeenCalled();
  });

  it('scrolls the preferred Note into view when it still exists off-screen', () => {
    const { offScreenNote, scrollIntoView } = buildNotesSurface();

    expect(resolveNotesFocusTarget('12')).toBe(offScreenNote);
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest', inline: 'nearest' });
  });

  it('scrolls the heading or collection control into view when no Note is fully visible', () => {
    const { heading, collectionButton, visibleNote, offScreenNote, scrollIntoView } =
      buildNotesSurface();
    setBounds(visibleNote, 410, 470);
    setBounds(offScreenNote, 420, 480);

    expect(resolveNotesFocusTarget('99')).toBe(heading);
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest', inline: 'nearest' });

    heading.hidden = true;
    scrollIntoView.mockClear();
    expect(resolveNotesFocusTarget('99')).toBe(collectionButton);
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest', inline: 'nearest' });
  });
});
