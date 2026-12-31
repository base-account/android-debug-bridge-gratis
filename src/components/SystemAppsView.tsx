import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRightLeft,
  CheckCircle2,
  Loader2,
  Lock,
  Power,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
} from 'lucide-react';
import type { ConnectionStatus, DeviceMode, RootStatus, SystemAppEntry } from '../types/adb';

interface SystemAppsViewProps {
  status: ConnectionStatus;
  mode?: DeviceMode;
  rootStatus: RootStatus;
  checkingRoot: boolean;
  systemApps: SystemAppEntry[];
  loadingApps: boolean;
  busyPackage: string | null;
  operationLogs: string[];
  operationResult: { kind: 'success' | 'error' | 'warning'; text: string; requiresReboot?: boolean } | null;
  onCheckRoot: () => Promise<void>;
  onRefreshApps: () => Promise<void>;
  onToggleDisable: (pkg: string, disable: boolean) => Promise<void>;
  onConvertToUser: (pkg: string) => Promise<void>;
  onOpenConnect: () => void;
  onReboot: () => Promise<void>;
  onOpenTerminal: () => void;
}

type AppFilter = 'all' | 'active' | 'disabled' | 'protected';

export function SystemAppsView({
  status,
  mode = 'system',
  rootStatus,
  checkingRoot,
  systemApps,
  loadingApps,
  busyPackage,
  operationLogs,
  operationResult,
  onCheckRoot,
  onRefreshApps,
  onToggleDisable,
  onConvertToUser,
  onOpenConnect,
  onReboot,
  onOpenTerminal,
}: SystemAppsViewProps) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<AppFilter>('all');
  const [pendingAction, setPendingAction] = useState<{
    type: 'disable' | 'enable' | 'convert';
    app: SystemAppEntry;
  } | null>(null);

  const isConnected = status === 'connected';
  const rootUnlocked = isConnected && rootStatus.checked && rootStatus.hasRoot;

  const counts = useMemo(() => {
    let active = 0;
    let disabled = 0;
    let protectedCount = 0;
    for (const app of systemApps) {
      if (app.disabled) disabled += 1;
      else active += 1;
      if (app.isProtected) protectedCount += 1;
    }
    return { all: systemApps.length, active, disabled, protectedCount };
  }, [systemApps]);

  const filteredApps = useMemo(() => {
    const q = query.trim().toLowerCase();
    return systemApps.filter((app) => {
      if (filter === 'active' && app.disabled) return false;
      if (filter === 'disabled' && !app.disabled) return false;
      if (filter === 'protected' && !app.isProtected) return false;
      if (!q) return true;
      return (
        app.packageName.toLowerCase().includes(q) ||
        app.apkPath.toLowerCase().includes(q) ||
        app.partition.toLowerCase().includes(q)
      );
    });
  }, [systemApps, query, filter]);

  const handleConfirm = async () => {
    if (!pendingAction) return;
    const { type, app } = pendingAction;
    setPendingAction(null);
    if (type === 'disable') {
      await onToggleDisable(app.packageName, true);
    } else if (type === 'enable') {
      await onToggleDisable(app.packageName, false);
    } else {
      await onConvertToUser(app.packageName);
    }
  };

  if (!isConnected) {
    return (
      <section className="flex h-full items-center justify-center px-4 py-10">
        <div className="max-w-md text-center">
          <Smartphone className="mx-auto h-8 w-8 text-slate-600" />
          <h1 className="mt-4 text-xl font-semibold text-slate-100">
            Nessun dispositivo collegato
          </h1>
          <p className="mt-2 text-sm leading-relaxed text-slate-400">
            Collega un dispositivo Android con <strong className="font-semibold text-slate-200">permessi di root</strong>{' '}
            tramite USB o wireless per disattivare app di sistema o convertirle in comuni app utente.
          </p>
          <button
            type="button"
            onClick={onOpenConnect}
            className="mt-6 inline-flex h-10 items-center rounded-lg bg-emerald-600 px-5 text-sm font-semibold text-white transition-colors hover:bg-emerald-500"
          >
            Connect
          </button>
        </div>
      </section>
    );
  }

  if (mode === 'fastboot' || mode === 'fastbootd' || mode === 'sideload') {
    return (
      <section className="flex h-full items-center justify-center px-4 py-10">
        <div className="max-w-md text-center">
          <Lock className="mx-auto h-8 w-8 text-amber-400" />
          <h1 className="mt-4 text-xl font-semibold text-slate-100">
            Modalità {mode === 'fastbootd' ? 'Fastbootd' : mode === 'fastboot' ? 'Fastboot' : 'Sideload'} attiva
          </h1>
          <p className="mt-2 text-sm leading-relaxed text-slate-400">
            La gestione delle app di sistema richiede Android avviato normalmente con permessi di
            root. Riavvia il dispositivo nel sistema per usare questa sezione.
          </p>
          <button
            type="button"
            onClick={onOpenTerminal}
            className="mt-6 inline-flex h-10 items-center rounded-lg border border-slate-700 bg-[#111720] px-5 text-sm font-medium text-slate-200 transition-colors hover:bg-slate-800"
          >
            Torna al terminale
          </button>
        </div>
      </section>
    );
  }

  return (
    <section
      aria-label="Gestione app di sistema con permessi di root"
      className="h-full overflow-y-auto px-4 py-6 sm:px-8"
    >
      <div className="mx-auto max-w-5xl space-y-5">
        {/* Page header */}
        <div className="flex flex-wrap items-end justify-between gap-4 border-b border-slate-800/80 pb-5">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-slate-100">
              App di sistema (Root)
            </h1>
            <p className="mt-1 text-sm text-slate-400">
              Funzionalità riservata ai dispositivi con permessi di root verificati ({' '}
              <code className="font-mono text-xs text-slate-300">su -c id → uid=0</code> ).
            </p>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void onCheckRoot()}
              disabled={checkingRoot}
              className="inline-flex h-10 items-center gap-2 rounded-lg bg-emerald-600 px-4 text-xs font-semibold text-white transition-colors hover:bg-emerald-500 disabled:opacity-50 whitespace-nowrap"
            >
              {checkingRoot ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <ShieldCheck className="h-3.5 w-3.5" />
              )}
              {rootStatus.checked ? 'Ricontrolla root' : 'Verifica root'}
            </button>

            <button
              type="button"
              onClick={() => void onRefreshApps()}
              disabled={loadingApps}
              className="inline-flex h-10 items-center gap-2 rounded-lg border border-slate-700 bg-[#111720] px-3.5 text-xs font-medium text-slate-200 transition-colors hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loadingApps ? 'animate-spin' : ''}`} />
              Aggiorna elenco
            </button>
          </div>
        </div>

        {/* Root gate status panel */}
        <div
          className={`flex flex-wrap items-start justify-between gap-4 rounded-xl border p-4 text-sm ${
            rootUnlocked
              ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-100'
              : rootStatus.checked && !rootStatus.hasRoot
                ? 'border-red-500/30 bg-red-500/10 text-red-100'
                : 'border-amber-500/30 bg-amber-500/10 text-amber-100'
          }`}
        >
          <div className="flex items-start gap-3">
            {rootUnlocked ? (
              <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-400" />
            ) : rootStatus.checked && !rootStatus.hasRoot ? (
              <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-red-400" />
            ) : (
              <Lock className="mt-0.5 h-5 w-5 shrink-0 text-amber-400" />
            )}
            <div className="space-y-1">
              <p className="font-semibold">
                {rootUnlocked
                  ? 'Accesso root verificato — azioni sbloccate'
                  : rootStatus.checked && !rootStatus.hasRoot
                    ? 'Permessi di root non disponibili — azioni bloccate'
                    : 'Verifica root richiesta per sbloccare le modifiche'}
              </p>
              <p className="text-xs leading-relaxed opacity-90">
                {rootStatus.checked
                  ? rootStatus.detail
                  : 'Premi "Verifica root" per controllare se il dispositivo concede uid=0 tramite su (Magisk, KernelSU o SuperSU).'}
              </p>
              {rootStatus.checked && rootStatus.identity && (
                <p className="font-mono text-[11px] opacity-80">
                  Risposta su: {rootStatus.identity}
                  {rootUnlocked && (
                    <>
                      <span className="mx-1.5">·</span>
                      {rootStatus.hasMagisk
                        ? 'Magisk rilevato (supporto .replace per partizioni RO)'
                        : 'Rimozione diretta RW'}
                    </>
                  )}
                </p>
              )}
            </div>
          </div>
        </div>

        {/* Operation result banner */}
        {operationResult && (
          <div
            className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-3 text-xs leading-relaxed ${
              operationResult.kind === 'success'
                ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-100'
                : operationResult.kind === 'warning'
                  ? 'border-amber-500/30 bg-amber-500/10 text-amber-100'
                  : 'border-red-500/30 bg-red-500/10 text-red-100'
            }`}
          >
            <span className="flex-1">{operationResult.text}</span>
            <div className="flex shrink-0 items-center gap-2">
              {operationResult.requiresReboot && (
                <button
                  type="button"
                  onClick={() => void onReboot()}
                  className="inline-flex h-8 items-center gap-1.5 rounded-md bg-emerald-600 px-3 text-xs font-semibold text-white hover:bg-emerald-500 whitespace-nowrap"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  Riavvia ora
                </button>
              )}
              <button
                type="button"
                onClick={onOpenTerminal}
                className="inline-flex h-8 items-center rounded-md border border-slate-700 bg-[#0D1219] px-3 text-xs font-medium text-slate-200 hover:bg-slate-800 whitespace-nowrap"
              >
                Vedi terminale
              </button>
            </div>
          </div>
        )}

        {/* Inline confirmation panel */}
        {pendingAction && (
          <div className="rounded-xl border border-amber-500/40 bg-[#111720] p-4">
            <div className="flex items-start gap-3">
              <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-400" />
              <div className="min-w-0 flex-1 space-y-2">
                <p className="text-sm font-semibold text-slate-100">
                  {pendingAction.type === 'disable' &&
                    `Confermi la disattivazione di ${pendingAction.app.packageName}?`}
                  {pendingAction.type === 'enable' &&
                    `Confermi la riattivazione di ${pendingAction.app.packageName}?`}
                  {pendingAction.type === 'convert' &&
                    `Convertire ${pendingAction.app.packageName} in app utente?`}
                </p>
                <p className="text-xs leading-relaxed text-slate-400">
                  {pendingAction.type === 'disable' &&
                    'L’app verrà disattivata a livello di sistema tramite root (pm disable). Potrai riattivarla in qualsiasi momento.'}
                  {pendingAction.type === 'enable' &&
                    'L’app verrà riabilitata immediatamente tramite root (pm enable).'}
                  {pendingAction.type === 'convert' &&
                    (rootStatus.hasMagisk
                      ? `Verrà copiato l’APK in /data/local/tmp, creato un modulo Magisk (.replace) per nascondere ${pendingAction.app.apkPath} e reinstallata l’app come comune app utente. Sarà necessario un riavvio.`
                      : `Verrà salvato un backup in /data/local/tmp, tentata la rimozione di ${pendingAction.app.apkPath} (solo se la partizione è scrivibile) e reinstallata l’app come comune app utente.`)}
                </p>
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => void handleConfirm()}
                    className={`inline-flex h-9 items-center rounded-lg px-4 text-xs font-semibold text-white transition-colors ${
                      pendingAction.type === 'enable'
                        ? 'bg-emerald-600 hover:bg-emerald-500'
                        : 'bg-amber-600 hover:bg-amber-500'
                    }`}
                  >
                    {pendingAction.type === 'disable' && 'Disattiva con root'}
                    {pendingAction.type === 'enable' && 'Riattiva con root'}
                    {pendingAction.type === 'convert' && 'Converti ora'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setPendingAction(null)}
                    className="inline-flex h-9 items-center rounded-lg border border-slate-700 px-3 text-xs font-medium text-slate-300 hover:bg-slate-800"
                  >
                    Annulla
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Live operation log box */}
        {operationLogs.length > 0 && (
          <div className="overflow-hidden rounded-xl border border-slate-800 bg-[#0D1219]">
            <div className="flex items-center justify-between border-b border-slate-800/80 px-4 py-2 text-xs text-slate-400">
              <span>Output ultima operazione root</span>
              <button
                type="button"
                onClick={onOpenTerminal}
                className="text-emerald-400 hover:text-emerald-300"
              >
                Apri terminale
              </button>
            </div>
            <pre className="max-h-40 overflow-y-auto px-4 py-3 font-mono text-xs leading-relaxed text-slate-200 whitespace-pre-wrap break-words">
              {operationLogs.join('\n')}
            </pre>
          </div>
        )}

        {/* Filter & search controls */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Filtro app di sistema">
            {(
              [
                ['all', `Tutte (${counts.all})`],
                ['active', `Attive (${counts.active})`],
                ['disabled', `Disattivate (${counts.disabled})`],
                ['protected', `Protette (${counts.protectedCount})`],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={filter === id}
                onClick={() => setFilter(id)}
                className={`h-9 rounded-lg px-3 text-xs font-medium tabular-nums transition-colors whitespace-nowrap ${
                  filter === id
                    ? 'bg-slate-800 text-slate-100'
                    : 'bg-[#111720] text-slate-400 hover:bg-slate-800/70 hover:text-slate-200'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="relative w-full sm:w-72">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500"
              aria-hidden="true"
            />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Cerca package o percorso..."
              aria-label="Cerca app di sistema"
              className="h-9 w-full rounded-lg border border-slate-800 bg-[#111720] pl-9 pr-3 text-xs text-slate-100 placeholder:text-slate-500 focus:border-emerald-500/60 focus:outline-none"
            />
          </div>
        </div>

        {/* System apps list */}
        {loadingApps && systemApps.length === 0 ? (
          <div className="flex h-48 items-center justify-center rounded-xl border border-slate-800 bg-[#111720] text-sm text-slate-400">
            <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            Lettura pacchetti di sistema dal dispositivo…
          </div>
        ) : filteredApps.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-800 bg-[#111720]/60 px-6 py-12 text-center">
            <p className="text-sm font-medium text-slate-300">
              {systemApps.length === 0
                ? 'Nessuna app di sistema caricata'
                : 'Nessun pacchetto corrisponde ai filtri'}
            </p>
            <p className="mt-1 text-xs text-slate-500">
              {systemApps.length === 0
                ? 'Premi "Aggiorna elenco" per leggere i pacchetti installati sul dispositivo.'
                : 'Prova a modificare la ricerca o seleziona "Tutte".'}
            </p>
          </div>
        ) : (
          <div className="divide-y divide-slate-800/80 overflow-hidden rounded-xl border border-slate-800 bg-[#111720]">
            {filteredApps.map((app) => {
              const isBusyThis = busyPackage === app.packageName;
              const disableBlocked = !rootUnlocked || app.isProtected || busyPackage !== null;
              const enableBlocked = !rootUnlocked || busyPackage !== null;
              const convertBlocked =
                !rootUnlocked || app.isProtected || app.isUpdatedOnData || busyPackage !== null;

              return (
                <article
                  key={app.packageName}
                  className="flex flex-col gap-3 px-5 py-3.5 transition-colors hover:bg-slate-800/30 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                      <span className="font-mono">{app.partition}</span>
                      <span aria-hidden="true">·</span>
                      <span className={app.disabled ? 'text-amber-300' : 'text-emerald-400'}>
                        {app.disabled ? 'Disattivata' : 'Attiva'}
                      </span>
                      {app.isProtected && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="text-slate-400">Critica di sistema</span>
                        </>
                      )}
                      {app.isUpdatedOnData && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="text-slate-400">Aggiornata in /data</span>
                        </>
                      )}
                    </div>

                    <p className="mt-1 truncate font-mono text-sm font-medium text-slate-100">
                      {app.packageName}
                    </p>
                    <p className="mt-0.5 truncate font-mono text-[11px] text-slate-500">
                      {app.apkPath}
                    </p>
                  </div>

                  <div className="flex shrink-0 flex-wrap items-center gap-2">
                    {app.disabled ? (
                      <button
                        type="button"
                        disabled={enableBlocked}
                        onClick={() => setPendingAction({ type: 'enable', app })}
                        className="inline-flex h-8 items-center gap-1.5 rounded-md border border-emerald-500/40 bg-emerald-500/10 px-3 text-xs font-medium text-emerald-200 transition-colors hover:bg-emerald-500/20 disabled:cursor-not-allowed disabled:opacity-35 whitespace-nowrap"
                      >
                        {isBusyThis ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Power className="h-3.5 w-3.5" />
                        )}
                        Riattiva
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={disableBlocked}
                        title={
                          !rootUnlocked
                            ? 'Richiede permessi di root verificati'
                            : app.isProtected
                              ? 'Pacchetto essenziale per Android'
                              : 'Disattiva app di sistema con root'
                        }
                        onClick={() => setPendingAction({ type: 'disable', app })}
                        className="inline-flex h-8 items-center gap-1.5 rounded-md border border-slate-700 bg-slate-900/60 px-3 text-xs font-medium text-slate-200 transition-colors hover:border-amber-500/40 hover:bg-amber-500/10 hover:text-amber-200 disabled:cursor-not-allowed disabled:opacity-35 whitespace-nowrap"
                      >
                        {isBusyThis ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Power className="h-3.5 w-3.5" />
                        )}
                        Disattiva
                      </button>
                    )}

                    <button
                      type="button"
                      disabled={convertBlocked}
                      title={
                        !rootUnlocked
                          ? 'Richiede permessi di root verificati'
                          : app.isProtected
                            ? 'Pacchetto essenziale per Android'
                            : app.isUpdatedOnData
                              ? 'Disinstalla prima gli aggiornamenti su /data'
                              : 'Converte in app utente standard (root)'
                      }
                      onClick={() => setPendingAction({ type: 'convert', app })}
                      className="inline-flex h-8 items-center gap-1.5 rounded-md bg-slate-800 px-3 text-xs font-medium text-slate-100 transition-colors hover:bg-emerald-600 hover:text-white disabled:cursor-not-allowed disabled:opacity-35 whitespace-nowrap"
                    >
                      <ArrowRightLeft className="h-3.5 w-3.5" />
                      Converti in app
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
