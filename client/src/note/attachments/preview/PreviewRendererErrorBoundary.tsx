import { Component } from 'react';
import type { ErrorInfo, ReactNode } from 'react';

interface PreviewRendererErrorBoundaryProps {
  readonly children: ReactNode;
  readonly fallback: ReactNode;
  readonly onError: () => void;
}

interface PreviewRendererErrorBoundaryState {
  readonly failed: boolean;
}

export class PreviewRendererErrorBoundary extends Component<
  PreviewRendererErrorBoundaryProps,
  PreviewRendererErrorBoundaryState
> {
  state: PreviewRendererErrorBoundaryState = { failed: false };

  static getDerivedStateFromError(): PreviewRendererErrorBoundaryState {
    return { failed: true };
  }

  componentDidCatch(_error: Error, _info: ErrorInfo) {
    this.props.onError();
  }

  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}
