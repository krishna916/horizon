export interface SandboxReadyMessage {
  type: 'ready';
  channel: string;
  generation: number;
}

export interface SandboxRenderMessage {
  type: 'render';
  channel: string;
  generation: number;
  requestId: string;
  source: string;
  theme: 'light' | 'dark';
}

export interface SandboxRenderedMessage {
  type: 'rendered';
  channel: string;
  generation: number;
  requestId: string;
  width: number;
  height: number;
}

export type SandboxFailureKind = 'busy' | 'invalid' | 'renderer' | 'restricted';

export interface SandboxFailedMessage {
  type: 'failed';
  channel: string;
  generation: number;
  requestId: string;
  reason: SandboxFailureKind;
}

export type ParentToSandboxMessage = SandboxReadyMessage | SandboxRenderMessage;
export type SandboxToParentMessage =
  SandboxReadyMessage | SandboxRenderedMessage | SandboxFailedMessage;

const readyKeys = ['type', 'channel', 'generation'];
const renderKeys = ['type', 'channel', 'generation', 'requestId', 'source', 'theme'];
const renderedKeys = ['type', 'channel', 'generation', 'requestId', 'width', 'height'];
const failedKeys = ['type', 'channel', 'generation', 'requestId', 'reason'];
const failureKinds = new Set<SandboxFailureKind>(['busy', 'invalid', 'renderer', 'restricted']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasExactKeys(value: Record<string, unknown>, keys: string[]): boolean {
  return (
    Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key))
  );
}

function isChannel(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(value);
}

function isGeneration(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) >= 0;
}

function isRequestId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
}

function hasIdentity(value: Record<string, unknown>): boolean {
  return isChannel(value.channel) && isGeneration(value.generation);
}

export function isParentToSandboxMessage(value: unknown): value is ParentToSandboxMessage {
  if (!isRecord(value) || !hasIdentity(value)) return false;

  if (value.type === 'ready') return hasExactKeys(value, readyKeys);
  return (
    value.type === 'render' &&
    hasExactKeys(value, renderKeys) &&
    isRequestId(value.requestId) &&
    typeof value.source === 'string' &&
    (value.theme === 'light' || value.theme === 'dark')
  );
}

export function isSandboxToParentMessage(value: unknown): value is SandboxToParentMessage {
  if (!isRecord(value) || !hasIdentity(value)) return false;

  if (value.type === 'ready') return hasExactKeys(value, readyKeys);
  if (value.type === 'rendered') {
    return (
      hasExactKeys(value, renderedKeys) &&
      isRequestId(value.requestId) &&
      Number.isFinite(value.width) &&
      Number(value.width) >= 1 &&
      Number(value.width) <= 4096 &&
      Number.isFinite(value.height) &&
      Number(value.height) >= 1 &&
      Number(value.height) <= 4096
    );
  }
  return (
    value.type === 'failed' &&
    hasExactKeys(value, failedKeys) &&
    isRequestId(value.requestId) &&
    typeof value.reason === 'string' &&
    failureKinds.has(value.reason as SandboxFailureKind)
  );
}
