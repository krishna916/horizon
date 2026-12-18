import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PreviewIdentity } from './useAttachmentPreview';
import type { DiagramResult } from './mermaidSandbox';
import { MermaidPreview } from './MermaidPreview';

const sandboxMocks = vi.hoisted(() => ({ create: vi.fn() }));

vi.mock('./mermaidSandbox', () => ({ createMermaidSandbox: sandboxMocks.create }));

const identity: PreviewIdentity = {
  noteId: 41,
  fileId: 'ab60a55b-d254-4d3f-a886-2c65fffc51ba',
  sessionEpoch: 7,
  ownerRevision: 3,
  requestGeneration: 1,
};

const source = 'flowchart TD\n  A[Alpha] --> B[Beta]';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

function queueSandboxResults(...results: Array<Promise<DiagramResult> | DiagramResult>) {
  const handles: Array<{ render: ReturnType<typeof vi.fn>; dispose: ReturnType<typeof vi.fn> }> =
    [];
  sandboxMocks.create.mockImplementation(() => {
    const next = results.shift() ?? { kind: 'ready', width: 240, height: 120 };
    const render = vi.fn(() => (next instanceof Promise ? next : Promise.resolve(next)));
    const dispose = vi.fn();
    handles.push({ render, dispose });
    return { render, dispose };
  });
  return handles;
}

let clipboardDescriptor: PropertyDescriptor | undefined;
const writeText = vi.fn();

beforeEach(() => {
  clipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText },
  });
  writeText.mockReset().mockResolvedValue(undefined);
  sandboxMocks.create.mockReset();
});

afterEach(() => {
  if (clipboardDescriptor) Object.defineProperty(navigator, 'clipboard', clipboardDescriptor);
  else Reflect.deleteProperty(navigator, 'clipboard');
  document.body.replaceChildren();
});

describe('MermaidPreview', () => {
  it('waits for its render slot and copies source only after an explicit action', async () => {
    const onSettled = vi.fn();
    render(
      <MermaidPreview
        source={source}
        theme="light"
        identity={identity}
        renderEnabled={false}
        onSettled={onSettled}
      />
    );

    expect(screen.getByRole('status')).toHaveTextContent(/waiting to render/i);
    expect(sandboxMocks.create).not.toHaveBeenCalled();
    expect(writeText).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /copy source/i }));

    await waitFor(() => expect(writeText).toHaveBeenCalledWith(source));
    expect(screen.getByText(/source copied/i)).toBeInTheDocument();
    expect(onSettled).not.toHaveBeenCalled();
  });

  it('renders through an opaque sandbox and reports the current completion once', async () => {
    const result = deferred<DiagramResult>();
    const handles = queueSandboxResults(result.promise);
    const onSettled = vi.fn();
    render(
      <MermaidPreview
        source={source}
        theme="dark"
        identity={identity}
        renderEnabled
        onSettled={onSettled}
      />
    );

    await waitFor(() => expect(sandboxMocks.create).toHaveBeenCalledOnce());
    const frame = screen.getByTitle(/mermaid diagram preview/i);
    expect(frame.tagName).toBe('IFRAME');
    expect(frame).toHaveClass('pointer-events-none');
    expect(frame).toHaveAttribute('sandbox', 'allow-scripts');
    expect(frame).toHaveAttribute('tabindex', '-1');
    expect(frame).not.toHaveAttribute('hidden');
    expect(frame).toHaveAttribute('aria-hidden', 'true');
    expect(frame).toHaveStyle({ position: 'absolute', visibility: 'hidden', height: '16rem' });
    expect(frame.parentElement).toHaveClass('relative');
    expect((frame as HTMLIFrameElement).tabIndex).toBe(-1);
    expect(frame.getAttribute('sandbox')).not.toContain('allow-same-origin');
    expect(screen.getByRole('status')).toHaveAttribute('data-state', 'loading');

    const [, options] = sandboxMocks.create.mock.calls[0] as [
      HTMLIFrameElement,
      Record<string, unknown>,
    ];
    expect(options).toHaveProperty('channel');
    expect(options).toHaveProperty('generation');
    expect(options).not.toHaveProperty('noteId');
    expect(options).not.toHaveProperty('fileId');
    expect(handles[0]?.render).toHaveBeenCalledWith(source, 'dark', expect.any(String));
    expect(document.querySelector('svg')).toBeNull();

    result.resolve({ kind: 'ready', width: 240, height: 120 });
    await waitFor(() => expect(screen.getByRole('status')).toHaveAttribute('data-state', 'ready'));
    expect(onSettled).toHaveBeenCalledOnce();
    expect(frame).toHaveAttribute('aria-hidden', 'false');
    expect(frame).toHaveStyle({ position: 'static', visibility: 'visible', height: '120px' });
    expect(document.querySelector('svg')).toBeNull();
  });

  it('shows deterministic policy and syntax failures without a retry action', async () => {
    const handles = queueSandboxResults({ kind: 'failure', failureKind: 'restricted' });
    render(
      <MermaidPreview
        source={source}
        theme="light"
        identity={identity}
        renderEnabled
        onSettled={vi.fn()}
      />
    );

    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent(/download the original/i)
    );
    expect(screen.queryByRole('button', { name: /retry/i })).not.toBeInTheDocument();
    expect(handles[0]?.dispose).toHaveBeenCalledOnce();
    expect(screen.getByRole('button', { name: /copy source/i })).toBeInTheDocument();
  });

  it('retries transient failures with a fresh channel, generation, request and disposed handle', async () => {
    const first = deferred<DiagramResult>();
    const second = deferred<DiagramResult>();
    const handles = queueSandboxResults(first.promise, second.promise);
    const onSettled = vi.fn();
    render(
      <MermaidPreview
        source={source}
        theme="light"
        identity={identity}
        renderEnabled
        onSettled={onSettled}
      />
    );
    await waitFor(() => expect(sandboxMocks.create).toHaveBeenCalledOnce());

    first.resolve({ kind: 'failure', failureKind: 'unavailable' });
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /retry preview/i })).toBeInTheDocument()
    );
    expect(onSettled).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: /retry preview/i }));
    await waitFor(() => expect(sandboxMocks.create).toHaveBeenCalledTimes(2));

    const [, firstOptions] = sandboxMocks.create.mock.calls[0] as [
      HTMLIFrameElement,
      Record<string, unknown>,
    ];
    const [, secondOptions] = sandboxMocks.create.mock.calls[1] as [
      HTMLIFrameElement,
      Record<string, unknown>,
    ];
    const firstRequest = handles[0]?.render.mock.calls[0]?.[2];
    const secondRequest = handles[1]?.render.mock.calls[0]?.[2];
    expect(firstOptions.channel).not.toBe(secondOptions.channel);
    expect(firstOptions.generation).not.toBe(secondOptions.generation);
    expect(firstRequest).not.toBe(secondRequest);
    expect(handles[0]?.dispose).toHaveBeenCalled();

    second.resolve({ kind: 'ready', width: 240, height: 120 });
    await waitFor(() => expect(screen.getByRole('status')).toHaveAttribute('data-state', 'ready'));
    expect(onSettled).toHaveBeenCalledTimes(2);
  });

  it('disposes stale work after identity or theme changes without publishing its result', async () => {
    const oldResult = deferred<DiagramResult>();
    const newResult = deferred<DiagramResult>();
    const handles = queueSandboxResults(oldResult.promise, newResult.promise);
    const onSettled = vi.fn();
    const view = render(
      <MermaidPreview
        source={source}
        theme="light"
        identity={identity}
        renderEnabled
        onSettled={onSettled}
      />
    );
    await waitFor(() => expect(sandboxMocks.create).toHaveBeenCalledOnce());

    const nextIdentity = { ...identity, requestGeneration: identity.requestGeneration + 1 };
    view.rerender(
      <MermaidPreview
        source={source}
        theme="dark"
        identity={nextIdentity}
        renderEnabled
        onSettled={onSettled}
      />
    );
    await waitFor(() => expect(sandboxMocks.create).toHaveBeenCalledTimes(2));
    expect(handles[0]?.dispose).toHaveBeenCalledOnce();
    expect(handles[1]?.render).toHaveBeenCalledWith(source, 'dark', expect.any(String));

    oldResult.resolve({ kind: 'ready', width: 900, height: 900 });
    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveAttribute('data-state', 'loading')
    );
    expect(onSettled).not.toHaveBeenCalled();

    newResult.resolve({ kind: 'ready', width: 220, height: 140 });
    await waitFor(() => expect(screen.getByRole('status')).toHaveAttribute('data-state', 'ready'));
    expect(onSettled).toHaveBeenCalledOnce();
  });

  it('reports clipboard failures without exposing source in HTML', async () => {
    writeText.mockRejectedValueOnce(new Error('clipboard unavailable'));
    render(
      <MermaidPreview
        source={source}
        theme="light"
        identity={identity}
        renderEnabled={false}
        onSettled={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /copy source/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/could not copy source/i);
    expect(document.body.innerHTML).not.toContain('Alpha');
  });
});
