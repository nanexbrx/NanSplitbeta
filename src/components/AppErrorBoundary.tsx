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
        <div className="bg-rose-50 border border-rose-200 rounded-2xl p-4 sm:p-5 space-y-3 text-rose-950">
          <div className="flex items-start gap-2.5">
            <AlertCircle className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
            <div className="space-y-1 min-w-0">
              <h3 className="text-xs font-extrabold text-rose-950">{title}</h3>
              <p className="text-xs text-rose-800 leading-relaxed">{description}</p>
              {this.state.errorMessage && (
                <p className="text-[11px] font-mono text-rose-700/90 break-words bg-white/70 border border-rose-200/80 rounded-lg px-2.5 py-1.5 mt-1">
                  {this.state.errorMessage}
                </p>
              )}
            </div>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              onClick={this.handleRetry}
              className="px-3 py-1.5 bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold rounded-xl transition-colors inline-flex items-center gap-1.5"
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
                className="px-3 py-1.5 bg-white border border-rose-200 hover:bg-rose-100 text-rose-900 text-xs font-semibold rounded-xl transition-colors"
              >
                {resetActionLabel}
              </button>
            )}
          </div>
        </div>
      );
    }

    return (
      <div className="min-h-screen bg-[#F8FAFC] flex items-center justify-center p-4">
        <div className="bg-white border border-slate-200 rounded-2xl p-6 sm:p-8 max-w-md w-full text-center space-y-4 shadow-sm">
          <div className="w-12 h-12 rounded-2xl bg-rose-50 text-rose-600 border border-rose-200 flex items-center justify-center mx-auto">
            <AlertCircle className="w-6 h-6" />
          </div>
          <div className="space-y-1.5">
            <h1 className="text-lg font-extrabold text-slate-900">{title}</h1>
            <p className="text-xs text-slate-600 leading-relaxed">{description}</p>
            {this.state.errorMessage && (
              <p className="text-[11px] font-mono text-rose-700 bg-rose-50 border border-rose-200 rounded-xl px-3 py-2 break-words text-left">
                {this.state.errorMessage}
              </p>
            )}
          </div>
          <div className="flex items-center justify-center gap-2 flex-wrap pt-1">
            <button
              type="button"
              onClick={this.handleRetry}
              className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold rounded-xl transition-colors inline-flex items-center gap-1.5"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Coba Lagi</span>
            </button>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold rounded-xl transition-colors"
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
                className="px-4 py-2 bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 text-xs font-semibold rounded-xl transition-colors"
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
