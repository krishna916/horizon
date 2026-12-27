import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TaskOverlay } from '@/task/TaskOverlay';
import { tagApi } from './api';
import type { Tag } from './types';
import { TagSelector } from './TagSelector';

vi.mock('./api', () => ({ tagApi: { suggest: vi.fn() } }));

function renderSelector(props: Partial<React.ComponentProps<typeof TagSelector>> = {}) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  }
  const onChange = props.onChange ?? vi.fn();
  const view = render(<TagSelector value={[]} onChange={onChange} userId={7} {...props} />, {
    wrapper: Wrapper,
  });
  return { ...view, onChange, queryClient };
}

const response = (items: Tag[]) => ({ data: { items } });

describe('TagSelector', () => {
  beforeEach(() => vi.clearAllMocks());

  // @covers AC-27.6
  it('uses the accessible combobox keyboard flow to select an existing Tag by ID', async () => {
    vi.mocked(tagApi.suggest).mockResolvedValue(response([{ id: 12, name: 'Planning' }]) as never);
    const { onChange } = renderSelector({ createLabel: 'add' });
    const input = screen.getByRole('combobox', { name: 'Add tags' });
    fireEvent.change(input, { target: { value: 'plan' } });
    const option = await screen.findByRole('option', { name: 'Planning' });
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(option).toHaveAttribute('aria-selected', 'true');
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onChange).toHaveBeenCalledWith([{ id: 12 }]);
    expect(tagApi.suggest).toHaveBeenCalledWith('plan');
  });

  it('labels a new Note selection Add tag and stages its name without creating a Tag', async () => {
    vi.mocked(tagApi.suggest).mockResolvedValue(response([]) as never);
    const onChange = vi.fn();
    renderSelector({ createLabel: 'add', onChange });
    const input = screen.getByRole('combobox', { name: 'Add tags' });
    fireEvent.change(input, { target: { value: 'Ideas' } });
    await waitFor(() =>
      expect(screen.getByRole('option', { name: 'Add tag “Ideas”' })).toBeInTheDocument()
    );
    fireEvent.click(screen.getByRole('option', { name: 'Add tag “Ideas”' }));
    expect(onChange).toHaveBeenCalledWith([{ name: 'Ideas' }]);
    expect(tagApi.suggest).toHaveBeenCalledTimes(1);
  });

  it('prevents a case-insensitive duplicate new-name selection', async () => {
    vi.mocked(tagApi.suggest).mockResolvedValue(response([]) as never);
    renderSelector({ value: [{ name: 'Roadmap' }], createLabel: 'add' });
    const input = screen.getByRole('combobox', { name: 'Add tags' });
    fireEvent.change(input, { target: { value: 'roadmap' } });
    await act(async () => Promise.resolve());
    expect(screen.queryByRole('option', { name: /Add tag/i })).not.toBeInTheDocument();
  });

  // @covers AC-27.6
  it('keeps suggestions scoped by owner in the query key', async () => {
    vi.mocked(tagApi.suggest).mockResolvedValue(response([{ id: 12, name: 'Planning' }]) as never);
    const { queryClient } = renderSelector({ userId: 42 });
    fireEvent.change(screen.getByRole('combobox', { name: 'Add tags' }), {
      target: { value: 'plan' },
    });
    expect(await screen.findByRole('option', { name: 'Planning' })).toBeInTheDocument();
    expect(queryClient.getQueryData(['tags', 'suggestions', 42, 'plan'])).toEqual([
      { id: 12, name: 'Planning' },
    ]);
  });

  it('dismisses suggestions with Escape without changing the staged selection', async () => {
    vi.mocked(tagApi.suggest).mockResolvedValue(response([{ id: 12, name: 'Planning' }]) as never);
    const onChange = vi.fn();
    renderSelector({ onChange });
    const input = screen.getByRole('combobox', { name: 'Add tags' });
    fireEvent.change(input, { target: { value: 'plan' } });
    expect(await screen.findByRole('option', { name: 'Planning' })).toBeInTheDocument();
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByRole('option', { name: 'Planning' })).not.toBeInTheDocument();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('does not take focus by default and focuses the combobox when requested', async () => {
    const defaultView = renderSelector();
    const defaultInput = screen.getByRole('combobox', { name: 'Add tags' });
    expect(defaultInput).not.toHaveFocus();
    defaultView.unmount();

    renderSelector({ focusOnMount: true });
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Add tags' })).toHaveFocus());
  });

  it('focuses the combobox after removing a chip', () => {
    renderSelector({ value: [{ id: 12 }], knownTags: [{ id: 12, name: 'Planning' }] });
    const input = screen.getByRole('combobox', { name: 'Add tags' });
    const remove = screen.getByRole('button', { name: 'Remove tag Planning' });
    remove.focus();

    fireEvent.click(remove);

    expect(input).toHaveFocus();
  });

  it('keeps tag controls natively enabled but blocks every action during a passing lock', async () => {
    vi.mocked(tagApi.suggest).mockResolvedValue(response([{ id: 12, name: 'Planning' }]) as never);
    const onChange = vi.fn();
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const renderLockedState = (locked = false) => (
      <QueryClientProvider client={queryClient}>
        <TagSelector
          value={[{ id: 13 }]}
          knownTags={[
            { id: 12, name: 'Planning' },
            { id: 13, name: 'Research' },
          ]}
          onChange={onChange}
          userId={7}
          locked={locked}
        />
      </QueryClientProvider>
    );
    const rendered = render(renderLockedState());
    const input = screen.getByRole('combobox', { name: 'Add tags' });
    fireEvent.change(input, { target: { value: 'plan' } });
    const option = await screen.findByRole('option', { name: 'Planning' });
    fireEvent.keyDown(input, { key: 'ArrowDown' });

    rendered.rerender(renderLockedState(true));

    const lockedInput = screen.getByRole('combobox', { name: 'Add tags' });
    const remove = screen.getByRole('button', { name: 'Remove tag Research' });
    expect(lockedInput).toHaveValue('plan');
    expect(lockedInput).toHaveAttribute('aria-disabled', 'true');
    expect(lockedInput).toHaveProperty('readOnly', true);
    expect(lockedInput).toHaveProperty('disabled', false);
    expect(remove).toHaveAttribute('aria-disabled', 'true');
    expect(remove).toHaveProperty('disabled', false);

    fireEvent.keyDown(lockedInput, { key: 'Enter' });
    fireEvent.click(option);
    fireEvent.click(remove);

    expect(lockedInput).toHaveValue('plan');
    expect(onChange).not.toHaveBeenCalled();
  });

  it('handles Escape for suggestions before the Task overlay, then lets the next Escape close it', async () => {
    vi.mocked(tagApi.suggest).mockResolvedValue(response([{ id: 12, name: 'Planning' }]) as never);
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const workspace = document.createElement('div');
    document.body.append(workspace);
    const onClose = vi.fn();
    function Harness() {
      const [open, setOpen] = useState(true);
      return (
        <QueryClientProvider client={queryClient}>
          <TaskOverlay
            open={open}
            onClose={() => {
              onClose();
              setOpen(false);
            }}
            workspaceHost={workspace}
          >
            <TagSelector value={[]} onChange={vi.fn()} userId={7} />
          </TaskOverlay>
        </QueryClientProvider>
      );
    }
    const view = render(<Harness />);

    try {
      const dialog = await screen.findByRole('dialog', { name: 'Task details' });
      const input = screen.getByRole('combobox', { name: 'Add tags' });
      input.focus();
      fireEvent.change(input, { target: { value: 'plan' } });
      expect(await screen.findByRole('option', { name: 'Planning' })).toBeInTheDocument();
      expect(input).toHaveAttribute('data-handles-escape');

      fireEvent.keyDown(input, { key: 'Escape' });

      expect(screen.queryByRole('option', { name: 'Planning' })).not.toBeInTheDocument();
      expect(input).not.toHaveAttribute('data-handles-escape');
      expect(dialog).toBeInTheDocument();
      expect(input).toHaveFocus();
      expect(onClose).not.toHaveBeenCalled();

      fireEvent.keyDown(input, { key: 'Escape' });

      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
      await waitFor(() =>
        expect(screen.queryByRole('dialog', { name: 'Task details' })).toBeNull()
      );
    } finally {
      view.unmount();
      workspace.remove();
    }
  });
});
