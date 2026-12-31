import { useEffect, useState } from 'react';
import {
  Camera,
  Download,
  Loader2,
  Power,
  RefreshCw,
  RotateCcw,
  Smartphone,
} from 'lucide-react';
import type { ConnectionStatus, DeviceInfo, DeviceMode, FastbootInfo } from '../types/adb';

interface DeviceViewProps {
  status: ConnectionStatus;
  mode: DeviceMode;
  deviceInfo: DeviceInfo | null;
  fastbootInfo: FastbootInfo | null;
  loadingInfo: boolean;
  onRefreshInfo: () => Promise<void>;
  onCaptureScreenshot: () => Promise<Blob>;
  onReboot: (mode: '' | 'bootloader' | 'recovery' | 'fastboot' | 'continue') => Promise<void>;
  onOpenConnect: () => void;
}

export function DeviceView({
  status,
  mode,
  deviceInfo,
  fastbootInfo,
  loadingInfo,
  onRefreshInfo,
  onCaptureScreenshot,
  onReboot,
  onOpenConnect,
}: DeviceViewProps) {
  const [screenshotUrl, setScreenshotUrl] = useState<string | null>(null);
  const [screenshotError, setScreenshotError] = useState<string | null>(null);
  const [capturing, setCapturing] = useState(false);
  const [confirmReboot, setConfirmReboot] = useState<
    '' | 'bootloader' | 'recovery' | 'fastboot' | 'continue' | null
  >(null);
  const [rebooting, setRebooting] = useState(false);

  const isConnected = status === 'connected';
  const isFastboot = mode === 'fastboot' || mode === 'fastbootd';

  useEffect(() => {
    return () => {
      if (screenshotUrl) URL.revokeObjectURL(screenshotUrl);
    };
  }, [screenshotUrl]);

  const handleScreenshot = async () => {
    setCapturing(true);
    setScreenshotError(null);
    try {
      const blob = await onCaptureScreenshot();
      const nextUrl = URL.createObjectURL(blob);
      setScreenshotUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return nextUrl;
      });
    } catch (err) {
      setScreenshotError(
        err instanceof Error ? err.message : 'Errore durante la cattura dello screenshot.'
      );
    } finally {
      setCapturing(false);
    }
  };

  const handleConfirmedReboot = async (
    targetMode: '' | 'bootloader' | 'recovery' | 'fastboot' | 'continue'
  ) => {
    setRebooting(true);
    try {
      await onReboot(targetMode);
      setConfirmReboot(null);
    } finally {
      setRebooting(false);
    }
  };

  if (!isConnected) {
    return (
      <section className="flex h-full items-center justify-center px-4 py-10">
        <div className="max-w-md text-center">
          <Smartphone className="mx-auto h-8 w-8 text-slate-600" />
          <h1 className="mt-4 text-xl font-semibold text-slate-100">Nessun dispositivo collegato</h1>
          <p className="mt-2 text-sm leading-relaxed text-slate-400">
            Collega un telefono o tablet Android (Sistema, Recovery, Sideload o Fastboot) e premi{' '}
            <strong className="font-semibold text-slate-200">Connect</strong> per leggere le
            specifiche o le variabili del bootloader.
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

  // Dedicated Fastboot / Fastbootd Inspector
  if (isFastboot) {
    const fbRows: Array<{ label: string; value: string }> = [
      { label: 'Modalità rilevata', value: mode === 'fastbootd' ? 'Fastbootd (userspace)' : 'Fastboot (bootloader)' },
      { label: 'Prodotto', value: fastbootInfo?.product || '—' },
      { label: 'Seriale', value: fastbootInfo?.serial || '—' },
      { label: 'Versione Bootloader', value: fastbootInfo?.bootloaderVersion || '—' },
      { label: 'Versione Baseband', value: fastbootInfo?.basebandVersion || '—' },
      { label: 'Bootloader sbloccato', value: fastbootInfo?.unlocked || '—' },
      { label: 'Secure boot', value: fastbootInfo?.secure || '—' },
      { label: 'Slot attivo', value: fastbootInfo?.currentSlot || '—' },
      { label: 'Numero slot', value: fastbootInfo?.slotCount || '—' },
      { label: 'Tensione batteria', value: fastbootInfo?.batteryVoltage || '—' },
      { label: 'Max download size', value: fastbootInfo?.maxDownloadSize || '—' },
    ];

    return (
      <section aria-label="Dettagli dispositivo Fastboot" className="h-full overflow-y-auto px-4 py-6 sm:px-8">
        <div className="mx-auto max-w-5xl space-y-6">
          <div className="flex flex-wrap items-end justify-between gap-4 border-b border-slate-800/80 pb-5">
            <div>
              <h1 className="text-2xl font-semibold tracking-tight text-slate-100">
                {fastbootInfo?.product || 'Dispositivo Fastboot'}
              </h1>
              <p className="mt-1 font-mono text-xs tabular-nums text-amber-300">
                {mode === 'fastbootd' ? 'Fastbootd' : 'Fastboot'} · {fastbootInfo?.serial || '—'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => void onRefreshInfo()}
              disabled={loadingInfo}
              className="inline-flex h-10 items-center gap-2 rounded-lg border border-slate-700 bg-[#111720] px-4 text-xs font-medium text-slate-200 transition-colors hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loadingInfo ? 'animate-spin' : ''}`} />
              Aggiorna variabili
            </button>
          </div>

          <div className="grid gap-6 lg:grid-cols-[1.25fr_0.9fr] lg:items-start">
            <div className="overflow-hidden rounded-xl border border-slate-800 bg-[#111720]">
              <div className="border-b border-slate-800/80 px-5 py-3.5">
                <h2 className="text-sm font-semibold text-slate-100">Variabili Fastboot (getvar)</h2>
              </div>
              <dl className="divide-y divide-slate-800/60">
                {fbRows.map((row) => (
                  <div key={row.label} className="flex items-center justify-between gap-4 px-5 py-3 text-sm">
                    <dt className="text-slate-400">{row.label}</dt>
                    <dd className="truncate text-right font-mono text-xs tabular-nums text-slate-100">
                      {row.value}
                    </dd>
                  </div>
                ))}
              </dl>
            </div>

            <div className="rounded-xl border border-slate-800 bg-[#111720] p-5">
              <h2 className="text-sm font-semibold text-slate-100">Controlli di riavvio Fastboot</h2>
              <p className="mt-1 text-xs text-slate-400">
                Sposta il dispositivo tra sistema operativo, recovery, bootloader o fastbootd.
              </p>

              <div className="mt-4 flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => setConfirmReboot('')}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-700 px-3 text-xs font-medium text-slate-200 hover:bg-slate-800 whitespace-nowrap"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  Riavvia sistema
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmReboot('recovery')}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-700 px-3 text-xs font-medium text-slate-200 hover:bg-slate-800 whitespace-nowrap"
                >
                  <Power className="h-3.5 w-3.5" />
                  Recovery
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmReboot('bootloader')}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-700 px-3 text-xs font-medium text-slate-200 hover:bg-slate-800 whitespace-nowrap"
                >
                  <Power className="h-3.5 w-3.5" />
                  Bootloader
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmReboot('fastboot')}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-700 px-3 text-xs font-medium text-slate-200 hover:bg-slate-800 whitespace-nowrap"
                >
                  <Power className="h-3.5 w-3.5" />
                  Fastbootd
                </button>
              </div>

              {confirmReboot !== null && (
                <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-red-500/30 bg-red-500/10 px-4 py-3 text-xs text-red-100">
                  <span>
                    Confermi il riavvio
                    {confirmReboot ? ` verso ${confirmReboot}` : ' nel sistema Android'}?
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setConfirmReboot(null)}
                      className="rounded-md px-2.5 py-1.5 text-slate-300 hover:bg-slate-800"
                    >
                      Annulla
                    </button>
                    <button
                      type="button"
                      disabled={rebooting}
                      onClick={() => void handleConfirmedReboot(confirmReboot)}
                      className="rounded-md bg-red-600 px-3 py-1.5 font-semibold text-white hover:bg-red-500 disabled:opacity-50"
                    >
                      {rebooting ? 'Invio…' : 'Conferma'}
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      </section>
    );
  }

  const rows: Array<{ label: string; value: string; mono?: boolean }> = [
    {
      label: 'Modalità ADB',
      value:
        mode === 'recovery'
          ? 'Recovery'
          : mode === 'sideload'
            ? 'Recovery (Sideload)'
            : 'Sistema Android',
    },
    { label: 'Produttore', value: deviceInfo?.manufacturer || '—' },
    { label: 'Modello', value: deviceInfo?.model || '—' },
    { label: 'Nome in codice', value: deviceInfo?.device || '—', mono: true },
    { label: 'Numero seriale', value: deviceInfo?.serial || '—', mono: true },
    { label: 'Versione Android', value: deviceInfo?.androidVersion || '—', mono: true },
    { label: 'Livello API', value: deviceInfo?.apiLevel || '—', mono: true },
    { label: 'Build', value: deviceInfo?.buildId || '—', mono: true },
    { label: 'Architettura CPU', value: deviceInfo?.architecture || '—', mono: true },
    { label: 'Batteria', value: deviceInfo?.batteryLevel || '—', mono: true },
    { label: 'Stato ricarica', value: deviceInfo?.batteryStatus || '—' },
    { label: 'Risoluzione schermo', value: deviceInfo?.screenResolution || '—', mono: true },
    { label: 'Densità display', value: deviceInfo?.screenDensity || '—', mono: true },
    { label: 'Spazio /data', value: deviceInfo?.storageData || '—', mono: true },
    { label: 'Indirizzo IP (wlan0)', value: deviceInfo?.ipAddress || '—', mono: true },
  ];

  return (
    <section
      aria-label="Dettagli dispositivo"
      className="h-full overflow-y-auto px-4 py-6 sm:px-8"
    >
      <div className="mx-auto max-w-5xl space-y-6">
        <div className="flex flex-wrap items-end justify-between gap-4 border-b border-slate-800/80 pb-5">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-slate-100">
              {deviceInfo?.model || 'Dispositivo Android'}
            </h1>
            <p className="mt-1 font-mono text-xs tabular-nums text-slate-400">
              {deviceInfo?.serial || '—'}
              {mode !== 'system' && (
                <>
                  <span className="mx-1.5 text-slate-700">·</span>
                  <span className="text-amber-300">
                    {mode === 'sideload' ? 'Sideload' : 'Recovery'}
                  </span>
                </>
              )}
              {deviceInfo?.androidVersion && deviceInfo.androidVersion !== '—' && (
                <>
                  <span className="mx-1.5 text-slate-700">·</span>
                  Android {deviceInfo.androidVersion}
                </>
              )}
            </p>
          </div>

          <button
            type="button"
            onClick={() => void onRefreshInfo()}
            disabled={loadingInfo || mode === 'sideload'}
            className="inline-flex h-10 items-center gap-2 rounded-lg border border-slate-700 bg-[#111720] px-4 text-xs font-medium text-slate-200 transition-colors hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loadingInfo ? 'animate-spin' : ''}`} />
            Aggiorna dati
          </button>
        </div>

        <div className="grid gap-6 lg:grid-cols-[1.25fr_0.9fr] lg:items-start">
          <div className="overflow-hidden rounded-xl border border-slate-800 bg-[#111720]">
            <div className="border-b border-slate-800/80 px-5 py-3.5">
              <h2 className="text-sm font-semibold text-slate-100">Specifiche rilevate</h2>
            </div>
            <dl className="divide-y divide-slate-800/60">
              {rows.map((row) => (
                <div
                  key={row.label}
                  className="flex items-center justify-between gap-4 px-5 py-3 text-sm"
                >
                  <dt className="text-slate-400">{row.label}</dt>
                  <dd
                    className={`truncate text-right text-slate-100 ${
                      row.mono ? 'font-mono text-xs tabular-nums' : 'font-medium'
                    }`}
                  >
                    {row.value}
                  </dd>
                </div>
              ))}
            </dl>
          </div>

          <div className="space-y-6">
            {mode === 'system' && (
              <div className="overflow-hidden rounded-xl border border-slate-800 bg-[#111720]">
                <div className="flex items-center justify-between gap-3 border-b border-slate-800/80 px-5 py-3.5">
                  <h2 className="text-sm font-semibold text-slate-100">Schermata dispositivo</h2>
                  <div className="flex items-center gap-2">
                    {screenshotUrl && (
                      <a
                        href={screenshotUrl}
                        download={`screenshot-${deviceInfo?.serial || 'android'}.png`}
                        className="inline-flex h-8 items-center gap-1.5 rounded-md border border-slate-700 px-2.5 text-xs font-medium text-slate-200 transition-colors hover:bg-slate-800 whitespace-nowrap"
                      >
                        <Download className="h-3.5 w-3.5" />
                        Salva PNG
                      </a>
                    )}
                    <button
                      type="button"
                      onClick={() => void handleScreenshot()}
                      disabled={capturing}
                      className="inline-flex h-8 items-center gap-1.5 rounded-md bg-emerald-600 px-3 text-xs font-semibold text-white transition-colors hover:bg-emerald-500 disabled:opacity-50 whitespace-nowrap"
                    >
                      {capturing ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Camera className="h-3.5 w-3.5" />
                      )}
                      Acquisisci
                    </button>
                  </div>
                </div>

                <div className="p-5">
                  {screenshotError && (
                    <p className="mb-3 text-xs text-red-300">{screenshotError}</p>
                  )}

                  {screenshotUrl ? (
                    <img
                      src={screenshotUrl}
                      alt="Screenshot acquisito dal dispositivo Android"
                      className="mx-auto max-h-[380px] rounded-lg border border-slate-800 object-contain"
                    />
                  ) : (
                    <div className="flex h-48 flex-col items-center justify-center rounded-lg border border-dashed border-slate-800 bg-[#0D1219] px-4 text-center">
                      <Camera className="h-6 w-6 text-slate-600" />
                      <p className="mt-2 text-xs text-slate-500">
                        Premi &ldquo;Acquisisci&rdquo; per catturare una schermata PNG tramite{' '}
                        <code className="font-mono text-slate-400">screencap -p</code>.
                      </p>
                    </div>
                  )}
                </div>
              </div>
            )}

            <div className="rounded-xl border border-slate-800 bg-[#111720] p-5">
              <h2 className="text-sm font-semibold text-slate-100">Controlli di riavvio</h2>
              <p className="mt-1 text-xs text-slate-400">
                Invia comandi diretti di riavvio al dispositivo collegato.
              </p>

              <div className="mt-4 flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => setConfirmReboot('')}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-700 px-3 text-xs font-medium text-slate-200 transition-colors hover:bg-slate-800 whitespace-nowrap"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  Riavvia
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmReboot('bootloader')}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-700 px-3 text-xs font-medium text-slate-200 transition-colors hover:bg-slate-800 whitespace-nowrap"
                >
                  <Power className="h-3.5 w-3.5" />
                  Bootloader
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmReboot('recovery')}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-700 px-3 text-xs font-medium text-slate-200 transition-colors hover:bg-slate-800 whitespace-nowrap"
                >
                  <Power className="h-3.5 w-3.5" />
                  Recovery
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmReboot('fastboot')}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-700 px-3 text-xs font-medium text-slate-200 transition-colors hover:bg-slate-800 whitespace-nowrap"
                >
                  <Power className="h-3.5 w-3.5" />
                  Fastbootd
                </button>
              </div>

              {confirmReboot !== null && (
                <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-red-500/30 bg-red-500/10 px-4 py-3 text-xs text-red-100">
                  <span>
                    Confermi il riavvio
                    {confirmReboot ? ` in modalità ${confirmReboot}` : ' normale'}?
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setConfirmReboot(null)}
                      className="rounded-md px-2.5 py-1.5 text-slate-300 hover:bg-slate-800"
                    >
                      Annulla
                    </button>
                    <button
                      type="button"
                      disabled={rebooting}
                      onClick={() => void handleConfirmedReboot(confirmReboot)}
                      className="rounded-md bg-red-600 px-3 py-1.5 font-semibold text-white hover:bg-red-500 disabled:opacity-50"
                    >
                      {rebooting ? 'Invio…' : 'Conferma'}
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
