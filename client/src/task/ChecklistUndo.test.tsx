import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChecklistItem } from './types';
import { ChecklistUndo } from './ChecklistUndo';

const removedItem: ChecklistItem = {
  id: 4,
  title: 'Call florist',
  dueDate: null,
  completedAt: null,
  position: 0,
};

describe('ChecklistUndo', () => {
  afterEach(() => vi.useRealTimers());

  it('keeps a refused Undo offer and its expiry timer', async () => {
    vi.useFakeTimers();
    const onDismiss = vi.fn();
    const onExpire = vi.fn();
    render(
      <ChecklistUndo
        removedItem={removedItem}
        pending={false}
        onUndo={async () => false}
        onDismiss={onDismiss}
        onExpire={onExpire}
      />
    );

    const undo = screen.getByRole('button', { name: 'Undo removing Call florist' });
    undo.focus();
    fireEvent.click(undo);
    await act(async () => Promise.resolve());

    expect(screen.getByRole('button', { name: 'Undo removing Call florist' })).toBeInTheDocument();
    expect(onDismiss).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTimeAsync(8_000));
    expect(onExpire).toHaveBeenCalledWith(true);
  });
});
