import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { SidebarLayoutSelector } from './SidebarLayoutSelector';

describe('SidebarLayoutSelector', () => {
  // @covers AC-100.6
  it('offers all desktop modes and marks the saved mode', () => {
    render(
      <SidebarLayoutSelector
        band="desktop"
        mode="compact"
        surface="expanded"
        onModeChange={vi.fn()}
      />
    );

    const selector = screen.getByRole('group', { name: 'Sidebar layout' });
    expect(within(selector).getAllByRole('button')).toHaveLength(3);
    expect(within(selector).getByRole('button', { name: 'Expanded' })).toHaveAttribute(
      'aria-pressed',
      'false'
    );
    expect(within(selector).getByRole('button', { name: 'Compact' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    expect(within(selector).getByRole('button', { name: 'Hidden' })).toBeInTheDocument();
  });

  // @covers AC-100.6
  it('offers only compact and hidden modes on tablet', () => {
    render(
      <SidebarLayoutSelector band="tablet" mode="compact" surface="drawer" onModeChange={vi.fn()} />
    );

    const selector = screen.getByRole('group', { name: 'Sidebar layout' });
    expect(within(selector).getAllByRole('button')).toHaveLength(2);
    expect(within(selector).queryByRole('button', { name: 'Expanded' })).not.toBeInTheDocument();
  });

  // @covers AC-100.6
  it('does not render layout choices on mobile', () => {
    const { container } = render(
      <SidebarLayoutSelector band="mobile" mode="hidden" surface="drawer" onModeChange={vi.fn()} />
    );

    expect(container).toBeEmptyDOMElement();
  });

  // @covers AC-100.6
  it('provides accessible icon labels and a tooltip when a rail choice receives focus', async () => {
    const onModeChange = vi.fn();
    render(
      <SidebarLayoutSelector
        band="desktop"
        mode="compact"
        surface="rail"
        onModeChange={onModeChange}
      />
    );

    const expanded = screen.getByRole('button', { name: 'Expanded sidebar' });
    act(() => expanded.focus());
    expect(expanded).toHaveFocus();
    expect(await screen.findByRole('tooltip')).toHaveTextContent('Expanded sidebar');
    fireEvent.click(expanded);
    expect(onModeChange).toHaveBeenCalledWith('expanded');
  });
});
