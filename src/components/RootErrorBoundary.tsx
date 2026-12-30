import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';

interface RootErrorBoundaryProps {
  readonly children: ReactNode;
}

interface RootErrorBoundaryState {
  readonly hasError: boolean;
}

function detectFallbackLocale(): 'fr' | 'en' {
  try {
    if (typeof window !== 'undefined') {
      const saved = window.localStorage?.getItem('meshcraft_locale');
      if (saved === 'en' || saved === 'fr') return saved;
      if (typeof navigator !== 'undefined' && navigator.language?.toLowerCase().startsWith('en')) {
        return 'en';
      }
    }
  } catch {
    // fallback fr
  }
  return 'fr';
}

export default class RootErrorBoundary extends Component<
  RootErrorBoundaryProps,
  RootErrorBoundaryState
> {
  constructor(props: RootErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError(): RootErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[RootErrorBoundary] Uncaught UI error:', error, info.componentStack);
  }

  render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const locale = detectFallbackLocale();
    const copy =
      locale === 'en'
        ? {
            title: 'An unexpected interface error occurred',
            description:
              'Your saved reviews and server credentials remain protected. Reload the application to resume your workspace.',
            reloadBtn: 'Reload MeSHcraft Studio'
          }
        : {
            title: 'Une erreur inattendue de l’interface est survenue',
            description:
              'Vos revues enregistrées et vos accès serveur restent protégés. Rechargez l’application pour reprendre votre session.',
            reloadBtn: 'Recharger MeSHcraft Studio'
          };

    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6 font-sans text-slate-900">
        <div className="w-full max-w-md bg-white border border-slate-200 rounded-2xl shadow-sm p-6 space-y-4 text-center">
          <div className="w-12 h-12 mx-auto rounded-xl bg-rose-50 border border-rose-200 flex items-center justify-center text-rose-600">
            <AlertTriangle className="w-6 h-6" />
          </div>
          <div className="space-y-1.5">
            <h1 className="text-base font-bold text-slate-900 tracking-tight">{copy.title}</h1>
            <p className="text-xs text-slate-600 leading-relaxed">{copy.description}</p>
          </div>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold shadow-2xs transition-colors cursor-pointer"
          >
            <RefreshCw className="w-4 h-4" />
            <span>{copy.reloadBtn}</span>
          </button>
        </div>
      </div>
    );
  }
}
