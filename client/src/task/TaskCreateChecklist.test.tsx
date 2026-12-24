import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { TaskCreateChecklist } from './TaskCreateChecklist';
import type { CreateChecklistDraft } from './TaskCreateChecklist';

function ChecklistHarness() {
  const [items, setItems] = useState<CreateChecklistDraft[]>([]);
  return <TaskCreateChecklist items={items} onChange={setItems} disabled={false} />;
}

describe('TaskCreateChecklist', () => {
  it('focuses each new draft title and the next title or Add after removal', () => {
    render(<ChecklistHarness />);
    const add = screen.getByRole('button', { name: 'Add checklist draft item' });

    fireEvent.click(add);
    const firstTitle = screen.getByRole('textbox', { name: 'Checklist item 1 title' });
    expect(firstTitle).toHaveFocus();
    fireEvent.change(firstTitle, { target: { value: 'Draft item title' } });
    expect(firstTitle).toHaveFocus();

    fireEvent.click(add);
    const secondTitle = screen.getByRole('textbox', { name: 'Checklist item 2 title' });
    expect(secondTitle).toHaveFocus();

    const removeFirst = screen.getByRole('button', {
      name: 'Remove checklist draft item 1',
    });
    fireEvent.click(removeFirst);
    const remainingTitle = screen.getByRole('textbox', { name: 'Checklist item 1 title' });
    expect(remainingTitle).toHaveFocus();

    fireEvent.click(screen.getByRole('button', { name: 'Remove checklist draft item 1' }));
    expect(add).toHaveFocus();
  });
});
