import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, Check, Copy, RefreshCw } from 'lucide-react';
import { buildSanitizedClientDiagnostic } from '../services/clientDiagnosticService';

interface RootErrorBoundaryProps {
  readonly children: ReactNode;
}

interface RootErrorBoundaryState {
  readonly hasError: boolean;
  readonly errorName?: string;
  readonly errorMessage?: string;
  readonly componentStack?: string;
  readonly capturedAtIso?: string;
  readonly copiedDiagnostic: boolean;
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
    this.state = {
      hasError: false,
      copiedDiagnostic: false
    };
  }

  static getDerivedStateFromError(error: Error): Partial<RootErrorBoundaryState> {
    return {
      hasError: true,
      errorName: error?.name || 'Error',
      errorMessage: error?.message || '',
      capturedAtIso: new Date().toISOString(),
      copiedDiagnostic: false
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[RootErrorBoundary] Uncaught UI error:', error, info.componentStack);
    this.setState({
      errorName: error?.name || 'Error',
      errorMessage: error?.message || '',
      componentStack: info.componentStack || ''
    });
  }

  private readonly handleCopyDiagnostic = async (locale: 'fr' | 'en'): Promise<void> => {
    const diagnostic = buildSanitizedClientDiagnostic({
      errorName: this.state.errorName,
      errorMessage: this.state.errorMessage,
      componentStack: this.state.componentStack,
      pathname: typeof window !== 'undefined' ? window.location.pathname : '/',
      locale,
      timestampIso: this.state.capturedAtIso,
      userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : undefined
    });

    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(diagnostic);
      } else if (typeof document !== 'undefined') {
        const textarea = document.createElement('textarea');
        textarea.value = diagnostic;
        textarea.setAttribute('readonly', '');
        textarea.style.position = 'fixed';
        textarea.style.opacity = '0';
        document.body.appendChild(textarea);
        textarea.select();
        document.execCommand('copy');
        document.body.removeChild(textarea);
      }
      this.setState({ copiedDiagnostic: true });
      setTimeout(() => {
        this.setState({ copiedDiagnostic: false });
      }, 2500);
    } catch {
      // ignore clipboard errors in restricted contexts
    }
  };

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
            reloadBtn: 'Reload MeSHcraft Studio',
            copyDiagBtn: 'Copy diagnostic',
            copiedDiagBtn: 'Diagnostic copied',
            privacyNote: 'Diagnostic includes only the error type, timestamp, and route (no review content or API keys).'
          }
        : {
            title: 'Une erreur inattendue de l’interface est survenue',
            description:
              'Vos revues enregistrées et vos accès serveur restent protégés. Rechargez l’application pour reprendre votre session.',
            reloadBtn: 'Recharger MeSHcraft Studio',
            copyDiagBtn: 'Copier le diagnostic',
            copiedDiagBtn: 'Diagnostic copié',
            privacyNote: 'Le diagnostic contient uniquement le type d’erreur, l’horodatage et la route (aucun contenu de revue ni clé API).'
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
          <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold shadow-2xs transition-colors cursor-pointer"
            >
              <RefreshCw className="w-4 h-4" />
              <span>{copy.reloadBtn}</span>
            </button>
            <button
              type="button"
              onClick={() => void this.handleCopyDiagnostic(locale)}
              className="inline-flex items-center justify-center gap-2 px-3.5 py-2.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold transition-colors cursor-pointer"
            >
              {this.state.copiedDiagnostic ? (
                <Check className="w-4 h-4 text-emerald-600" />
              ) : (
                <Copy className="w-4 h-4 text-slate-500" />
              )}
              <span>{this.state.copiedDiagnostic ? copy.copiedDiagBtn : copy.copyDiagBtn}</span>
            </button>
          </div>
          <p className="text-[11px] text-slate-500 leading-relaxed">{copy.privacyNote}</p>
        </div>
      </div>
    );
  }
}
