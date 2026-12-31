import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  KeyRound,
  Loader2,
  Plus,
  RefreshCw,
  Smartphone,
  Trash2,
  Usb,
  Wifi,
  X,
} from 'lucide-react';
import { detectUsbDeviceMode, formatUsbDeviceLabel } from '../adb/protocol';
import {
  extractInlineHostPort,
  fetchWirelessBridgeStatus,
  parseHostAndPortInput,
  type WirelessBridgeStatus,
} from '../adb/wireless';
import type {
  ConnectionTransport,
  DeviceSession,
  SavedWirelessTarget,
  WebUsbEnvironment,
} from '../types/adb';

interface ConnectModalProps {
  open: boolean;
  initialMode?: ConnectionTransport;
  onClose: () => void;
  env: WebUsbEnvironment;
  pairedDevices: USBDevice[];
  sessions: DeviceSession[];
  savedWirelessTargets: SavedWirelessTarget[];
  connecting: boolean;
  statusDetail: string;
  errorMessage: string | null;
  keyFingerprint: string;
  onRequestNewDevice: () => Promise<void>;
  onSelectDevice: (device: USBDevice) => Promise<void>;
  onForgetDevice: (device: USBDevice) => Promise<void>;
  onConnectWireless: (host: string, port: number) => Promise<void>;
  onEnableTcpIpFromUsb?: (sessionId: string) => Promise<string | null>;
  onRemoveWirelessTarget: (host: string, port: number) => void;
  onOpenSessionShell: (sessionId: string) => void;
  onDisconnectSession: (sessionId: string) => Promise<void>;
  onRefreshDevices: () => Promise<void>;
  onResetKey: () => Promise<void>;
  onClearError: () => void;
}

export function ConnectModal({
  open,
  initialMode = 'usb',
  onClose,
  env,
  pairedDevices,
  sessions,
  savedWirelessTargets,
  connecting,
  statusDetail,
  errorMessage,
  keyFingerprint,
  onRequestNewDevice,
  onSelectDevice,
  onForgetDevice,
  onConnectWireless,
  onEnableTcpIpFromUsb,
  onRemoveWirelessTarget,
  onOpenSessionShell,
  onDisconnectSession,
  onRefreshDevices,
  onResetKey,
  onClearError,
}: ConnectModalProps) {
  const [mode, setMode] = useState<ConnectionTransport>(initialMode);
  const [ipInput, setIpInput] = useState('');
  const [portInput, setPortInput] = useState('5555');
  const [localError, setLocalError] = useState<string | null>(null);
  const [bridgeStatus, setBridgeStatus] = useState<WirelessBridgeStatus | null>(null);
  const [tcpIpBusy, setTcpIpBusy] = useState(false);
  const [tcpIpNote, setTcpIpNote] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setMode(initialMode);
      setLocalError(null);
      setTcpIpNote(null);
    }
  }, [open, initialMode]);

  useEffect(() => {
    if (!open || mode !== 'wireless') return;
    let active = true;
    void fetchWirelessBridgeStatus().then((status) => {
      if (active) setBridgeStatus(status);
    });
    return () => {
      active = false;
    };
  }, [open, mode]);

  useEffect(() => {
    if (!open) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [open, onClose]);

  if (!open) return null;

  const connectedCount = sessions.filter((s) => s.status === 'connected').length;
  const authorizingSession = sessions.find((s) => s.status === 'authorizing');
  const combinedError = localError || errorMessage;

  const findUsbSession = (dev: USBDevice) =>
    sessions.find(
      (s) =>
        s.transport === 'usb' &&
        s.usbDevice &&
        s.usbDevice.vendorId === dev.vendorId &&
        s.usbDevice.productId === dev.productId &&
        s.usbDevice.serialNumber === dev.serialNumber
    );

  const findWirelessSession = (host: string, port: number) =>
    sessions.find(
      (s) =>
        s.transport === 'wireless' &&
        s.wirelessTarget?.host === host &&
        s.wirelessTarget?.port === port
    );

  const handleSwitchMode = (nextMode: ConnectionTransport) => {
    setMode(nextMode);
    setLocalError(null);
    onClearError();
  };

  const handleIpChange = (val: string) => {
    setLocalError(null);
    setTcpIpNote(null);
    const inline = extractInlineHostPort(val);
    if (inline) {
      setIpInput(inline.host);
      setPortInput(inline.port);
      return;
    }
    setIpInput(val);
  };

  const usbSystemSession = sessions.find(
    (s) => s.transport === 'usb' && s.mode === 'system' && s.status === 'connected'
  );

  const handleEnableTcpIp = async () => {
    if (!usbSystemSession || !onEnableTcpIpFromUsb) return;
    setLocalError(null);
    setTcpIpNote(null);
    setTcpIpBusy(true);
    try {
      const detectedIp = await onEnableTcpIpFromUsb(usbSystemSession.id);
      setPortInput('5555');
      if (detectedIp && detectedIp !== '—') {
        setIpInput(detectedIp);
        setTcpIpNote(`Modalità TCP/IP attiva su ${detectedIp}:5555. Ora puoi scollegare il cavo USB.`);
      } else {
        setTcpIpNote('Modalità TCP/IP attivata sulla porta 5555. Inserisci l’IP Wi-Fi del telefono.');
      }
    } catch (err) {
      setLocalError(
        err instanceof Error ? err.message : 'Impossibile attivare la modalità TCP/IP via USB.'
      );
    } finally {
      setTcpIpBusy(false);
    }
  };

  const handleWirelessSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    onClearError();
    try {
      const { host, port } = parseHostAndPortInput(ipInput, portInput);
      await onConnectWireless(host, port);
    } catch (err) {
      setLocalError(
        err instanceof Error ? err.message : 'Inserisci un indirizzo IP e una porta validi.'
      );
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="connect-modal-title"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-xl rounded-xl border border-slate-800 bg-[#111720] shadow-2xl">
        {/* Header */}
        <div className="flex items-start justify-between gap-4 border-b border-slate-800/80 px-6 py-5">
          <div>
            <h2 id="connect-modal-title" className="text-lg font-semibold text-slate-100">
              Connetti dispositivi ADB
            </h2>
            <p className="mt-1 text-sm text-slate-400">
              Rilevamento automatico per Android, Recovery, Sideload e Fastboot/Fastbootd (USB o wireless).
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Chiudi finestra"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-slate-800 hover:text-slate-100 focus-visible:outline-2 focus-visible:outline-emerald-500"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-5 px-6 py-5">
          {/* Segmented transport switcher */}
          <div
            className="grid grid-cols-2 gap-1 rounded-lg border border-slate-800/80 bg-[#0D1219] p-1"
            role="tablist"
            aria-label="Modalità di connessione"
          >
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'usb'}
              onClick={() => handleSwitchMode('usb')}
              className={`inline-flex h-9 items-center justify-center gap-2 rounded-md text-xs font-semibold transition-colors whitespace-nowrap ${
                mode === 'usb'
                  ? 'bg-slate-800 text-slate-100'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Usb className="h-3.5 w-3.5" />
              USB (WebUSB)
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'wireless'}
              onClick={() => handleSwitchMode('wireless')}
              className={`inline-flex h-9 items-center justify-center gap-2 rounded-md text-xs font-semibold transition-colors whitespace-nowrap ${
                mode === 'wireless'
                  ? 'bg-slate-800 text-slate-100'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Wifi className="h-3.5 w-3.5" />
              Wireless (IP:Porta)
            </button>
          </div>

          {/* Authorizing banner */}
          {authorizingSession && (
            <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-100">
              <div className="flex items-start gap-2.5">
                <Loader2 className="mt-0.5 h-4 w-4 shrink-0 animate-spin text-amber-400" />
                <div>
                  <p className="font-medium">Conferma su {authorizingSession.label}</p>
                  <p className="mt-1 text-amber-200/85">
                    {authorizingSession.statusDetail || statusDetail}
                  </p>
                </div>
              </div>
            </div>
          )}

          {/* Error banner */}
          {combinedError && (
            <div className="rounded-lg border border-red-500/30 bg-red-500/10 p-4 text-sm text-red-200">
              <div className="flex items-start gap-2.5">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
                <div className="space-y-1.5">
                  <p className="font-medium">Connessione non riuscita</p>
                  <p className="text-red-200/85">{combinedError}</p>
                  {mode === 'usb' &&
                    env.inIframe &&
                    /policy|disallowed|permission/i.test(combinedError) && (
                      <a
                        href={typeof window !== 'undefined' ? window.location.href : '#'}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1.5 pt-1 text-xs font-medium text-red-100 underline underline-offset-4 hover:text-white"
                      >
                        Apri la pagina in una nuova scheda
                        <ExternalLink className="h-3.5 w-3.5" />
                      </a>
                    )}
                </div>
              </div>
            </div>
          )}

          {/* Summary row */}
          <div className="text-xs text-slate-400">
            Sessioni attive:{' '}
            <span className="font-mono font-medium tabular-nums text-slate-200">
              {connectedCount}
            </span>
            {connecting && (
              <>
                <span className="mx-1.5 text-slate-600">·</span>
                <span className="text-amber-300">{statusDetail || 'Connessione in corso…'}</span>
              </>
            )}
          </div>

          {mode === 'usb' ? (
            <div className="space-y-4">
              {!env.supported && (
                <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-200">
                  <div className="flex items-start gap-2.5">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                    <div>
                      <p className="font-medium">WebUSB non supportato in questo browser</p>
                      <p className="mt-1 text-amber-200/80">
                        Usa Google Chrome, Microsoft Edge, Brave o Opera, oppure passa alla scheda{' '}
                        <strong className="font-semibold">Wireless (IP:Porta)</strong>.
                      </p>
                    </div>
                  </div>
                </div>
              )}

              {env.supported && !env.isSecureContext && (
                <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-200">
                  <div className="flex items-start gap-2.5">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                    <div>
                      <p className="font-medium">Contesto non sicuro (HTTP)</p>
                      <p className="mt-1 text-amber-200/80">
                        WebUSB richiede HTTPS oppure localhost per accedere ai dispositivi collegati.
                      </p>
                    </div>
                  </div>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-xs font-medium text-slate-400">
                  Dispositivi USB autorizzati ({pairedDevices.length})
                </h3>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void onRefreshDevices()}
                    disabled={!env.supported || connecting}
                    className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-700 px-3 text-xs font-medium text-slate-200 transition-colors hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-45 whitespace-nowrap shrink-0"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    Aggiorna
                  </button>
                  <button
                    type="button"
                    onClick={() => void onRequestNewDevice()}
                    disabled={!env.supported || !env.isSecureContext || connecting}
                    className="inline-flex h-9 items-center gap-2 rounded-lg bg-emerald-600 px-3.5 text-xs font-semibold text-white transition-colors hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-45 focus-visible:outline-2 focus-visible:outline-emerald-400 whitespace-nowrap shrink-0"
                  >
                    {connecting ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Plus className="h-3.5 w-3.5" />
                    )}
                    Aggiungi dispositivo USB
                  </button>
                </div>
              </div>

              {pairedDevices.length === 0 ? (
                <div className="rounded-lg border border-dashed border-slate-800 bg-[#0D1219] px-5 py-7 text-center">
                  <Smartphone className="mx-auto h-6 w-6 text-slate-600" />
                  <p className="mt-2.5 text-sm font-medium text-slate-300">
                    Nessun dispositivo USB autorizzato
                  </p>
                  <p className="mx-auto mt-1 max-w-sm text-xs leading-relaxed text-slate-500">
                    Collega il dispositivo via USB in modalità Sistema (Debug USB), Recovery,
                    Sideload o Fastboot/Bootloader e premi &ldquo;Aggiungi dispositivo USB&rdquo;.
                  </p>
                </div>
              ) : (
                <ul className="divide-y divide-slate-800/80 overflow-hidden rounded-lg border border-slate-800 bg-[#0D1219]">
                  {pairedDevices.map((dev) => {
                    const session = findUsbSession(dev);
                    const isConnected = session?.status === 'connected';
                    const isBusyDev =
                      session?.status === 'connecting' || session?.status === 'authorizing';
                    const key = `${dev.vendorId}:${dev.productId}:${dev.serialNumber || ''}`;
                    const vid = dev.vendorId.toString(16).padStart(4, '0').toUpperCase();
                    const pid = dev.productId.toString(16).padStart(4, '0').toUpperCase();

                    const usbProto = detectUsbDeviceMode(dev);
                    const protoLabel =
                      session?.mode === 'fastbootd'
                        ? 'Fastbootd'
                        : session?.mode === 'fastboot' || usbProto === 'fastboot'
                          ? 'Fastboot'
                          : session?.mode === 'sideload'
                            ? 'Sideload'
                            : session?.mode === 'recovery'
                              ? 'Recovery'
                              : 'ADB';

                    return (
                      <li
                        key={key}
                        className="flex items-center justify-between gap-3 px-4 py-3 transition-colors hover:bg-slate-800/40"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span className="truncate text-sm font-medium text-slate-100">
                              {formatUsbDeviceLabel(dev)}
                            </span>
                            {isConnected && (
                              <CheckCircle2
                                className="h-3.5 w-3.5 shrink-0 text-emerald-400"
                                aria-label="Connesso"
                              />
                            )}
                          </div>
                          <p className="mt-0.5 truncate font-mono text-xs tabular-nums text-slate-500">
                            {dev.serialNumber || 'Seriale non disponibile'}
                            <span className="mx-1.5 text-slate-700">·</span>
                            {protoLabel}
                            <span className="mx-1.5 text-slate-700">·</span>
                            USB {vid}:{pid}
                            <span className="mx-1.5 text-slate-700">·</span>
                            {isConnected ? 'Shell attiva' : isBusyDev ? 'In connessione' : 'Pronto'}
                          </p>
                        </div>

                        <div className="flex shrink-0 items-center gap-1.5">
                          {isConnected && session ? (
                            <>
                              <button
                                type="button"
                                onClick={() => onOpenSessionShell(session.id)}
                                className="inline-flex h-8 items-center rounded-md bg-emerald-600 px-2.5 text-xs font-semibold text-white hover:bg-emerald-500 whitespace-nowrap"
                              >
                                Apri shell
                              </button>
                              <button
                                type="button"
                                onClick={() => void onDisconnectSession(session.id)}
                                className="inline-flex h-8 items-center rounded-md border border-slate-700 px-2.5 text-xs font-medium text-slate-200 hover:border-red-500/40 hover:bg-red-500/10 hover:text-red-200 whitespace-nowrap"
                              >
                                Disconnetti
                              </button>
                            </>
                          ) : (
                            <>
                              <button
                                type="button"
                                onClick={() => void onSelectDevice(dev)}
                                disabled={connecting}
                                className="inline-flex h-8 items-center rounded-md bg-slate-800 px-3 text-xs font-medium text-slate-100 transition-colors hover:bg-emerald-600 hover:text-white disabled:opacity-45 whitespace-nowrap"
                              >
                                Connetti
                              </button>
                              <button
                                type="button"
                                onClick={() => void onForgetDevice(dev)}
                                title="Rimuovi autorizzazione browser"
                                aria-label={`Rimuovi ${formatUsbDeviceLabel(dev)}`}
                                className="flex h-8 w-8 items-center justify-center rounded-md text-slate-500 transition-colors hover:bg-slate-800 hover:text-red-300"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </>
                          )}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          ) : (
            <div className="space-y-4">
              {bridgeStatus?.likelyRemoteCloud && (
                <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3.5 text-xs leading-relaxed text-amber-100">
                  <div className="flex items-start gap-2.5">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                    <div>
                      <p className="font-medium">App in esecuzione su server cloud remoto</p>
                      <p className="mt-1 text-amber-200/85">
                        Il bridge wireless remoto non può raggiungere gli IP privati della tua rete
                        Wi-Fi (<code className="font-mono">192.168.x.x</code>,{' '}
                        <code className="font-mono">10.x.x.x</code>). Per usare ADB wireless avvia
                        l&apos;app in locale sul tuo PC (<code className="font-mono">npm run dev</code>
                        ), oppure collegati via <strong className="font-medium">USB (WebUSB)</strong>.
                      </p>
                    </div>
                  </div>
                </div>
              )}

              {usbSystemSession && onEnableTcpIpFromUsb && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800 bg-[#0D1219] px-3.5 py-2.5">
                  <div className="min-w-0">
                    <p className="truncate text-xs font-medium text-slate-200">
                      Dispositivo USB collegato: {usbSystemSession.label}
                    </p>
                    <p className="text-[11px] text-slate-500">
                      Abilita la porta TCP/IP 5555 sul telefono con un clic.
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={tcpIpBusy || connecting}
                    onClick={() => void handleEnableTcpIp()}
                    className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md border border-slate-700 px-3 text-xs font-medium text-slate-200 transition-colors hover:bg-slate-800 disabled:opacity-45 whitespace-nowrap"
                  >
                    {tcpIpBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Usb className="h-3.5 w-3.5" />}
                    Attiva TCP/IP 5555
                  </button>
                </div>
              )}

              {tcpIpNote && (
                <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 text-xs text-emerald-200">
                  {tcpIpNote}
                </div>
              )}

              <form onSubmit={(e) => void handleWirelessSubmit(e)} className="space-y-3">
                <div className="grid grid-cols-[1fr_112px] gap-2.5">
                  <div>
                    <label
                      htmlFor="wireless-ip-input"
                      className="mb-1.5 block text-xs font-medium text-slate-300"
                    >
                      Indirizzo IP
                    </label>
                    <input
                      id="wireless-ip-input"
                      type="text"
                      value={ipInput}
                      onChange={(e) => handleIpChange(e.target.value)}
                      placeholder="192.168.1.42"
                      autoComplete="off"
                      spellCheck={false}
                      disabled={connecting}
                      className="h-10 w-full rounded-lg border border-slate-700 bg-[#0D1219] px-3 font-mono text-sm text-slate-100 placeholder:text-slate-600 focus:border-emerald-500 focus:outline-none disabled:opacity-50"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="wireless-port-input"
                      className="mb-1.5 block text-xs font-medium text-slate-300"
                    >
                      Porta
                    </label>
                    <input
                      id="wireless-port-input"
                      type="text"
                      inputMode="numeric"
                      value={portInput}
                      onChange={(e) => {
                        setLocalError(null);
                        setPortInput(e.target.value.replace(/\D/g, '').slice(0, 5));
                      }}
                      placeholder="5555"
                      autoComplete="off"
                      disabled={connecting}
                      className="h-10 w-full rounded-lg border border-slate-700 bg-[#0D1219] px-3 font-mono text-sm tabular-nums text-slate-100 placeholder:text-slate-600 focus:border-emerald-500 focus:outline-none disabled:opacity-50"
                    />
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <p className="text-[11px] text-slate-500">
                    Puoi incollare anche <code className="font-mono text-slate-400">IP:porta</code>{' '}
                    nel primo campo.
                  </p>
                  <button
                    type="submit"
                    disabled={connecting || !ipInput.trim()}
                    className="inline-flex h-10 items-center gap-2 rounded-lg bg-emerald-600 px-4 text-xs font-semibold text-white transition-colors hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-45 focus-visible:outline-2 focus-visible:outline-emerald-400 whitespace-nowrap"
                  >
                    {connecting ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Wifi className="h-3.5 w-3.5" />
                    )}
                    Aggiungi wireless
                  </button>
                </div>
              </form>

              {savedWirelessTargets.length > 0 && (
                <div>
                  <h3 className="mb-2 text-xs font-medium text-slate-400">
                    Connessioni recenti ({savedWirelessTargets.length})
                  </h3>
                  <ul className="divide-y divide-slate-800/80 overflow-hidden rounded-lg border border-slate-800 bg-[#0D1219]">
                    {savedWirelessTargets.map((target) => {
                      const key = `${target.host}:${target.port}`;
                      const session = findWirelessSession(target.host, target.port);
                      const isThisConnected = session?.status === 'connected';

                      return (
                        <li
                          key={key}
                          className="flex items-center justify-between gap-3 px-4 py-2.5 transition-colors hover:bg-slate-800/40"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2">
                              <span className="truncate font-mono text-xs font-medium tabular-nums text-slate-100">
                                {target.host}:{target.port}
                              </span>
                              {isThisConnected && (
                                <CheckCircle2
                                  className="h-3.5 w-3.5 shrink-0 text-emerald-400"
                                  aria-label="Connesso"
                                />
                              )}
                            </div>
                            {target.label && (
                              <p className="truncate text-[11px] text-slate-500">{target.label}</p>
                            )}
                          </div>
                          <div className="flex shrink-0 items-center gap-1.5">
                            {isThisConnected && session ? (
                              <>
                                <button
                                  type="button"
                                  onClick={() => onOpenSessionShell(session.id)}
                                  className="inline-flex h-8 items-center rounded-md bg-emerald-600 px-2.5 text-xs font-semibold text-white hover:bg-emerald-500 whitespace-nowrap"
                                >
                                  Apri shell
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void onDisconnectSession(session.id)}
                                  className="inline-flex h-8 items-center rounded-md border border-slate-700 px-2.5 text-xs font-medium text-slate-200 hover:border-red-500/40 hover:bg-red-500/10 hover:text-red-200 whitespace-nowrap"
                                >
                                  Disconnetti
                                </button>
                              </>
                            ) : (
                              <>
                                <button
                                  type="button"
                                  disabled={connecting}
                                  onClick={() => {
                                    setIpInput(target.host);
                                    setPortInput(String(target.port));
                                    void onConnectWireless(target.host, target.port);
                                  }}
                                  className="inline-flex h-8 items-center rounded-md bg-slate-800 px-2.5 text-xs font-medium text-slate-100 hover:bg-emerald-600 hover:text-white disabled:opacity-45 whitespace-nowrap"
                                >
                                  Connetti
                                </button>
                                <button
                                  type="button"
                                  onClick={() => onRemoveWirelessTarget(target.host, target.port)}
                                  aria-label={`Rimuovi ${key}`}
                                  className="flex h-8 w-8 items-center justify-center rounded-md text-slate-500 hover:bg-slate-800 hover:text-red-300"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              </>
                            )}
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}

              <div className="rounded-lg border border-slate-800 bg-[#0D1219] p-3.5 text-xs leading-relaxed text-slate-400">
                Questa console supporta <strong className="font-medium text-slate-200">ADB TCP/IP classico (porta 5555)</strong>:{' '}
                collega prima il telefono via USB e abilitala con{' '}
                <code className="font-mono text-emerald-300">adb tcpip 5555</code>. Su{' '}
                <strong className="font-medium text-slate-200">Android 11+</strong> la porta casuale
                di <em>Debug wireless</em> usa TLS (<code className="font-mono text-slate-300">adb pair</code>)
                e richiede prima l&apos;attivazione della porta 5555.
              </div>
            </div>
          )}

          {/* Local RSA Key row */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-800/80 pt-4 text-xs text-slate-500">
            <div className="flex min-w-0 items-center gap-2">
              <KeyRound className="h-3.5 w-3.5 shrink-0 text-slate-500" />
              <span className="shrink-0">Chiave RSA locale:</span>
              <span className="truncate font-mono tabular-nums text-slate-400">
                {keyFingerprint || 'Generazione…'}
              </span>
            </div>
            <button
              type="button"
              onClick={() => void onResetKey()}
              disabled={connecting}
              className="text-xs text-slate-400 underline underline-offset-4 transition-colors hover:text-slate-200 disabled:opacity-45 whitespace-nowrap shrink-0"
            >
              Rigenera chiave
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
