import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { tagApi } from '@/tag/api';
import type { TaskTag } from './types';
import { TaskTagSelector } from './TaskTagSelector';

vi.mock('@/tag/api', () => ({ tagApi: { suggest: vi.fn() } }));

function renderSelector(props: Partial<React.ComponentProps<typeof TaskTagSelector>> = {}) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  }
  const onChange = props.onChange ?? vi.fn();
  const view = render(<TaskTagSelector value={[]} onChange={onChange} userId={7} {...props} />, {
    wrapper: Wrapper,
  });
  return { ...view, onChange, queryClient };
}

const response = (items: TaskTag[]) => ({ data: { items } });

describe('TaskTagSelector', () => {
  beforeEach(() => vi.clearAllMocks());

  it('fetches suggestions for the typed prefix and selects an existing Tag by ID', async () => {
    vi.mocked(tagApi.suggest).mockResolvedValue(response([{ id: 12, name: 'Planning' }]) as never);
    const { onChange } = renderSelector();

    fireEvent.change(screen.getByRole('combobox', { name: 'Add tags' }), {
      target: { value: 'plan' },
    });
    const option = await screen.findByRole('option', { name: 'Planning' });
    fireEvent.mouseDown(option);
    fireEvent.click(option);

    expect(tagApi.suggest).toHaveBeenCalledWith('plan');
    expect(onChange).toHaveBeenCalledWith([{ id: 12 }]);
  });

  it('does not add the same name twice and Create stores a draft name without persisting it', async () => {
    vi.mocked(tagApi.suggest).mockResolvedValue(response([]) as never);
    const onChange = vi.fn();
    renderSelector({ value: [{ name: 'Roadmap' }], onChange });
    const input = screen.getByRole('combobox', { name: 'Add tags' });

    fireEvent.change(input, { target: { value: 'roadmap' } });
    expect(screen.queryByRole('option', { name: 'Create tag “roadmap”' })).not.toBeInTheDocument();
    expect(await screen.findByText('No matching tags')).toBeInTheDocument();
    expect(input).toHaveAttribute('aria-expanded', 'true');
    expect(document.getElementById(input.getAttribute('aria-controls')!)).toHaveAttribute(
      'role',
      'listbox'
    );

    expect(onChange).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: 'Build, test 🚀' } });
    fireEvent.click(await screen.findByRole('option', { name: 'Create tag “Build, test 🚀”' }));
    expect(onChange).toHaveBeenLastCalledWith([{ name: 'Roadmap' }, { name: 'Build, test 🚀' }]);
    expect(tagApi.suggest).toHaveBeenCalledTimes(2);
  });

  it('removes a selected chip and exposes an accessible removal label', () => {
    const onChange = vi.fn();
    renderSelector({
      value: [{ id: 12 }],
      knownTags: [{ id: 12, name: 'Planning' }],
      onChange,
    });

    const input = screen.getByRole('combobox', { name: 'Add tags' });
    const remove = screen.getByRole('button', { name: 'Remove tag Planning' });
    remove.focus();
    fireEvent.click(remove);

    expect(onChange).toHaveBeenCalledWith([]);
    expect(input).toHaveFocus();
  });

  it('keeps focusOnMount off by default and forwards an explicit request', async () => {
    const defaultView = renderSelector();
    const defaultInput = screen.getByRole('combobox', { name: 'Add tags' });
    expect(defaultInput).not.toHaveFocus();
    defaultView.unmount();

    renderSelector({ focusOnMount: true });
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Add tags' })).toHaveFocus());
  });

  it('sorts resolved and draft chips case-insensitively with stable display-name tie breaks', async () => {
    vi.mocked(tagApi.suggest).mockResolvedValue(response([]) as never);
    const knownTags = [
      { id: 12, name: 'Backend' },
      { id: 9, name: 'Api' },
      { id: 8, name: 'API' },
    ];
    const onChange = vi.fn();
    const { container, rerender } = renderSelector({
      value: [{ id: 12 }, { id: 9 }, { id: 8 }],
      knownTags,
      onChange,
    });

    expect(
      Array.from(container.querySelectorAll('button[aria-label^="Remove tag "]')).map((button) =>
        button.getAttribute('aria-label')
      )
    ).toEqual(['Remove tag API', 'Remove tag Api', 'Remove tag Backend']);

    const input = screen.getByRole('combobox', { name: 'Add tags' });
    fireEvent.change(input, { target: { value: 'Architecture' } });
    fireEvent.click(await screen.findByRole('option', { name: 'Create tag “Architecture”' }));
    const selection = onChange.mock.lastCall?.[0];
    expect(selection).toEqual([{ id: 12 }, { id: 9 }, { id: 8 }, { name: 'Architecture' }]);

    rerender(
      <TaskTagSelector value={selection!} knownTags={knownTags} onChange={onChange} userId={7} />
    );
    expect(
      Array.from(container.querySelectorAll('button[aria-label^="Remove tag "]')).map((button) =>
        button.getAttribute('aria-label')
      )
    ).toEqual([
      'Remove tag API',
      'Remove tag Api',
      'Remove tag Architecture',
      'Remove tag Backend',
    ]);
  });

  it('removes the correct original selection when the sorted first chip was last in the value', async () => {
    vi.mocked(tagApi.suggest).mockResolvedValue(response([]) as never);
    const onChange = vi.fn();
    const { rerender } = renderSelector({
      value: [{ id: 12 }],
      knownTags: [{ id: 12, name: 'Backend' }],
      onChange,
    });
    const input = screen.getByRole('combobox', { name: 'Add tags' });
    fireEvent.change(input, { target: { value: 'Architecture' } });
    fireEvent.click(await screen.findByRole('option', { name: 'Create tag “Architecture”' }));
    const selection = onChange.mock.lastCall?.[0];
    expect(selection).toEqual([{ id: 12 }, { name: 'Architecture' }]);

    rerender(
      <TaskTagSelector
        value={selection!}
        knownTags={[{ id: 12, name: 'Backend' }]}
        onChange={onChange}
        userId={7}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Remove tag Architecture' }));

    expect(onChange).toHaveBeenLastCalledWith([{ id: 12 }]);
  });

  it('supports arrow and Enter selection, Escape dismissal, loading, empty, error, and disabled states', async () => {
    const finishSuggestions: ((value: ReturnType<typeof response>) => void)[] = [];
    vi.mocked(tagApi.suggest).mockImplementation(
      () => new Promise((resolve) => finishSuggestions.push(resolve)) as never
    );
    const { onChange, rerender } = renderSelector();
    const input = screen.getByRole('combobox', { name: 'Add tags' });
    fireEvent.change(input, { target: { value: 'work' } });
    expect(screen.getByRole('status')).toHaveTextContent('Loading tags');
    expect(input).toHaveAttribute('aria-expanded', 'true');
    expect(document.getElementById(input.getAttribute('aria-controls')!)).toHaveAttribute(
      'role',
      'listbox'
    );
    finishSuggestions[0]?.(
      response([
        { id: 4, name: 'Work' },
        { id: 5, name: 'Workshop' },
      ])
    );
    await screen.findByRole('option', { name: 'Work' });
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onChange).toHaveBeenCalledWith([{ id: 4 }]);

    fireEvent.change(input, { target: { value: 'absent' } });
    finishSuggestions[1]?.(response([]));
    expect(await screen.findByText('No matching tags')).toBeInTheDocument();
    expect(input).toHaveAttribute('aria-expanded', 'true');
    expect(document.getElementById(input.getAttribute('aria-controls')!)).toHaveAttribute(
      'role',
      'listbox'
    );
    fireEvent.keyDown(input, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('listbox')).not.toBeInTheDocument());

    vi.mocked(tagApi.suggest).mockRejectedValue(new Error('offline'));
    fireEvent.change(input, { target: { value: 'fail' } });
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load tags');
    expect(input).toHaveAttribute('aria-expanded', 'true');
    expect(document.getElementById(input.getAttribute('aria-controls')!)).toHaveAttribute(
      'role',
      'listbox'
    );
    rerender(<TaskTagSelector value={[]} onChange={onChange} userId={7} disabled />);
    expect(screen.getByRole('combobox', { name: 'Add tags' })).toBeDisabled();
    await waitFor(() => expect(screen.queryByRole('listbox')).not.toBeInTheDocument());
  });

  it('does not show stale prefix results after typing a newer query or changing owner', async () => {
    const pending = new Map<string, (value: ReturnType<typeof response>) => void>();
    let call = 0;
    vi.mocked(tagApi.suggest).mockImplementation(
      (prefix) => new Promise((resolve) => pending.set(`${prefix}:${++call}`, resolve)) as never
    );
    const { rerender } = renderSelector();
    const input = screen.getByRole('combobox', { name: 'Add tags' });
    fireEvent.change(input, { target: { value: 'old' } });
    fireEvent.change(input, { target: { value: 'new' } });
    pending.get('new:2')?.(response([{ id: 2, name: 'New result' }]));
    expect(await screen.findByRole('option', { name: 'New result' })).toBeInTheDocument();
    pending.get('old:1')?.(response([{ id: 1, name: 'Old result' }]));
    expect(screen.queryByRole('option', { name: 'Old result' })).not.toBeInTheDocument();

    rerender(<TaskTagSelector value={[]} onChange={vi.fn()} userId={8} />);
    expect(screen.queryByRole('option', { name: 'New result' })).not.toBeInTheDocument();
    await waitFor(() => expect(tagApi.suggest).toHaveBeenCalledTimes(3));
    expect(tagApi.suggest).toHaveBeenLastCalledWith('new');
    pending.get('new:3')?.(response([{ id: 3, name: 'Owner eight result' }]));
    expect(await screen.findByRole('option', { name: 'Owner eight result' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'New result' })).not.toBeInTheDocument();
  });

  it('dismisses suggestions when focus leaves and reopens for the retained query', async () => {
    vi.mocked(tagApi.suggest).mockResolvedValue(response([{ id: 12, name: 'Planning' }]) as never);
    const { container } = renderSelector();
    const input = screen.getByRole('combobox', { name: 'Add tags' });
    const outside = document.createElement('button');
    outside.textContent = 'Next field';
    document.body.append(outside);

    try {
      input.focus();
      fireEvent.change(input, { target: { value: 'plan' } });
      expect(await screen.findByRole('option', { name: 'Planning' })).toBeInTheDocument();
      fireEvent.keyDown(input, { key: 'Tab' });
      act(() => outside.focus());
      await waitFor(() => expect(screen.queryByRole('listbox')).not.toBeInTheDocument());
      expect(input).toHaveValue('plan');

      act(() => input.focus());
      expect(await screen.findByRole('option', { name: 'Planning' })).toBeInTheDocument();
      act(() => fireEvent.pointerDown(outside));
      await waitFor(() => expect(screen.queryByRole('listbox')).not.toBeInTheDocument());
    } finally {
      outside.remove();
      container.remove();
    }
  });

  it('keeps the listbox control mounted in errors and resets a stale active descendant', async () => {
    const { queryClient } = renderSelector();
    const input = screen.getByRole('combobox', { name: 'Add tags' });
    vi.mocked(tagApi.suggest).mockResolvedValue(
      response([
        { id: 4, name: 'Work' },
        { id: 5, name: 'Workshop' },
      ]) as never
    );
    fireEvent.change(input, { target: { value: 'work' } });
    const secondOption = await screen.findByRole('option', { name: 'Workshop' });
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(input).toHaveAttribute('aria-activedescendant', secondOption.id);

    queryClient.setQueryData(['tags', 'suggestions', 7, 'work'], [{ id: 4, name: 'Work' }]);
    await waitFor(() => expect(input).not.toHaveAttribute('aria-activedescendant'));
    const listboxId = input.getAttribute('aria-controls');
    expect(input).toHaveAttribute('aria-expanded', 'true');
    expect(document.getElementById(listboxId!)).toHaveAttribute('role', 'listbox');

    vi.mocked(tagApi.suggest).mockRejectedValue(new Error('offline'));
    fireEvent.change(input, { target: { value: 'failure' } });
    await screen.findByRole('alert');
    const errorListboxId = input.getAttribute('aria-controls');
    expect(input).toHaveAttribute('aria-expanded', 'true');
    expect(document.getElementById(errorListboxId!)).toHaveAttribute('role', 'listbox');

    const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    input.dispatchEvent(enter);
    expect(enter.defaultPrevented).toBe(true);
  });
});
