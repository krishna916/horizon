import type React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { LoginForm } from './LoginForm';
import { useLoginUser } from '../hooks/useLoginUser';
import { useSignOutPending } from '../hooks/useSignOutPending';
import { vi, describe, beforeEach, it, expect } from 'vitest';

// Mock the login hook
vi.mock('../hooks/useLoginUser');
vi.mock('../hooks/useSignOutPending', () => ({
  useSignOutPending: vi.fn(),
}));

const mockMutateAsync = vi.fn();
const mockNavigate = vi.fn();

vi.mock('@tanstack/react-router', () => {
  return {
    useNavigate: () => mockNavigate,
    Link: ({
      children,
      to,
      ...props
    }: {
      children: React.ReactNode;
      to: string;
      [key: string]: unknown;
    }) => (
      <a href={to} {...(props as React.AnchorHTMLAttributes<HTMLAnchorElement>)}>
        {children}
      </a>
    ),
  };
});

describe('LoginForm', () => {
  beforeEach(() => {
    vi.mocked(useSignOutPending).mockReturnValue(false);
    vi.mocked(useLoginUser).mockReturnValue({
      mutateAsync: mockMutateAsync,
      isPending: false,
      error: null,
    } as unknown as ReturnType<typeof useLoginUser>);
    mockMutateAsync.mockResolvedValue(undefined);
    mockNavigate.mockClear();
  });

  it('renders email and password fields', () => {
    render(<LoginForm />);
    expect(screen.getByPlaceholderText('name@example.com')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Enter your password')).toBeInTheDocument();
  });

  it('shows validation errors for empty submission', async () => {
    render(<LoginForm />);
    fireEvent.submit(screen.getByRole('button', { name: /sign in/i }));
    await waitFor(() => {
      expect(screen.getByText('Email is required')).toBeInTheDocument();
      expect(screen.getByText('Password is required')).toBeInTheDocument();
    });
  });

  it('calls mutateAsync with valid data and navigates on success', async () => {
    render(<LoginForm />);

    fireEvent.change(screen.getByPlaceholderText('name@example.com'), {
      target: { value: 'test@example.com' },
    });
    fireEvent.change(screen.getByPlaceholderText('Enter your password'), {
      target: { value: 'password123' },
    });
    fireEvent.submit(screen.getByRole('button', { name: /sign in/i }));

    await waitFor(() =>
      expect(mockMutateAsync).toHaveBeenCalledWith({
        email: 'test@example.com',
        password: 'password123',
      })
    );
    await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith({ to: '/' }));
  });

  it('keeps sign-out pending content mounted but invisible and inert, then restores it', () => {
    vi.mocked(useSignOutPending).mockReturnValue(true);
    const { container, rerender } = render(<LoginForm />);
    const heading = screen.getByRole('heading', { name: 'Signing out…' });

    heading.focus();
    expect(heading).toHaveFocus();
    const subtitle = screen.getByText('Sign in to continue.');
    const form = container.querySelector('form');
    const createAccount = container.querySelector('a[href="/register"]');
    const createAccountSection = createAccount?.closest('div.w-full');

    expect(subtitle).toHaveClass('invisible');
    expect(form).toBeInTheDocument();
    expect(form).toHaveClass('invisible');
    expect(form).toHaveAttribute('inert');
    expect(container.querySelector('input[placeholder="name@example.com"]')).toBeInTheDocument();
    expect(container.querySelector('input[placeholder="Enter your password"]')).toBeInTheDocument();
    expect(form?.querySelector('button[type="submit"]')).toBeInTheDocument();
    expect(createAccount).toBeInTheDocument();
    expect(createAccountSection).toHaveClass('invisible');
    expect(createAccountSection).toHaveAttribute('inert');

    vi.mocked(useSignOutPending).mockReturnValue(false);
    rerender(<LoginForm />);

    const restoredHeading = screen.getByRole('heading', { name: 'Welcome back' });
    expect(restoredHeading).toBe(heading);
    expect(restoredHeading).toHaveFocus();
    expect(subtitle).not.toHaveClass('invisible');
    expect(form).not.toHaveClass('invisible');
    expect(form).not.toHaveAttribute('inert');
    expect(createAccountSection).not.toHaveClass('invisible');
    expect(createAccountSection).not.toHaveAttribute('inert');
    expect(screen.getByPlaceholderText('name@example.com')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Enter your password')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Create Account' })).toBe(createAccount);
  });
});
