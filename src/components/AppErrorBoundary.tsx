import React from 'react';
import { AlertCircle, RefreshCw } from 'lucide-react';

interface AppErrorBoundaryProps {
  children: React.ReactNode;
  title?: string;
  description?: string;
  compact?: boolean;
  onResetAction?: () => void;
  resetActionLabel?: string;
  resetKey?: string | number | null;
}

interface AppErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

export class AppErrorBoundary extends React.Component<
  AppErrorBoundaryProps,
  AppErrorBoundaryState
> {
  declare props: Readonly<AppErrorBoundaryProps>;
  declare setState: (
    nextState:
      | Partial<AppErrorBoundaryState>
      | ((prevState: Readonly<AppErrorBoundaryState>) => Partial<AppErrorBoundaryState> | null)
  ) => void;
  state: AppErrorBoundaryState;

  constructor(props: AppErrorBoundaryProps) {
    super(props);
    this.state = {
      hasError: false,
      errorMessage: '',
    };
  }

  static getDerivedStateFromError(error: unknown): AppErrorBoundaryState {
    const msg =
      error instanceof Error && error.message
        ? error.message
        : 'Terjadi kesalahan saat menampilkan halaman.';
    return {
      hasError: true,
      errorMessage: msg,
    };
  }

  componentDidCatch(error: unknown, errorInfo: { componentStack?: string }): void {
    console.error('NanSplit UI ErrorBoundary caught error:', error, errorInfo);
  }

  componentDidUpdate(prevProps: AppErrorBoundaryProps): void {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false, errorMessage: '' });
    }
  }

  handleRetry = () => {
    this.setState({ hasError: false, errorMessage: '' });
  };

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const {
      title = 'Terjadi Gangguan Tampilan',
      description = 'Halaman gagal dimuat karena kesalahan sementara. Anda dapat mencoba lagi atau memuat ulang halaman.',
      compact = false,
      onResetAction,
      resetActionLabel = 'Kembali',
    } = this.props;

    if (compact) {
      return (
        <div className="bg-danger-soft border border-danger-line rounded-2xl p-4 sm:p-5 space-y-3 text-danger">
          <div className="flex items-start gap-2.5">
            <AlertCircle className="w-5 h-5 text-danger shrink-0 mt-0.5" />
            <div className="space-y-1 min-w-0">
              <h3 className="text-xs font-extrabold text-danger">{title}</h3>
              <p className="text-xs text-danger leading-relaxed">{description}</p>
              {this.state.errorMessage && (
                <p className="text-xs text-danger break-words bg-white/70 border border-danger-line rounded-lg px-2.5 py-1.5 mt-1">
                  {this.state.errorMessage}
                </p>
              )}
            </div>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              onClick={this.handleRetry}
              className="px-3 py-1.5 bg-danger-strong hover:bg-danger-strong text-white text-xs font-bold rounded-full transition-colors inline-flex items-center gap-1.5"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Coba Lagi</span>
            </button>
            {onResetAction && (
              <button
                type="button"
                onClick={() => {
                  this.handleRetry();
                  onResetAction();
                }}
                className="px-3 py-1.5 bg-surface border border-danger-line hover:bg-danger-soft text-danger text-xs font-semibold rounded-xl transition-colors"
              >
                {resetActionLabel}
              </button>
            )}
          </div>
        </div>
      );
    }

    return (
      <div className="min-h-screen bg-base flex items-center justify-center p-4">
        <div className="bg-surface rounded-2xl p-6 sm:p-8 max-w-md w-full text-center space-y-4">
          <div className="w-12 h-12 rounded-2xl bg-danger-soft text-danger border border-danger-line flex items-center justify-center mx-auto">
            <AlertCircle className="w-6 h-6" />
          </div>
          <div className="space-y-1.5">
            <h1 className="text-lg font-extrabold text-ink">{title}</h1>
            <p className="text-xs text-ink-soft leading-relaxed">{description}</p>
            {this.state.errorMessage && (
              <p className="text-xs text-danger bg-danger-soft border border-danger-line rounded-xl px-3 py-2 break-words text-left">
                {this.state.errorMessage}
              </p>
            )}
          </div>
          <div className="flex items-center justify-center gap-2 flex-wrap pt-1">
            <button
              type="button"
              onClick={this.handleRetry}
              className="px-4 py-2 bg-brand hover:bg-card text-white text-xs font-bold rounded-full transition-colors inline-flex items-center gap-1.5"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Coba Lagi</span>
            </button>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="px-4 py-2 bg-raised-2 hover:bg-raised-2 text-white text-xs font-bold rounded-xl transition-colors"
            >
              Muat Ulang Halaman
            </button>
            {onResetAction && (
              <button
                type="button"
                onClick={() => {
                  this.handleRetry();
                  onResetAction();
                }}
                className="px-4 py-2 bg-surface hover:bg-raised text-ink-soft text-xs font-semibold rounded-xl transition-colors"
              >
                {resetActionLabel}
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }
}
