import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Download,
  ExternalLink,
  MoreVertical,
  Share,
  Smartphone,
  X,
} from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';

interface InstallAppButtonProps {
  variant?: 'header' | 'sidebar' | 'panel';
}

export function InstallAppButton({ variant = 'header' }: InstallAppButtonProps) {
  const { isInstallable, isInstalled, isIOS, isAndroid, inIframe, install } = usePWAInstall();
  const [guideOpen, setGuideOpen] = useState(false);

  useEffect(() => {
    if (!guideOpen) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setGuideOpen(false);
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [guideOpen]);

  const handleClick = async () => {
    if (isInstallable) {
      const accepted = await install();
      if (!accepted) {
        return;
      }
      return;
    }
    setGuideOpen(true);
  };

  if (isInstalled) {
    if (variant === 'panel') {
      return (
        <div className="flex items-center gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-200">
          <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
          <span>ADB Console è già installata come app sul dispositivo.</span>
        </div>
      );
    }
    return null;
  }

  const buttonNode =
    variant === 'header' ? (
      <button
        type="button"
        onClick={() => void handleClick()}
        title="Installa o aggiungi a schermata Home"
        className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg border border-slate-700 px-3 text-xs font-medium text-slate-200 transition-colors hover:bg-slate-800 hover:text-white focus-visible:outline-2 focus-visible:outline-emerald-500 whitespace-nowrap"
      >
        <Download className="h-3.5 w-3.5 text-emerald-400" />
        <span className="hidden sm:inline">Installa</span>
      </button>
    ) : variant === 'sidebar' ? (
      <button
        type="button"
        onClick={() => void handleClick()}
        className="inline-flex h-9 w-full items-center justify-center gap-2 rounded-md border border-slate-700/90 bg-[#0D1219] px-3 text-xs font-medium text-slate-200 transition-colors hover:border-emerald-500/50 hover:bg-slate-800 hover:text-white whitespace-nowrap"
      >
        <Download className="h-3.5 w-3.5 text-emerald-400" />
        {isInstallable ? 'Installa app' : 'Aggiungi a schermata Home'}
      </button>
    ) : (
      <button
        type="button"
        onClick={() => void handleClick()}
        className="inline-flex h-9 items-center gap-2 rounded-lg bg-emerald-600 px-4 text-xs font-semibold text-white transition-colors hover:bg-emerald-500 focus-visible:outline-2 focus-visible:outline-emerald-400 whitespace-nowrap"
      >
        <Download className="h-3.5 w-3.5" />
        {isInstallable ? 'Installa su questo dispositivo' : 'Aggiungi a schermata Home'}
      </button>
    );

  return (
    <>
      {buttonNode}

      {guideOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-labelledby="install-guide-title"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setGuideOpen(false);
          }}
        >
          <div className="w-full max-w-md rounded-xl border border-slate-800 bg-[#111720] shadow-2xl">
            <div className="flex items-start justify-between gap-4 border-b border-slate-800/80 px-6 py-4">
              <div className="flex items-center gap-2.5">
                <Smartphone className="h-5 w-5 shrink-0 text-emerald-400" />
                <h2 id="install-guide-title" className="text-base font-semibold text-slate-100">
                  Aggiungi ADB Console a Home
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setGuideOpen(false)}
                aria-label="Chiudi finestra"
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-slate-800 hover:text-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-4 px-6 py-5 text-sm leading-relaxed text-slate-300">
              {inIframe && (
                <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3.5 text-xs text-amber-100">
                  <p className="font-medium">Stai aprendo l&apos;app in un riquadro incorporato</p>
                  <p className="mt-1 text-amber-200/85">
                    Google Chrome abilita il popup diretto &ldquo;Aggiungi a schermata Home&rdquo;
                    solo quando la pagina è aperta in una scheda a schermo intero.
                  </p>
                  <a
                    href={typeof window !== 'undefined' ? window.location.href : '#'}
                    target="_blank"
                    rel="noreferrer"
                    className="mt-2.5 inline-flex items-center gap-1.5 font-semibold text-amber-100 underline underline-offset-4 hover:text-white"
                  >
                    Apri in una nuova scheda
                    <ExternalLink className="h-3.5 w-3.5" />
                  </a>
                </div>
              )}

              {isIOS ? (
                <ol className="space-y-3 text-sm text-slate-300">
                  <li className="flex items-start gap-2.5">
                    <span className="font-mono text-xs font-semibold text-emerald-400 mt-0.5">
                      1.
                    </span>
                    <span>
                      Tocca il pulsante <strong className="text-slate-100">Condividi</strong>{' '}
                      <Share className="inline h-3.5 w-3.5 text-slate-200" /> nella barra di Safari.
                    </span>
                  </li>
                  <li className="flex items-start gap-2.5">
                    <span className="font-mono text-xs font-semibold text-emerald-400 mt-0.5">
                      2.
                    </span>
                    <span>
                      Scorri e seleziona{' '}
                      <strong className="text-slate-100">Aggiungi alla schermata Home</strong>.
                    </span>
                  </li>
                  <li className="flex items-start gap-2.5">
                    <span className="font-mono text-xs font-semibold text-emerald-400 mt-0.5">
                      3.
                    </span>
                    <span>
                      Conferma con <strong className="text-slate-100">Aggiungi</strong> in alto a
                      destra.
                    </span>
                  </li>
                </ol>
              ) : isAndroid ? (
                <ol className="space-y-3 text-sm text-slate-300">
                  <li className="flex items-start gap-2.5">
                    <span className="font-mono text-xs font-semibold text-emerald-400 mt-0.5">
                      1.
                    </span>
                    <span>
                      Apri il menu di Google Chrome{' '}
                      <MoreVertical className="inline h-3.5 w-3.5 text-slate-200" /> in alto a
                      destra.
                    </span>
                  </li>
                  <li className="flex items-start gap-2.5">
                    <span className="font-mono text-xs font-semibold text-emerald-400 mt-0.5">
                      2.
                    </span>
                    <span>
                      Tocca <strong className="text-slate-100">Aggiungi a schermata Home</strong>{' '}
                      oppure <strong className="text-slate-100">Installa app</strong>.
                    </span>
                  </li>
                  <li className="flex items-start gap-2.5">
                    <span className="font-mono text-xs font-semibold text-emerald-400 mt-0.5">
                      3.
                    </span>
                    <span>
                      Conferma con <strong className="text-slate-100">Installa</strong> per avviare
                      ADB Console a schermo intero.
                    </span>
                  </li>
                </ol>
              ) : (
                <ol className="space-y-3 text-sm text-slate-300">
                  <li className="flex items-start gap-2.5">
                    <span className="font-mono text-xs font-semibold text-emerald-400 mt-0.5">
                      1.
                    </span>
                    <span>
                      In Google Chrome o Edge clicca l&apos;icona{' '}
                      <strong className="text-slate-100">Installa</strong> sul lato destro della
                      barra degli indirizzi (oppure apri il menu{' '}
                      <MoreVertical className="inline h-3.5 w-3.5 text-slate-200" />).
                    </span>
                  </li>
                  <li className="flex items-start gap-2.5">
                    <span className="font-mono text-xs font-semibold text-emerald-400 mt-0.5">
                      2.
                    </span>
                    <span>
                      Scegli{' '}
                      <strong className="text-slate-100">
                        Salva e condividi → Installa ADB Console
                      </strong>{' '}
                      (o <strong className="text-slate-100">Installa app</strong> su Android).
                    </span>
                  </li>
                </ol>
              )}

              <div className="flex items-center justify-end gap-2 pt-2">
                {!inIframe && isInstallable && (
                  <button
                    type="button"
                    onClick={() => {
                      setGuideOpen(false);
                      void install();
                    }}
                    className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-emerald-600 px-4 text-xs font-semibold text-white hover:bg-emerald-500"
                  >
                    <Download className="h-3.5 w-3.5" />
                    Installa ora
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setGuideOpen(false)}
                  className="inline-flex h-9 items-center rounded-lg border border-slate-700 px-4 text-xs font-medium text-slate-200 hover:bg-slate-800"
                >
                  Chiudi
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
