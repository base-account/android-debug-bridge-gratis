import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Loader2,
  Menu,
  Play,
  Smartphone,
  Unplug,
  Usb,
  Wifi,
  X,
} from 'lucide-react';
import { getAdbKeyPair, resetAdbKeyPair } from './adb/crypto';
import { WebUsbFastbootClient } from './adb/fastboot';
import {
  ANDROID_USB_FILTERS,
  checkWebUsbEnvironment,
  detectUsbDeviceMode,
  formatUsbDeviceLabel,
  parseAdbBannerMode,
  WebUsbAdbClient,
  type AdbStreamHandle,
} from './adb/protocol';
import {
  checkRootAccess,
  convertSystemAppToUserApp,
  fetchSystemApps,
  setSystemAppDisabled,
} from './adb/rootManager';
import {
  extractInlineHostPort,
  parseHostAndPortInput,
  WirelessAdbClient,
} from './adb/wireless';
import { CommandsView } from './components/CommandsView';
import { ConnectModal } from './components/ConnectModal';
import { DeviceView } from './components/DeviceView';
import { GuideView } from './components/GuideView';
import { InstallAppButton } from './components/InstallAppButton';
import { OfflineIndicator } from './components/OfflineIndicator';
import { SystemAppsView } from './components/SystemAppsView';
import { TerminalView } from './components/TerminalView';
import { QUICK_SIDEBAR_COMMANDS } from './data/commands';
import type {
  AdbClientLike,
  ConnectionTransport,
  DeviceMode,
  DeviceSession,
  RootStatus,
  SavedWirelessTarget,
  TerminalEntry,
  TerminalEntryKind,
  WorkspaceTab,
} from './types/adb';

const HISTORY_STORAGE_KEY = 'adb_console_history_v1';
const WIRELESS_STORAGE_KEY = 'adb_console_wireless_targets_v1';
const MAX_TERMINAL_ENTRIES = 1500;
const MAX_HISTORY_ENTRIES = 100;
const MAX_SAVED_WIRELESS = 8;

interface SessionRuntime {
  adbClient?: AdbClientLike;
  fastbootClient?: WebUsbFastbootClient;
  activeStreamAbort: (() => Promise<void>) | null;
  interactiveShell: AdbStreamHandle | null;
  streamingEntryId: string | null;
}

let entryCounter = 1;
function makeId(): string {
  entryCounter += 1;
  return `t-${Date.now()}-${entryCounter}`;
}

function makeUsbSessionId(device: USBDevice): string {
  const proto = detectUsbDeviceMode(device);
  return `usb:${proto}:${device.vendorId}:${device.productId}:${device.serialNumber || ''}`;
}

function makeWirelessSessionId(host: string, port: number): string {
  return `wireless:${host}:${port}`;
}

function modeShortLabel(mode: DeviceMode): string {
  if (mode === 'fastbootd') return 'Fastbootd';
  if (mode === 'fastboot') return 'Fastboot';
  if (mode === 'sideload') return 'Sideload';
  if (mode === 'recovery') return 'Recovery';
  return 'ADB';
}

function loadHistory(): string[] {
  try {
    const raw = localStorage.getItem(HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.filter((x): x is string => typeof x === 'string').slice(-MAX_HISTORY_ENTRIES);
    }
    return [];
  } catch {
    return [];
  }
}

function saveHistory(items: string[]): void {
  try {
    localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(items.slice(-MAX_HISTORY_ENTRIES)));
  } catch {
    // Ignore storage quota errors
  }
}

function loadSavedWireless(): SavedWirelessTarget[] {
  try {
    const raw = localStorage.getItem(WIRELESS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed
        .filter(
          (x): x is SavedWirelessTarget =>
            x && typeof x.host === 'string' && typeof x.port === 'number'
        )
        .slice(0, MAX_SAVED_WIRELESS);
    }
    return [];
  } catch {
    return [];
  }
}

function saveWirelessTargets(items: SavedWirelessTarget[]): void {
  try {
    localStorage.setItem(WIRELESS_STORAGE_KEY, JSON.stringify(items.slice(0, MAX_SAVED_WIRELESS)));
  } catch {
    // Ignore storage quota errors
  }
}

function stripOuterQuotes(cmd: string): string {
  const t = cmd.trim();
  if (
    t.length >= 2 &&
    ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'")))
  ) {
    return t.slice(1, -1);
  }
  return t;
}

function extractReadableError(err: unknown): string {
  if (err instanceof DOMException) {
    if (err.name === 'NotFoundError') {
      return 'Nessun dispositivo selezionato.';
    }
    if (err.name === 'SecurityError') {
      return 'Accesso WebUSB bloccato dalle policy di sicurezza del browser o del frame (Permissions Policy). Prova ad aprire la pagina in una nuova scheda.';
    }
    if (err.name === 'NetworkError') {
      return 'Dispositivo USB occupato o disconnesso. Chiudi eventuali processi "adb" o "fastboot" sul computer e riprova.';
    }
    return err.message || err.name;
  }
  if (err instanceof Error) return err.message;
  return 'Errore sconosciuto durante la connessione.';
}

const DEFAULT_ROOT_STATUS: RootStatus = {
  checked: false,
  hasRoot: false,
  identity: '',
  hasMagisk: false,
  detail: '',
};

const NAV_ITEMS: Array<{ id: WorkspaceTab; label: string }> = [
  { id: 'terminal', label: 'Terminale' },
  { id: 'commands', label: 'Comandi rapidi' },
  { id: 'device', label: 'Dispositivo' },
  { id: 'system-apps', label: 'App sistema' },
  { id: 'guide', label: 'Guida USB' },
];

function appendToEntryList(
  prev: TerminalEntry[],
  kind: TerminalEntryKind,
  text: string,
  streaming = false
): TerminalEntry[] {
  const entry: TerminalEntry = { id: makeId(), kind, text, timestamp: Date.now(), streaming };
  const next = [...prev, entry];
  return next.length > MAX_TERMINAL_ENTRIES
    ? next.slice(next.length - MAX_TERMINAL_ENTRIES)
    : next;
}

function appendChunkToEntryList(
  prev: TerminalEntry[],
  chunk: string,
  getTargetId: () => string | null,
  setTargetId: (id: string | null) => void
): TerminalEntry[] {
  const cleaned = chunk.replace(/\r\n/g, '\n').replace(/\r/g, '');
  if (!cleaned) return prev;

  const targetId = getTargetId();
  if (targetId && prev.length > 0 && prev[prev.length - 1].id === targetId) {
    const last = prev[prev.length - 1];
    const merged = last.text + cleaned;
    if (merged.length > 8000) {
      const lines = merged.split('\n');
      const tail = lines.pop() ?? '';
      const completedId = makeId();
      const newId = makeId();
      setTargetId(newId);
      const next = [
        ...prev.slice(0, -1),
        { ...last, id: completedId, text: lines.join('\n'), streaming: false },
        {
          id: newId,
          kind: 'stdout' as const,
          text: tail,
          timestamp: Date.now(),
          streaming: true,
        },
      ];
      return next.length > MAX_TERMINAL_ENTRIES
        ? next.slice(next.length - MAX_TERMINAL_ENTRIES)
        : next;
    }
    return [...prev.slice(0, -1), { ...last, text: merged }];
  }

  const newId = makeId();
  setTargetId(newId);
  const next = [
    ...prev,
    {
      id: newId,
      kind: 'stdout' as const,
      text: cleaned,
      timestamp: Date.now(),
      streaming: true,
    },
  ];
  return next.length > MAX_TERMINAL_ENTRIES
    ? next.slice(next.length - MAX_TERMINAL_ENTRIES)
    : next;
}

export default function App() {
  const env = useMemo(() => checkWebUsbEnvironment(), []);
  const runtimesRef = useRef<Map<string, SessionRuntime>>(new Map());
  const sessionsRef = useRef<DeviceSession[]>([]);

  const [activeTab, setActiveTab] = useState<WorkspaceTab>('terminal');
  const [connectModalOpen, setConnectModalOpen] = useState(false);
  const [connectModalMode, setConnectModalMode] = useState<ConnectionTransport>('usb');
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [splitView, setSplitView] = useState(false);

  const [pairedDevices, setPairedDevices] = useState<USBDevice[]>([]);
  const [sessions, setSessions] = useState<DeviceSession[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [savedWirelessTargets, setSavedWirelessTargets] = useState<SavedWirelessTarget[]>(() =>
    loadSavedWireless()
  );

  const [localEntries, setLocalEntries] = useState<TerminalEntry[]>([]);
  const [localInputValue, setLocalInputValue] = useState('');

  const [sidebarIp, setSidebarIp] = useState('');
  const [sidebarPort, setSidebarPort] = useState('5555');
  const [sidebarWirelessError, setSidebarWirelessError] = useState<string | null>(null);

  const [connecting, setConnecting] = useState(false);
  const [statusDetail, setStatusDetail] = useState('');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [keyFingerprint, setKeyFingerprint] = useState('');
  const [commandHistory, setCommandHistory] = useState<string[]>(() => loadHistory());

  useEffect(() => {
    sessionsRef.current = sessions;
  }, [sessions]);

  const activeSession = useMemo(
    () => sessions.find((s) => s.id === activeSessionId) || sessions[0] || null,
    [sessions, activeSessionId]
  );

  const updateSession = useCallback(
    (sessionId: string, updater: (prev: DeviceSession) => DeviceSession) => {
      setSessions((prev) => prev.map((s) => (s.id === sessionId ? updater(s) : s)));
    },
    []
  );

  const appendSessionEntry = useCallback(
    (sessionId: string, kind: TerminalEntryKind, text: string, streaming = false) => {
      updateSession(sessionId, (s) => ({
        ...s,
        entries: appendToEntryList(s.entries, kind, text, streaming),
      }));
    },
    [updateSession]
  );

  const appendLocalEntry = useCallback((kind: TerminalEntryKind, text: string) => {
    setLocalEntries((prev) => appendToEntryList(prev, kind, text));
  }, []);

  const appendSessionStreamChunk = useCallback(
    (sessionId: string, chunk: string) => {
      const runtime = runtimesRef.current.get(sessionId);
      if (!runtime) return;
      updateSession(sessionId, (s) => ({
        ...s,
        entries: appendChunkToEntryList(
          s.entries,
          chunk,
          () => runtime.streamingEntryId,
          (id) => {
            runtime.streamingEntryId = id;
          }
        ),
      }));
    },
    [updateSession]
  );

  const pushHistory = useCallback((cmd: string) => {
    setCommandHistory((prev) => {
      const deduped = prev[prev.length - 1] === cmd ? prev : [...prev, cmd];
      const next = deduped.slice(-MAX_HISTORY_ENTRIES);
      saveHistory(next);
      return next;
    });
  }, []);

  const rememberWirelessTarget = useCallback((host: string, port: number, label?: string) => {
    setSavedWirelessTargets((prev) => {
      const filtered = prev.filter((item) => !(item.host === host && item.port === port));
      const next: SavedWirelessTarget[] = [
        { host, port, label, lastConnected: Date.now() },
        ...filtered,
      ].slice(0, MAX_SAVED_WIRELESS);
      saveWirelessTargets(next);
      return next;
    });
  }, []);

  const removeWirelessTarget = useCallback((host: string, port: number) => {
    setSavedWirelessTargets((prev) => {
      const next = prev.filter((item) => !(item.host === host && item.port === port));
      saveWirelessTargets(next);
      return next;
    });
  }, []);

  const refreshDevices = useCallback(async () => {
    if (!env.supported || !navigator.usb) return;
    try {
      const list = await navigator.usb.getDevices();
      setPairedDevices(list);
    } catch {
      // Permissions policy may block getDevices in restricted contexts
    }
  }, [env.supported]);

  useEffect(() => {
    void refreshDevices();
    void getAdbKeyPair()
      .then((kp) => setKeyFingerprint(kp.fingerprint))
      .catch(() => setKeyFingerprint('Non disponibile'));
  }, [refreshDevices]);

  const removeSessionState = useCallback((sessionId: string) => {
    runtimesRef.current.delete(sessionId);
    setSessions((prev) => {
      const next = prev.filter((s) => s.id !== sessionId);
      setActiveSessionId((curr) => (curr === sessionId ? next[0]?.id || null : curr));
      if (next.length < 2) setSplitView(false);
      return next;
    });
  }, []);

  const disconnectSession = useCallback(
    async (sessionId: string) => {
      const runtime = runtimesRef.current.get(sessionId);
      if (runtime) {
        if (runtime.interactiveShell) {
          await runtime.interactiveShell.close().catch(() => {});
          runtime.interactiveShell = null;
        }
        if (runtime.activeStreamAbort) {
          await runtime.activeStreamAbort().catch(() => {});
          runtime.activeStreamAbort = null;
        }
        runtime.streamingEntryId = null;
        if (runtime.adbClient) {
          await runtime.adbClient.disconnect().catch(() => {});
        }
        if (runtime.fastbootClient) {
          await runtime.fastbootClient.disconnect().catch(() => {});
        }
      }
      removeSessionState(sessionId);
    },
    [removeSessionState]
  );

  const disconnectAllSessions = useCallback(async () => {
    const ids = Array.from(runtimesRef.current.keys());
    for (const id of ids) {
      await disconnectSession(id);
    }
  }, [disconnectSession]);

  // Listen to real USB plug/unplug events
  useEffect(() => {
    if (!env.supported || !navigator.usb) return;
    const usb = navigator.usb;

    const handleConnect = () => {
      void refreshDevices();
    };

    const handleDisconnect = (ev: USBConnectionEvent) => {
      void refreshDevices();
      // Match any active session bound to this physical USB device
      for (const [id, rt] of runtimesRef.current.entries()) {
        const dev =
          rt.adbClient instanceof WebUsbAdbClient
            ? rt.adbClient.device
            : rt.fastbootClient?.device;
        if (
          dev &&
          dev.vendorId === ev.device.vendorId &&
          dev.productId === ev.device.productId &&
          dev.serialNumber === ev.device.serialNumber
        ) {
          removeSessionState(id);
          appendLocalEntry('info', `Dispositivo USB scollegato: ${formatUsbDeviceLabel(ev.device)}`);
        }
      }
    };

    usb.addEventListener('connect', handleConnect);
    usb.addEventListener('disconnect', handleDisconnect);
    return () => {
      usb.removeEventListener('connect', handleConnect);
      usb.removeEventListener('disconnect', handleDisconnect);
    };
  }, [env.supported, refreshDevices, removeSessionState, appendLocalEntry]);

  const connectUsbDevice = useCallback(
    async (device: USBDevice) => {
      setErrorMessage(null);
      setSidebarWirelessError(null);

      const detected = detectUsbDeviceMode(device);
      const sessionId = makeUsbSessionId(device);
      const existing = sessionsRef.current.find((s) => s.id === sessionId);
      if (existing && existing.status === 'connected') {
        setActiveSessionId(sessionId);
        setConnectModalOpen(false);
        setActiveTab('terminal');
        return;
      }

      const label = formatUsbDeviceLabel(device);
      setConnecting(true);

      // Fastboot / Fastbootd USB Adapter (0xFF / 0x42 / 0x03)
      if (detected === 'fastboot') {
        setStatusDetail(`Apertura connessione Fastboot a ${label}…`);
        const fbClient = new WebUsbFastbootClient(device);

        runtimesRef.current.set(sessionId, {
          fastbootClient: fbClient,
          activeStreamAbort: null,
          interactiveShell: null,
          streamingEntryId: null,
        });

        const initialSession: DeviceSession = {
          id: sessionId,
          transport: 'usb',
          mode: 'fastboot',
          usbDevice: device,
          serial: fbClient.serial,
          label,
          status: 'connecting',
          statusDetail: 'Connessione Fastboot in corso…',
          deviceInfo: null,
          fastbootInfo: null,
          loadingInfo: true,
          rootStatus: DEFAULT_ROOT_STATUS,
          checkingRoot: false,
          systemApps: [],
          loadingSystemApps: false,
          busySystemPkg: null,
          rootOpLogs: [],
          rootOpResult: null,
          entries: [],
          inputValue: '',
          isStreaming: false,
          interactiveShellActive: false,
        };

        setSessions((prev) => [...prev.filter((s) => s.id !== sessionId), initialSession]);
        setActiveSessionId(sessionId);

        try {
          await fbClient.connect();
          const info = await fbClient.fetchInfo();
          const resolvedMode: DeviceMode = info.isUserspace ? 'fastbootd' : 'fastboot';

          updateSession(sessionId, (s) => ({
            ...s,
            mode: resolvedMode,
            label: info.product || s.label,
            serial: info.serial || s.serial,
            status: 'connected',
            statusDetail: 'Connesso',
            fastbootInfo: info,
            loadingInfo: false,
          }));
          await refreshDevices();
          setConnectModalOpen(false);
          setActiveTab('terminal');
          appendSessionEntry(
            sessionId,
            'success',
            `Connesso in modalità ${resolvedMode === 'fastbootd' ? 'Fastbootd (userspace)' : 'Fastboot (bootloader)'} · ${info.product} (${info.serial})`
          );
          appendSessionEntry(
            sessionId,
            'info',
            'Digita "getvar all", "reboot", "reboot recovery", "reboot bootloader" oppure "help" per i comandi Fastboot.'
          );
        } catch (err) {
          const msg = extractReadableError(err);
          await device.close().catch(() => {});
          removeSessionState(sessionId);
          setErrorMessage(msg);
          appendLocalEntry('stderr', `Errore Fastboot (${label}): ${msg}`);
        } finally {
          setConnecting(false);
          setStatusDetail('');
        }
        return;
      }

      // Standard ADB / Recovery / Sideload USB Adapter (0xFF / 0x42 / 0x01)
      setStatusDetail(`Apertura connessione USB a ${label}…`);

      const client = new WebUsbAdbClient(device, {
        onStatus: (nextStatus, detail) => {
          if (detail) setStatusDetail(detail);
          updateSession(sessionId, (s) => ({
            ...s,
            status: nextStatus,
            statusDetail: detail || s.statusDetail,
            entries:
              nextStatus === 'authorizing' && detail
                ? appendToEntryList(s.entries, 'auth', detail)
                : s.entries,
          }));
        },
        onDisconnect: () => {
          removeSessionState(sessionId);
        },
      });

      runtimesRef.current.set(sessionId, {
        adbClient: client,
        activeStreamAbort: null,
        interactiveShell: null,
        streamingEntryId: null,
      });

      const initialSession: DeviceSession = {
        id: sessionId,
        transport: 'usb',
        mode: 'system',
        usbDevice: device,
        serial: client.serial,
        label,
        status: 'connecting',
        statusDetail: 'Apertura connessione USB…',
        deviceInfo: null,
        fastbootInfo: null,
        loadingInfo: false,
        rootStatus: DEFAULT_ROOT_STATUS,
        checkingRoot: false,
        systemApps: [],
        loadingSystemApps: false,
        busySystemPkg: null,
        rootOpLogs: [],
        rootOpResult: null,
        entries: [],
        inputValue: '',
        isStreaming: false,
        interactiveShellActive: false,
      };

      setSessions((prev) => [...prev.filter((s) => s.id !== sessionId), initialSession]);
      setActiveSessionId(sessionId);

      try {
        const result = await client.connect();
        const adbMode = parseAdbBannerMode(result.banner);
        setKeyFingerprint(result.fingerprint);
        await refreshDevices();
        setConnectModalOpen(false);
        setActiveTab('terminal');

        updateSession(sessionId, (s) => ({ ...s, mode: adbMode }));

        appendSessionEntry(
          sessionId,
          'success',
          `Connesso via USB (${modeShortLabel(adbMode)}) a ${label} (${client.serial})${result.banner ? ` · ${result.banner}` : ''}`
        );

        if (adbMode === 'sideload') {
          appendSessionEntry(
            sessionId,
            'info',
            'Dispositivo in modalità Recovery Sideload: la shell interattiva non è disponibile nella recovery stock. Usa "adb reboot" o "adb reboot bootloader" per uscire.'
          );
          updateSession(sessionId, (s) => ({
            ...s,
            deviceInfo: {
              serial: client.serial,
              manufacturer: device.manufacturerName || '—',
              model: device.productName || label,
              device: '—',
              androidVersion: 'Recovery (Sideload)',
              apiLevel: '—',
              buildId: '—',
              architecture: '—',
              batteryLevel: '—',
              batteryStatus: '—',
              screenResolution: '—',
              screenDensity: '—',
              storageData: '—',
              ipAddress: '—',
              banner: result.banner,
            },
          }));
        } else {
          updateSession(sessionId, (s) => ({ ...s, loadingInfo: true }));
          try {
            const info = await client.fetchDeviceInfo();
            updateSession(sessionId, (s) => ({
              ...s,
              label: info.model && info.model !== '—' ? info.model : s.label,
              deviceInfo: info,
              loadingInfo: false,
            }));
          } catch {
            updateSession(sessionId, (s) => ({
              ...s,
              loadingInfo: false,
              deviceInfo: {
                serial: client.serial,
                manufacturer: device.manufacturerName || '—',
                model: device.productName || label,
                device: '—',
                androidVersion: adbMode === 'recovery' ? 'Recovery' : '—',
                apiLevel: '—',
                buildId: '—',
                architecture: '—',
                batteryLevel: '—',
                batteryStatus: '—',
                screenResolution: '—',
                screenDensity: '—',
                storageData: '—',
                ipAddress: '—',
                banner: result.banner,
              },
            }));
          }
        }
      } catch (err) {
        const msg = extractReadableError(err);
        await device.close().catch(() => {});
        removeSessionState(sessionId);
        setErrorMessage(msg);
        appendLocalEntry('stderr', `Errore USB (${label}): ${msg}`);
      } finally {
        setConnecting(false);
        setStatusDetail('');
      }
    },
    [appendLocalEntry, appendSessionEntry, refreshDevices, removeSessionState, updateSession]
  );

  const connectWireless = useCallback(
    async (host: string, port: number) => {
      setErrorMessage(null);
      setSidebarWirelessError(null);

      const sessionId = makeWirelessSessionId(host, port);
      const existing = sessionsRef.current.find((s) => s.id === sessionId);
      if (existing && existing.status === 'connected') {
        setActiveSessionId(sessionId);
        setConnectModalOpen(false);
        setActiveTab('terminal');
        return;
      }

      const label = `${host}:${port}`;
      setConnecting(true);
      setStatusDetail(`Connessione wireless a ${label}…`);

      const client = new WirelessAdbClient(host, port, {
        onStatus: (nextStatus, detail) => {
          if (detail) setStatusDetail(detail);
          updateSession(sessionId, (s) => ({
            ...s,
            status: nextStatus,
            statusDetail: detail || s.statusDetail,
            entries:
              nextStatus === 'authorizing' && detail
                ? appendToEntryList(s.entries, 'auth', detail)
                : s.entries,
          }));
        },
        onDisconnect: () => {
          removeSessionState(sessionId);
        },
      });

      runtimesRef.current.set(sessionId, {
        adbClient: client,
        activeStreamAbort: null,
        interactiveShell: null,
        streamingEntryId: null,
      });

      const initialSession: DeviceSession = {
        id: sessionId,
        transport: 'wireless',
        mode: 'system',
        wirelessTarget: { host, port },
        serial: label,
        label: `Android (${host})`,
        status: 'connecting',
        statusDetail: `Connessione wireless a ${label}…`,
        deviceInfo: null,
        fastbootInfo: null,
        loadingInfo: false,
        rootStatus: DEFAULT_ROOT_STATUS,
        checkingRoot: false,
        systemApps: [],
        loadingSystemApps: false,
        busySystemPkg: null,
        rootOpLogs: [],
        rootOpResult: null,
        entries: [],
        inputValue: '',
        isStreaming: false,
        interactiveShellActive: false,
      };

      setSessions((prev) => [...prev.filter((s) => s.id !== sessionId), initialSession]);
      setActiveSessionId(sessionId);

      try {
        const result = await client.connect();
        const adbMode = parseAdbBannerMode(result.banner);
        setKeyFingerprint(result.fingerprint);
        setConnectModalOpen(false);
        setMobileSidebarOpen(false);
        setActiveTab('terminal');
        setSidebarIp('');
        setSidebarPort('5555');

        updateSession(sessionId, (s) => ({ ...s, mode: adbMode }));

        appendSessionEntry(
          sessionId,
          'success',
          `Connesso via wireless a ${label}${result.banner ? ` · ${result.banner}` : ''}`
        );

        let modelLabel: string | undefined;
        updateSession(sessionId, (s) => ({ ...s, loadingInfo: true }));
        try {
          const info = await client.fetchDeviceInfo();
          modelLabel = info.model && info.model !== '—' ? info.model : undefined;
          updateSession(sessionId, (s) => ({
            ...s,
            label: modelLabel || s.label,
            deviceInfo: info,
            loadingInfo: false,
          }));
        } catch {
          updateSession(sessionId, (s) => ({
            ...s,
            loadingInfo: false,
            deviceInfo: {
              serial: label,
              manufacturer: '—',
              model: client.label,
              device: '—',
              androidVersion: '—',
              apiLevel: '—',
              buildId: '—',
              architecture: '—',
              batteryLevel: '—',
              batteryStatus: '—',
              screenResolution: '—',
              screenDensity: '—',
              storageData: '—',
              ipAddress: host,
              banner: result.banner,
            },
          }));
        }

        rememberWirelessTarget(host, port, modelLabel);
      } catch (err) {
        const msg = extractReadableError(err);
        removeSessionState(sessionId);
        setErrorMessage(msg);
        setSidebarWirelessError(msg);
        appendLocalEntry('stderr', `Errore wireless (${label}): ${msg}`);
      } finally {
        setConnecting(false);
        setStatusDetail('');
      }
    },
    [
      appendLocalEntry,
      appendSessionEntry,
      rememberWirelessTarget,
      removeSessionState,
      updateSession,
    ]
  );

  const handleSidebarWirelessSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSidebarWirelessError(null);
    try {
      const { host, port } = parseHostAndPortInput(sidebarIp, sidebarPort);
      await connectWireless(host, port);
    } catch (err) {
      setSidebarWirelessError(
        err instanceof Error ? err.message : 'Indirizzo IP o porta non validi.'
      );
    }
  };

  const handleEnableTcpIpFromUsb = useCallback(
    async (sessionId: string): Promise<string | null> => {
      const runtime = runtimesRef.current.get(sessionId);
      const client = runtime?.adbClient;
      if (!client || client.transport !== 'usb' || !client.isConnected) {
        throw new Error('Collega prima un dispositivo Android via USB.');
      }
      const session = sessionsRef.current.find((s) => s.id === sessionId);
      const knownIp =
        session?.deviceInfo?.ipAddress && session.deviceInfo.ipAddress !== '—'
          ? session.deviceInfo.ipAddress
          : null;

      await new Promise<void>((resolve, reject) => {
        let settled = false;
        const timer = window.setTimeout(() => {
          if (settled) return;
          settled = true;
          resolve();
        }, 2500);
        client
          .openStream('tcpip:5555', {
            onOpen: () => {
              if (settled) return;
              settled = true;
              window.clearTimeout(timer);
              resolve();
            },
            onClose: () => {
              if (settled) return;
              settled = true;
              window.clearTimeout(timer);
              resolve();
            },
          })
          .catch((err) => {
            if (settled) return;
            settled = true;
            window.clearTimeout(timer);
            reject(err);
          });
      });

      appendSessionEntry(
        sessionId,
        'success',
        `Modalità ADB TCP/IP attivata sulla porta 5555${knownIp ? ` (${knownIp}:5555)` : ''}.`
      );
      return knownIp;
    },
    [appendSessionEntry]
  );

  const handleRequestNewDevice = useCallback(async () => {
    setErrorMessage(null);
    if (!env.supported || !navigator.usb) {
      setErrorMessage(
        'WebUSB non è disponibile in questo browser. Usa Google Chrome, Microsoft Edge, Brave o Opera, oppure passa alla scheda Wireless.'
      );
      return;
    }

    try {
      // Request both ADB/Recovery/Sideload (0x01) AND Fastboot/Fastbootd (0x03)
      const device = await navigator.usb.requestDevice({ filters: ANDROID_USB_FILTERS });
      await refreshDevices();
      await connectUsbDevice(device);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'NotFoundError') {
        return;
      }
      setErrorMessage(extractReadableError(err));
    }
  }, [env.supported, refreshDevices, connectUsbDevice]);

  const handleForgetDevice = useCallback(
    async (device: USBDevice) => {
      try {
        if (typeof device.forget === 'function') {
          await device.forget();
        }
        await refreshDevices();
      } catch {
        // Ignore if forget unsupported
      }
    },
    [refreshDevices]
  );

  const handleResetKey = useCallback(async () => {
    resetAdbKeyPair();
    const kp = await getAdbKeyPair();
    setKeyFingerprint(kp.fingerprint);
    if (activeSession) {
      appendSessionEntry(
        activeSession.id,
        'info',
        `Nuova chiave RSA locale generata (${kp.fingerprint}).`
      );
    } else {
      appendLocalEntry('info', `Nuova chiave RSA locale generata (${kp.fingerprint}).`);
    }
  }, [activeSession, appendLocalEntry, appendSessionEntry]);

  const closeSessionInteractiveShell = useCallback(
    async (sessionId: string) => {
      const runtime = runtimesRef.current.get(sessionId);
      if (runtime?.interactiveShell) {
        const handle = runtime.interactiveShell;
        runtime.interactiveShell = null;
        await handle.close().catch(() => {});
      }
      if (runtime) runtime.streamingEntryId = null;
      updateSession(sessionId, (s) => ({ ...s, interactiveShellActive: false }));
      appendSessionEntry(sessionId, 'info', 'Sessione shell interattiva chiusa.');
    },
    [appendSessionEntry, updateSession]
  );

  const openSessionInteractiveShell = useCallback(
    async (sessionId: string) => {
      const runtime = runtimesRef.current.get(sessionId);
      if (!runtime?.adbClient || !runtime.adbClient.isConnected) {
        appendSessionEntry(sessionId, 'stderr', 'Shell interattiva non disponibile in questa modalità.');
        return;
      }
      if (runtime.activeStreamAbort) {
        await runtime.activeStreamAbort().catch(() => {});
        runtime.activeStreamAbort = null;
        updateSession(sessionId, (s) => ({ ...s, isStreaming: false }));
      }
      try {
        runtime.streamingEntryId = null;
        const handle = await runtime.adbClient.openStream('shell:', {
          onData: (bytes) => {
            const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
            appendSessionStreamChunk(sessionId, text);
          },
          onClose: () => {
            const rt = runtimesRef.current.get(sessionId);
            if (rt) {
              rt.interactiveShell = null;
              rt.streamingEntryId = null;
            }
            updateSession(sessionId, (s) => ({ ...s, interactiveShellActive: false }));
          },
        });
        runtime.interactiveShell = handle;
        updateSession(sessionId, (s) => ({ ...s, interactiveShellActive: true }));
        appendSessionEntry(
          sessionId,
          'info',
          'Shell interattiva aperta. Digita "exit" o premi Stop per uscire.'
        );
      } catch (err) {
        appendSessionEntry(
          sessionId,
          'stderr',
          `Impossibile aprire la shell: ${extractReadableError(err)}`
        );
      }
    },
    [appendSessionEntry, appendSessionStreamChunk, updateSession]
  );

  const handleSessionToggleInteractive = useCallback(
    (sessionId: string) => {
      const session = sessionsRef.current.find((s) => s.id === sessionId);
      if (session?.interactiveShellActive) {
        void closeSessionInteractiveShell(sessionId);
      } else {
        void openSessionInteractiveShell(sessionId);
      }
    },
    [closeSessionInteractiveShell, openSessionInteractiveShell]
  );

  const handleSessionAbort = useCallback(
    (sessionId: string) => {
      const runtime = runtimesRef.current.get(sessionId);
      if (!runtime) return;
      if (runtime.interactiveShell) {
        void closeSessionInteractiveShell(sessionId);
        return;
      }
      if (runtime.activeStreamAbort) {
        const abort = runtime.activeStreamAbort;
        runtime.activeStreamAbort = null;
        void abort().finally(() => {
          runtime.streamingEntryId = null;
          updateSession(sessionId, (s) => ({ ...s, isStreaming: false }));
          appendSessionEntry(sessionId, 'info', '^C Comando interrotto.');
        });
      }
    },
    [appendSessionEntry, closeSessionInteractiveShell, updateSession]
  );

  const refreshSessionInfo = useCallback(
    async (sessionId: string) => {
      const runtime = runtimesRef.current.get(sessionId);
      if (!runtime) return;

      if (runtime.fastbootClient?.isConnected) {
        updateSession(sessionId, (s) => ({ ...s, loadingInfo: true }));
        try {
          const info = await runtime.fastbootClient.fetchInfo();
          updateSession(sessionId, (s) => ({
            ...s,
            mode: info.isUserspace ? 'fastbootd' : 'fastboot',
            label: info.product || s.label,
            fastbootInfo: info,
            loadingInfo: false,
          }));
        } catch {
          updateSession(sessionId, (s) => ({ ...s, loadingInfo: false }));
        }
        return;
      }

      if (!runtime.adbClient?.isConnected) return;
      updateSession(sessionId, (s) => ({ ...s, loadingInfo: true }));
      try {
        const info = await runtime.adbClient.fetchDeviceInfo();
        updateSession(sessionId, (s) => ({
          ...s,
          label: info.model && info.model !== '—' ? info.model : s.label,
          deviceInfo: info,
          loadingInfo: false,
        }));
      } catch {
        updateSession(sessionId, (s) => ({ ...s, loadingInfo: false }));
      }
    },
    [updateSession]
  );

  const checkSessionRoot = useCallback(
    async (sessionId: string) => {
      const runtime = runtimesRef.current.get(sessionId);
      if (!runtime?.adbClient?.isConnected) return;
      updateSession(sessionId, (s) => ({ ...s, checkingRoot: true }));
      try {
        const result = await checkRootAccess(runtime.adbClient);
        updateSession(sessionId, (s) => ({ ...s, rootStatus: result, checkingRoot: false }));
        appendSessionEntry(
          sessionId,
          result.hasRoot ? 'success' : 'stderr',
          result.hasRoot
            ? `Root verificato: ${result.identity}${result.hasMagisk ? ' · Magisk rilevato' : ''}`
            : `Root non disponibile: ${result.detail}`
        );
      } catch {
        updateSession(sessionId, (s) => ({ ...s, checkingRoot: false }));
      }
    },
    [appendSessionEntry, updateSession]
  );

  const refreshSessionSystemApps = useCallback(
    async (sessionId: string) => {
      const runtime = runtimesRef.current.get(sessionId);
      if (!runtime?.adbClient?.isConnected) return;
      updateSession(sessionId, (s) => ({ ...s, loadingSystemApps: true }));
      try {
        const apps = await fetchSystemApps(runtime.adbClient);
        updateSession(sessionId, (s) => ({ ...s, systemApps: apps, loadingSystemApps: false }));
      } catch (err) {
        updateSession(sessionId, (s) => ({
          ...s,
          loadingSystemApps: false,
          rootOpResult: {
            kind: 'error',
            text: `Impossibile leggere i pacchetti di sistema: ${extractReadableError(err)}`,
          },
        }));
      }
    },
    [updateSession]
  );

  const toggleSessionSystemAppDisabled = useCallback(
    async (sessionId: string, pkg: string, disable: boolean) => {
      const runtime = runtimesRef.current.get(sessionId);
      if (!runtime?.adbClient?.isConnected) return;
      updateSession(sessionId, (s) => ({
        ...s,
        busySystemPkg: pkg,
        rootOpLogs: [`Esecuzione: su -c 'pm ${disable ? 'disable' : 'enable'} ${pkg}'`],
        rootOpResult: null,
      }));
      appendSessionEntry(sessionId, 'command', `su -c 'pm ${disable ? 'disable' : 'enable'} ${pkg}'`);
      try {
        const out = await setSystemAppDisabled(runtime.adbClient, pkg, disable);
        updateSession(sessionId, (s) => ({
          ...s,
          rootOpLogs: [...s.rootOpLogs, out],
          rootOpResult: {
            kind: 'success',
            text: disable
              ? `"${pkg}" è stata disattivata con permessi di root.`
              : `"${pkg}" è stata riattivata con permessi di root.`,
          },
        }));
        appendSessionEntry(sessionId, 'success', out);
        await refreshSessionSystemApps(sessionId);
      } catch (err) {
        const msg = extractReadableError(err);
        updateSession(sessionId, (s) => ({
          ...s,
          rootOpLogs: [...s.rootOpLogs, `Errore: ${msg}`],
          rootOpResult: { kind: 'error', text: msg },
        }));
        appendSessionEntry(sessionId, 'stderr', `Errore: ${msg}`);
      } finally {
        updateSession(sessionId, (s) => ({ ...s, busySystemPkg: null }));
      }
    },
    [appendSessionEntry, refreshSessionSystemApps, updateSession]
  );

  const convertSessionSystemApp = useCallback(
    async (sessionId: string, pkg: string) => {
      const runtime = runtimesRef.current.get(sessionId);
      if (!runtime?.adbClient?.isConnected) return;
      updateSession(sessionId, (s) => ({
        ...s,
        busySystemPkg: pkg,
        rootOpLogs: [],
        rootOpResult: null,
      }));
      appendSessionEntry(sessionId, 'command', `adb root-convert ${pkg}`);
      try {
        const result = await convertSystemAppToUserApp(runtime.adbClient, pkg, (line) => {
          updateSession(sessionId, (s) => ({ ...s, rootOpLogs: [...s.rootOpLogs, line] }));
          appendSessionEntry(sessionId, 'info', line);
        });
        updateSession(sessionId, (s) => ({
          ...s,
          rootOpResult: {
            kind: result.success ? 'success' : 'warning',
            text: result.message,
            requiresReboot: result.requiresReboot,
          },
        }));
        appendSessionEntry(sessionId, result.success ? 'success' : 'auth', result.message);
        await refreshSessionSystemApps(sessionId);
      } catch (err) {
        const msg = extractReadableError(err);
        updateSession(sessionId, (s) => ({
          ...s,
          rootOpLogs: [...s.rootOpLogs, `Errore: ${msg}`],
          rootOpResult: { kind: 'error', text: msg },
        }));
        appendSessionEntry(sessionId, 'stderr', `Errore: ${msg}`);
      } finally {
        updateSession(sessionId, (s) => ({ ...s, busySystemPkg: null }));
      }
    },
    [appendSessionEntry, refreshSessionSystemApps, updateSession]
  );

  useEffect(() => {
    if (
      activeTab === 'system-apps' &&
      activeSession &&
      activeSession.status === 'connected' &&
      activeSession.mode === 'system' &&
      activeSession.systemApps.length === 0 &&
      !activeSession.loadingSystemApps
    ) {
      void refreshSessionSystemApps(activeSession.id);
    }
  }, [activeTab, activeSession, refreshSessionSystemApps]);

  const formatDevicesListOutput = useCallback(() => {
    const lines = ['List of devices attached'];
    const seen = new Set<string>();
    for (const s of sessionsRef.current) {
      seen.add(s.serial);
      const stateLabel = s.status === 'connected' ? modeShortLabel(s.mode).toLowerCase() : s.status;
      lines.push(
        `${s.serial}\t${stateLabel}\t[${s.transport === 'wireless' ? 'Wi-Fi' : 'USB'}] ${s.deviceInfo?.model || s.fastbootInfo?.product || s.label}`
      );
    }
    for (const dev of pairedDevices) {
      const serial = dev.serialNumber || `${dev.vendorId}:${dev.productId}`;
      if (seen.has(serial)) continue;
      const proto = detectUsbDeviceMode(dev);
      lines.push(`${serial}\toffline\t[${proto === 'fastboot' ? 'Fastboot' : 'USB'}] ${formatUsbDeviceLabel(dev)}`);
    }
    if (lines.length === 1) {
      lines.push('(nessun dispositivo connesso — premi "Connect" o usa adb connect <ip>:<porta>)');
    }
    return lines.join('\n');
  }, [pairedDevices]);

  const helpText = [
    'Comandi ADB supportati:',
    '  adb devices                Mostra tutti i dispositivi (Sistema, Recovery, Fastboot)',
    '  adb connect <ip>[:porta]   Aggiunge un dispositivo wireless con la propria shell',
    '  adb shell                  Apre una shell interattiva su questo dispositivo',
    '  adb shell <comando>        Esegue un comando shell su questo dispositivo',
    '  adb logcat                 Streaming logcat in tempo reale',
    '  adb reboot [modalità]      Riavvia (normale, bootloader, recovery, fastboot)',
    '  adb root-check             Verifica permessi root (su)',
    '  adb root-disable <pkg>     Disattiva app di sistema (solo con root)',
    '  adb root-enable <pkg>      Riattiva app di sistema (solo con root)',
    '  adb root-convert <pkg>     Converte app di sistema in app utente (solo con root)',
    '  adb disconnect [all]       Disconnette questo dispositivo (o tutti con "all")',
    '  clear                      Pulisce solo questa shell',
  ].join('\n');

  const fastbootHelpText = [
    'Comandi Fastboot supportati:',
    '  fastboot devices                Mostra i dispositivi collegati',
    '  fastboot getvar all             Legge tutte le variabili del bootloader',
    '  fastboot getvar <nome>          Legge una variabile (es. product, unlocked, current-slot)',
    '  fastboot reboot                 Riavvia nel sistema Android',
    '  fastboot reboot bootloader      Riavvia nel bootloader',
    '  fastboot reboot recovery        Riavvia in modalità recovery',
    '  fastboot reboot fastboot        Riavvia in fastbootd (userspace)',
    '  fastboot continue               Continua l’avvio normale',
    '  fastboot set_active <a|b>       Seleziona lo slot A/B attivo',
    '  fastboot oem device-info        Mostra informazioni bootloader (se supportato)',
    '  fastboot disconnect             Chiude questa sessione Fastboot',
    '  clear                           Pulisce questa shell',
  ].join('\n');

  const executeLocalCommand = useCallback(
    async (rawInput: string) => {
      const trimmed = rawInput.trim();
      if (!trimmed) return;
      pushHistory(trimmed);

      if (trimmed === 'clear' || trimmed === 'cls') {
        setLocalEntries([]);
        return;
      }

      appendLocalEntry('command', trimmed);

      if (trimmed === 'help' || trimmed === 'adb help' || trimmed === 'fastboot help') {
        appendLocalEntry('info', `${helpText}\n\n${fastbootHelpText}`);
        return;
      }

      if (trimmed === 'adb devices' || trimmed === 'fastboot devices') {
        appendLocalEntry('stdout', formatDevicesListOutput());
        return;
      }

      const connectMatch = trimmed.match(/^adb\s+connect\s+(\S+)$/i);
      if (connectMatch) {
        try {
          const { host, port } = parseHostAndPortInput(connectMatch[1]);
          await connectWireless(host, port);
        } catch (err) {
          appendLocalEntry('stderr', `Errore: ${extractReadableError(err)}`);
        }
        return;
      }

      appendLocalEntry(
        'stderr',
        'error: nessun dispositivo connesso. Premi "Connect" per selezionare un dispositivo USB (Sistema, Recovery o Fastboot) o usa "adb connect <ip>:<porta>".'
      );
    },
    [pushHistory, appendLocalEntry, helpText, fastbootHelpText, formatDevicesListOutput, connectWireless]
  );

  const executeSessionCommand = useCallback(
    async (sessionId: string, rawInput: string) => {
      const trimmed = rawInput.trim();
      const session = sessionsRef.current.find((s) => s.id === sessionId);
      const runtime = runtimesRef.current.get(sessionId);
      if (!session || !runtime) return;

      // Fastboot / Fastbootd shell execution
      if (runtime.fastbootClient) {
        if (!trimmed) return;
        pushHistory(trimmed);

        if (trimmed === 'clear' || trimmed === 'cls') {
          updateSession(sessionId, (s) => ({ ...s, entries: [] }));
          return;
        }

        appendSessionEntry(sessionId, 'command', trimmed);

        if (trimmed === 'help' || trimmed === 'fastboot help') {
          appendSessionEntry(sessionId, 'info', fastbootHelpText);
          return;
        }

        if (trimmed === 'fastboot devices' || trimmed === 'adb devices') {
          appendSessionEntry(sessionId, 'stdout', formatDevicesListOutput());
          return;
        }

        if (/^(fastboot|adb)\s+disconnect\s+all$/i.test(trimmed)) {
          await disconnectAllSessions();
          return;
        }

        if (trimmed === 'fastboot disconnect' || trimmed === 'disconnect') {
          await disconnectSession(sessionId);
          return;
        }

        const fbCmd = trimmed.replace(/^fastboot\s+/i, '').trim();
        let protocolCmd = fbCmd;

        if (/^getvar\s+/i.test(fbCmd)) {
          protocolCmd = `getvar:${fbCmd.slice(7).trim()}`;
        } else if (/^reboot\s+bootloader$/i.test(fbCmd)) {
          protocolCmd = 'reboot-bootloader';
        } else if (/^reboot\s+recovery$/i.test(fbCmd)) {
          protocolCmd = 'reboot-recovery';
        } else if (/^reboot\s+fastboot$/i.test(fbCmd)) {
          protocolCmd = 'reboot-fastboot';
        } else if (/^set_active\s+/i.test(fbCmd)) {
          protocolCmd = `set_active:${fbCmd.slice(11).trim()}`;
        }

        // Guard destructive bootloader commands behind explicit --confirm flag
        if (
          /^(erase|format|flash|flashing\s+(unlock|lock)|oem\s+(unlock|lock))/i.test(protocolCmd) &&
          !/--confirm\s*$/i.test(protocolCmd)
        ) {
          appendSessionEntry(
            sessionId,
            'auth',
            `Comando potenzialmente distruttivo bloccato per sicurezza. Per procedere aggiungi "--confirm" in fondo (es. "fastboot ${fbCmd} --confirm").`
          );
          return;
        }
        protocolCmd = protocolCmd.replace(/\s*--confirm\s*$/i, '').trim();

        try {
          const res = await runtime.fastbootClient.sendCommand(protocolCmd, (infoLine) => {
            appendSessionEntry(sessionId, 'stdout', infoLine);
          });
          if (res.status === 'OKAY') {
            appendSessionEntry(
              sessionId,
              'success',
              res.message ? `OKAY: ${res.message}` : 'OKAY'
            );
          } else if (res.status === 'FAIL') {
            appendSessionEntry(
              sessionId,
              'stderr',
              res.message ? `FAIL: ${res.message}` : 'FAIL'
            );
          } else {
            appendSessionEntry(sessionId, 'info', `DATA (${res.dataLength ?? res.message} byte richiesti)`);
          }
        } catch (err) {
          appendSessionEntry(
            sessionId,
            'stderr',
            `Errore Fastboot: ${extractReadableError(err)}`
          );
        }
        return;
      }

      // ADB / Recovery / Sideload shell execution
      if (session.interactiveShellActive && runtime.interactiveShell) {
        appendSessionEntry(sessionId, 'command', rawInput);
        if (trimmed === 'exit') {
          await runtime.interactiveShell.write('exit\n');
          await closeSessionInteractiveShell(sessionId);
          return;
        }
        runtime.streamingEntryId = null;
        await runtime.interactiveShell.write(`${rawInput}\n`);
        return;
      }

      if (!trimmed) return;
      pushHistory(trimmed);

      if (trimmed === 'clear' || trimmed === 'cls') {
        runtime.streamingEntryId = null;
        updateSession(sessionId, (s) => ({ ...s, entries: [] }));
        return;
      }

      appendSessionEntry(sessionId, 'command', trimmed);

      if (trimmed === 'help' || trimmed === 'adb help') {
        appendSessionEntry(sessionId, 'info', helpText);
        return;
      }

      if (trimmed === 'adb devices' || trimmed === 'fastboot devices') {
        appendSessionEntry(sessionId, 'stdout', formatDevicesListOutput());
        return;
      }

      const connectMatch = trimmed.match(/^adb\s+connect\s+(\S+)$/i);
      if (connectMatch) {
        try {
          const { host, port } = parseHostAndPortInput(connectMatch[1]);
          await connectWireless(host, port);
        } catch (err) {
          appendSessionEntry(sessionId, 'stderr', `Errore: ${extractReadableError(err)}`);
        }
        return;
      }

      if (/^adb\s+disconnect\s+all$/i.test(trimmed)) {
        await disconnectAllSessions();
        return;
      }

      if (trimmed === 'adb disconnect' || trimmed === 'adb kill-server') {
        await disconnectSession(sessionId);
        return;
      }

      if (!runtime.adbClient?.isConnected) {
        appendSessionEntry(sessionId, 'stderr', 'error: dispositivo non ancora connesso.');
        return;
      }

      if (trimmed === 'adb get-state') {
        appendSessionEntry(sessionId, 'stdout', modeShortLabel(session.mode).toLowerCase());
        return;
      }

      if (trimmed === 'adb get-serialno') {
        appendSessionEntry(sessionId, 'stdout', runtime.adbClient.serial);
        return;
      }

      const rebootMatch = trimmed.match(/^adb\s+reboot(?:\s+(bootloader|recovery|fastboot))?$/i);
      if (rebootMatch) {
        const mode = (rebootMatch[1]?.toLowerCase() || '') as
          | ''
          | 'bootloader'
          | 'recovery'
          | 'fastboot';
        try {
          await runtime.adbClient.reboot(mode);
          appendSessionEntry(
            sessionId,
            'success',
            `Comando di riavvio${mode ? ` (${mode})` : ''} inviato al dispositivo.`
          );
        } catch (err) {
          appendSessionEntry(sessionId, 'stderr', `Errore riavvio: ${extractReadableError(err)}`);
        }
        return;
      }

      if (session.mode === 'sideload') {
        appendSessionEntry(
          sessionId,
          'auth',
          'In modalità Sideload i comandi shell non sono disponibili. Usa "adb reboot" o "adb reboot bootloader".'
        );
        return;
      }

      if (trimmed === 'adb root-check') {
        await checkSessionRoot(sessionId);
        return;
      }

      const rootDisableMatch = trimmed.match(/^adb\s+root-disable\s+(\S+)$/i);
      if (rootDisableMatch) {
        await toggleSessionSystemAppDisabled(sessionId, rootDisableMatch[1], true);
        return;
      }

      const rootEnableMatch = trimmed.match(/^adb\s+root-enable\s+(\S+)$/i);
      if (rootEnableMatch) {
        await toggleSessionSystemAppDisabled(sessionId, rootEnableMatch[1], false);
        return;
      }

      const rootConvertMatch = trimmed.match(/^adb\s+root-convert\s+(\S+)$/i);
      if (rootConvertMatch) {
        await convertSessionSystemApp(sessionId, rootConvertMatch[1]);
        return;
      }

      if (trimmed === 'adb shell') {
        await openSessionInteractiveShell(sessionId);
        return;
      }

      let shellCmd = trimmed;
      if (/^adb\s+shell\s+/i.test(trimmed)) {
        shellCmd = stripOuterQuotes(trimmed.replace(/^adb\s+shell\s+/i, ''));
      } else if (/^adb\s+logcat(\s|$)/i.test(trimmed)) {
        shellCmd = trimmed.replace(/^adb\s+/i, '');
      }

      if (runtime.activeStreamAbort) {
        await runtime.activeStreamAbort().catch(() => {});
        runtime.activeStreamAbort = null;
      }

      runtime.streamingEntryId = null;
      updateSession(sessionId, (s) => ({ ...s, isStreaming: true }));
      let hadOutput = false;

      try {
        const abortFn = await runtime.adbClient.runShellStream(
          shellCmd,
          (chunk) => {
            hadOutput = true;
            appendSessionStreamChunk(sessionId, chunk);
          },
          () => {
            const rt = runtimesRef.current.get(sessionId);
            if (rt) {
              rt.activeStreamAbort = null;
              rt.streamingEntryId = null;
            }
            updateSession(sessionId, (s) => ({ ...s, isStreaming: false }));
            if (!hadOutput) {
              appendSessionEntry(sessionId, 'info', '(comando completato senza output)');
            }
          }
        );
        runtime.activeStreamAbort = abortFn;
      } catch (err) {
        runtime.activeStreamAbort = null;
        runtime.streamingEntryId = null;
        updateSession(sessionId, (s) => ({ ...s, isStreaming: false }));
        appendSessionEntry(
          sessionId,
          'stderr',
          `Errore esecuzione: ${extractReadableError(err)}`
        );
      }
    },
    [
      appendSessionEntry,
      appendSessionStreamChunk,
      closeSessionInteractiveShell,
      pushHistory,
      updateSession,
      helpText,
      fastbootHelpText,
      formatDevicesListOutput,
      connectWireless,
      disconnectAllSessions,
      disconnectSession,
      checkSessionRoot,
      toggleSessionSystemAppDisabled,
      convertSessionSystemApp,
      openSessionInteractiveShell,
    ]
  );

  const handleRunFromCatalog = (cmd: string) => {
    setActiveTab('terminal');
    if (activeSession) {
      void executeSessionCommand(activeSession.id, cmd);
    } else {
      void executeLocalCommand(cmd);
    }
  };

  const handleInsertFromCatalog = (cmd: string) => {
    setActiveTab('terminal');
    if (activeSession) {
      updateSession(activeSession.id, (s) => ({ ...s, inputValue: cmd }));
    } else {
      setLocalInputValue(cmd);
    }
  };

  const openConnectModal = (mode: ConnectionTransport = 'usb') => {
    setConnectModalMode(mode);
    setErrorMessage(null);
    setConnectModalOpen(true);
  };

  const handleRebootForActive = async (
    targetMode: '' | 'bootloader' | 'recovery' | 'fastboot' | 'continue'
  ) => {
    if (!activeSession) return;
    const runtime = runtimesRef.current.get(activeSession.id);
    if (!runtime) return;

    if (runtime.fastbootClient?.isConnected) {
      const res = await runtime.fastbootClient.reboot(targetMode);
      appendSessionEntry(
        activeSession.id,
        res.status === 'FAIL' ? 'stderr' : 'success',
        res.status === 'FAIL'
          ? `FAIL: ${res.message}`
          : `Riavvio Fastboot${targetMode ? ` (${targetMode})` : ''} inviato.`
      );
      return;
    }

    if (runtime.adbClient?.isConnected && targetMode !== 'continue') {
      await runtime.adbClient.reboot(targetMode);
      appendSessionEntry(
        activeSession.id,
        'success',
        `Comando di riavvio${targetMode ? ` (${targetMode})` : ''} inviato al dispositivo.`
      );
    }
  };

  const handleCaptureScreenshot = async () => {
    if (!activeSession) {
      throw new Error('Nessun dispositivo ADB connesso.');
    }
    const runtime = runtimesRef.current.get(activeSession.id);
    if (!runtime?.adbClient?.isConnected) {
      throw new Error('Screenshot non disponibile in modalità Fastboot.');
    }
    return runtime.adbClient.captureScreenshotPng();
  };

  const disconnectedPairedUsb = pairedDevices.filter((dev) => {
    const id = makeUsbSessionId(dev);
    return !sessions.some((s) => s.id === id);
  });

  const sidebarContent = (
    <div className="flex h-full flex-col overflow-y-auto px-4 py-4">
      <div>
        <div className="mb-2 flex items-center justify-between">
          <h2 className="text-xs font-semibold text-slate-300">ADB Wireless</h2>
          <button
            type="button"
            onClick={() => openConnectModal('wireless')}
            className="whitespace-nowrap text-[11px] font-medium text-emerald-400 transition-colors hover:text-emerald-300"
          >
            Espandi
          </button>
        </div>

        <form onSubmit={(e) => void handleSidebarWirelessSubmit(e)} className="space-y-2">
          <div className="grid grid-cols-[1fr_68px] gap-1.5">
            <input
              type="text"
              value={sidebarIp}
              onChange={(e) => {
                setSidebarWirelessError(null);
                const val = e.target.value;
                const inline = extractInlineHostPort(val);
                if (inline) {
                  setSidebarIp(inline.host);
                  setSidebarPort(inline.port);
                  return;
                }
                setSidebarIp(val);
              }}
              placeholder="IP (es. 192.168.1.42)"
              aria-label="Indirizzo IP dispositivo wireless"
              spellCheck={false}
              autoComplete="off"
              disabled={connecting}
              className="h-9 min-w-0 rounded-md border border-slate-800 bg-[#0D1219] px-2.5 font-mono text-xs text-slate-100 placeholder:text-slate-600 focus:border-emerald-500 focus:outline-none disabled:opacity-50"
            />
            <input
              type="text"
              inputMode="numeric"
              value={sidebarPort}
              onChange={(e) => {
                setSidebarWirelessError(null);
                setSidebarPort(e.target.value.replace(/\D/g, '').slice(0, 5));
              }}
              placeholder="5555"
              aria-label="Porta wireless"
              autoComplete="off"
              disabled={connecting}
              className="h-9 w-full rounded-md border border-slate-800 bg-[#0D1219] px-2 font-mono text-xs tabular-nums text-slate-100 placeholder:text-slate-600 focus:border-emerald-500 focus:outline-none disabled:opacity-50"
            />
          </div>

          <button
            type="submit"
            disabled={connecting || !sidebarIp.trim()}
            className="inline-flex h-8 w-full items-center justify-center gap-1.5 rounded-md bg-slate-800 px-3 text-xs font-medium text-slate-100 transition-colors hover:bg-emerald-600 hover:text-white disabled:cursor-not-allowed disabled:opacity-45 whitespace-nowrap"
          >
            {connecting ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Wifi className="h-3.5 w-3.5" />
            )}
            Aggiungi IP:porta
          </button>

          {sidebarWirelessError && (
            <p className="text-[11px] leading-snug text-red-300">{sidebarWirelessError}</p>
          )}
        </form>
      </div>

      <div className="mt-5 border-t border-slate-800/80 pt-5">
        <div className="mb-2.5 flex items-center justify-between">
          <h2 className="text-xs font-semibold text-slate-300">
            Shell attive ({sessions.length})
          </h2>
          <button
            type="button"
            onClick={() => openConnectModal('usb')}
            className="whitespace-nowrap text-xs font-medium text-emerald-400 transition-colors hover:text-emerald-300"
          >
            Gestisci
          </button>
        </div>

        {sessions.length === 0 ? (
          <div className="rounded-lg border border-dashed border-slate-800 bg-[#0D1219] px-3.5 py-4 text-center">
            <Smartphone className="mx-auto h-5 w-5 text-slate-600" />
            <p className="mt-2 text-xs leading-relaxed text-slate-500">
              Nessun dispositivo collegato. Supportati: Android, Recovery e Fastboot.
            </p>
          </div>
        ) : (
          <ul className="space-y-1.5">
            {sessions.map((s) => {
              const isSelected = activeSession?.id === s.id;
              const name = s.deviceInfo?.model || s.fastbootInfo?.product || s.label;
              return (
                <li
                  key={s.id}
                  className={`flex items-center gap-1 rounded-lg border px-2.5 py-2 transition-colors ${
                    isSelected
                      ? 'border-emerald-500/45 bg-emerald-500/10'
                      : 'border-slate-800 bg-[#0D1219] hover:border-slate-700'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => {
                      setActiveSessionId(s.id);
                      setActiveTab('terminal');
                      setMobileSidebarOpen(false);
                    }}
                    className="min-w-0 flex-1 text-left"
                  >
                    <div className="flex items-center gap-1.5">
                      {s.transport === 'wireless' ? (
                        <Wifi className="h-3 w-3 shrink-0 text-emerald-400" />
                      ) : (
                        <Usb
                          className={`h-3 w-3 shrink-0 ${
                            s.mode !== 'system' ? 'text-amber-400' : 'text-emerald-400'
                          }`}
                        />
                      )}
                      <span className="truncate text-xs font-semibold text-slate-100">{name}</span>
                    </div>
                    <p className="mt-0.5 truncate font-mono text-[11px] tabular-nums text-slate-400">
                      {s.serial} · {modeShortLabel(s.mode)}
                    </p>
                  </button>
                  <button
                    type="button"
                    onClick={() => void disconnectSession(s.id)}
                    title={`Disconnetti ${name}`}
                    aria-label={`Disconnetti ${name}`}
                    className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-slate-500 transition-colors hover:bg-red-500/15 hover:text-red-300"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </li>
              );
            })}
          </ul>
        )}

        {disconnectedPairedUsb.length > 0 && (
          <div className="mt-3 space-y-1.5">
            <p className="text-[11px] font-medium text-slate-500">USB pronti</p>
            {disconnectedPairedUsb.map((dev) => {
              const key = makeUsbSessionId(dev);
              const proto = detectUsbDeviceMode(dev);
              return (
                <button
                  key={key}
                  type="button"
                  disabled={connecting}
                  onClick={() => {
                    void connectUsbDevice(dev);
                    setMobileSidebarOpen(false);
                  }}
                  className="flex w-full items-center justify-between gap-2 rounded-lg border border-slate-800 bg-[#0D1219] px-3 py-2 text-left transition-colors hover:border-slate-700 hover:bg-slate-800/50 disabled:opacity-45"
                >
                  <div className="min-w-0">
                    <p className="truncate text-xs font-medium text-slate-200">
                      {formatUsbDeviceLabel(dev)}
                    </p>
                    <p className="truncate font-mono text-[11px] text-slate-500">
                      {dev.serialNumber || 'USB'} · {proto === 'fastboot' ? 'Fastboot' : 'ADB'}
                    </p>
                  </div>
                  <Unplug className="h-3.5 w-3.5 shrink-0 text-slate-600" />
                </button>
              );
            })}
          </div>
        )}
      </div>

      {activeSession &&
        activeSession.status === 'connected' &&
        (activeSession.deviceInfo || activeSession.fastbootInfo) && (
          <div className="mt-5 border-t border-slate-800/80 pt-5">
            <h2 className="mb-2.5 text-xs font-semibold text-slate-300">
              Dispositivo selezionato
            </h2>
            {activeSession.fastbootInfo ? (
              <dl className="space-y-2 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-slate-500">Modalità</dt>
                  <dd className="font-mono text-amber-300">
                    {modeShortLabel(activeSession.mode)}
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-slate-500">Prodotto</dt>
                  <dd className="truncate font-mono text-slate-200">
                    {activeSession.fastbootInfo.product}
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-slate-500">Slot</dt>
                  <dd className="font-mono text-slate-200">
                    {activeSession.fastbootInfo.currentSlot}
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-slate-500">Unlocked</dt>
                  <dd className="font-mono text-slate-200">
                    {activeSession.fastbootInfo.unlocked}
                  </dd>
                </div>
              </dl>
            ) : activeSession.deviceInfo ? (
              <dl className="space-y-2 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-slate-500">Modello</dt>
                  <dd className="truncate font-medium text-slate-200">
                    {activeSession.deviceInfo.model}
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-slate-500">Modalità</dt>
                  <dd className="font-mono text-slate-200">
                    {modeShortLabel(activeSession.mode)}
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-slate-500">Android</dt>
                  <dd className="font-mono tabular-nums text-slate-200">
                    {activeSession.deviceInfo.androidVersion}
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-slate-500">Batteria</dt>
                  <dd className="font-mono tabular-nums text-slate-200">
                    {activeSession.deviceInfo.batteryLevel}
                  </dd>
                </div>
              </dl>
            ) : null}
          </div>
        )}

      <div className="mt-5 border-t border-slate-800/80 pt-5">
        <h2 className="mb-2.5 text-xs font-semibold text-slate-300">Azioni rapide</h2>
        <div className="space-y-1">
          {activeSession?.mode === 'fastboot' || activeSession?.mode === 'fastbootd'
            ? [
                { label: 'Variabili (getvar all)', command: 'fastboot getvar all' },
                { label: 'Riavvia sistema', command: 'fastboot reboot' },
                { label: 'Riavvia recovery', command: 'fastboot reboot recovery' },
                { label: 'Riavvia bootloader', command: 'fastboot reboot bootloader' },
              ].map((item) => (
                <button
                  key={item.command}
                  type="button"
                  onClick={() => {
                    setActiveTab('terminal');
                    setMobileSidebarOpen(false);
                    void executeSessionCommand(activeSession.id, item.command);
                  }}
                  className="flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-2 text-left text-xs text-slate-300 transition-colors hover:bg-slate-800/70 hover:text-slate-100"
                >
                  <span className="truncate">{item.label}</span>
                  <Play className="h-3 w-3 shrink-0 text-slate-600" aria-hidden="true" />
                </button>
              ))
            : QUICK_SIDEBAR_COMMANDS.map((item) => (
                <button
                  key={item.command}
                  type="button"
                  onClick={() => {
                    setActiveTab('terminal');
                    setMobileSidebarOpen(false);
                    if (activeSession) {
                      void executeSessionCommand(activeSession.id, item.command);
                    } else {
                      void executeLocalCommand(item.command);
                    }
                  }}
                  className="flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-2 text-left text-xs text-slate-300 transition-colors hover:bg-slate-800/70 hover:text-slate-100"
                >
                  <span className="truncate">{item.label}</span>
                  <Play className="h-3 w-3 shrink-0 text-slate-600" aria-hidden="true" />
                </button>
              ))}
        </div>
      </div>

      <div className="mt-5 border-t border-slate-800/80 pt-5">
        <InstallAppButton variant="sidebar" />
      </div>
    </div>
  );

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-[#0B0F14] text-slate-200">
      <header className="flex h-14 shrink-0 items-center justify-between gap-4 border-b border-slate-800/80 bg-[#111720] px-4 sm:gap-8 sm:px-6">
        <div className="flex shrink-0 items-center gap-3">
          {activeTab === 'terminal' && (
            <button
              type="button"
              onClick={() => setMobileSidebarOpen(true)}
              aria-label="Apri pannello dispositivi"
              className="flex h-9 w-9 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-slate-800 hover:text-slate-100 lg:hidden"
            >
              <Menu className="h-4 w-4" />
            </button>
          )}
          <a
            href="#terminale"
            onClick={(e) => {
              e.preventDefault();
              setActiveTab('terminal');
            }}
            className="whitespace-nowrap shrink-0 text-base font-semibold tracking-tight text-slate-100"
          >
            ADB Console
          </a>
        </div>

        <nav className="hidden items-center gap-6 text-sm font-medium md:flex">
          {NAV_ITEMS.map((item) => {
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`whitespace-nowrap shrink-0 border-b-2 py-4 transition-colors ${
                  active
                    ? 'border-emerald-500 text-slate-100'
                    : 'border-transparent text-slate-400 hover:text-slate-200'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </nav>

        <div className="flex shrink-0 items-center gap-2">
          <InstallAppButton variant="header" />
          <button
            type="button"
            onClick={() => openConnectModal('usb')}
            className="inline-flex h-9 shrink-0 items-center rounded-lg bg-emerald-600 px-4 text-sm font-semibold text-white transition-colors hover:bg-emerald-500 focus-visible:outline-2 focus-visible:outline-emerald-400 whitespace-nowrap"
          >
            Connect
          </button>
        </div>
      </header>

      <nav
        aria-label="Navigazione mobile"
        className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-slate-800/80 bg-[#111720]/70 px-3 py-1.5 md:hidden"
      >
        {NAV_ITEMS.map((item) => {
          const active = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setActiveTab(item.id)}
              className={`h-8 shrink-0 rounded-md px-3 text-xs font-medium transition-colors whitespace-nowrap ${
                active ? 'bg-slate-800 text-slate-100' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              {item.label}
            </button>
          );
        })}
      </nav>

      <main className="relative flex min-h-0 flex-1 overflow-hidden">
        {activeTab === 'terminal' && (
          <>
            <aside className="hidden w-[276px] shrink-0 border-r border-slate-800/80 bg-[#111720]/60 lg:block">
              {sidebarContent}
            </aside>

            {mobileSidebarOpen && (
              <div
                className="fixed inset-0 z-40 flex bg-black/60 lg:hidden"
                onMouseDown={(e) => {
                  if (e.target === e.currentTarget) setMobileSidebarOpen(false);
                }}
              >
                <aside className="flex h-full w-72 max-w-[85vw] flex-col border-r border-slate-800 bg-[#111720] shadow-2xl">
                  <div className="flex items-center justify-between border-b border-slate-800/80 px-4 py-3">
                    <span className="text-sm font-semibold text-slate-100">
                      Dispositivi e shell
                    </span>
                    <button
                      type="button"
                      onClick={() => setMobileSidebarOpen(false)}
                      aria-label="Chiudi pannello"
                      className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-800 hover:text-slate-100"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </div>
                  <div className="min-h-0 flex-1">{sidebarContent}</div>
                </aside>
              </div>
            )}

            <TerminalView
              sessions={sessions}
              activeSessionId={activeSession?.id || null}
              splitView={splitView}
              onSelectSession={setActiveSessionId}
              onCloseSession={(id) => void disconnectSession(id)}
              onToggleSplitView={() => setSplitView((v) => !v)}
              localEntries={localEntries}
              localInputValue={localInputValue}
              onLocalInputChange={setLocalInputValue}
              onLocalSubmit={(cmd) => void executeLocalCommand(cmd)}
              onLocalClear={() => setLocalEntries([])}
              commandHistory={commandHistory}
              onSessionInputChange={(id, val) =>
                updateSession(id, (s) => ({ ...s, inputValue: val }))
              }
              onSessionSubmit={(id, cmd) => void executeSessionCommand(id, cmd)}
              onSessionAbort={handleSessionAbort}
              onSessionClear={(id) => {
                const rt = runtimesRef.current.get(id);
                if (rt) rt.streamingEntryId = null;
                updateSession(id, (s) => ({ ...s, entries: [] }));
              }}
              onSessionToggleInteractive={handleSessionToggleInteractive}
              onOpenConnect={() => openConnectModal('usb')}
            />
          </>
        )}

        {activeTab === 'commands' && (
          <div className="min-w-0 flex-1">
            <CommandsView
              isConnected={activeSession?.status === 'connected'}
              onRunCommand={handleRunFromCatalog}
              onInsertCommand={handleInsertFromCatalog}
            />
          </div>
        )}

        {activeTab === 'device' && (
          <div className="min-w-0 flex-1">
            <DeviceView
              status={activeSession?.status || 'disconnected'}
              mode={activeSession?.mode || 'system'}
              deviceInfo={activeSession?.deviceInfo || null}
              fastbootInfo={activeSession?.fastbootInfo || null}
              loadingInfo={activeSession?.loadingInfo || false}
              onRefreshInfo={async () => {
                if (activeSession) await refreshSessionInfo(activeSession.id);
              }}
              onCaptureScreenshot={handleCaptureScreenshot}
              onReboot={handleRebootForActive}
              onOpenConnect={() => openConnectModal('usb')}
            />
          </div>
        )}

        {activeTab === 'system-apps' && (
          <div className="min-w-0 flex-1">
            <SystemAppsView
              status={activeSession?.status || 'disconnected'}
              mode={activeSession?.mode || 'system'}
              rootStatus={activeSession?.rootStatus || DEFAULT_ROOT_STATUS}
              checkingRoot={activeSession?.checkingRoot || false}
              systemApps={activeSession?.systemApps || []}
              loadingApps={activeSession?.loadingSystemApps || false}
              busyPackage={activeSession?.busySystemPkg || null}
              operationLogs={activeSession?.rootOpLogs || []}
              operationResult={activeSession?.rootOpResult || null}
              onCheckRoot={async () => {
                if (activeSession) await checkSessionRoot(activeSession.id);
              }}
              onRefreshApps={async () => {
                if (activeSession) await refreshSessionSystemApps(activeSession.id);
              }}
              onToggleDisable={async (pkg, disable) => {
                if (activeSession) await toggleSessionSystemAppDisabled(activeSession.id, pkg, disable);
              }}
              onConvertToUser={async (pkg) => {
                if (activeSession) await convertSessionSystemApp(activeSession.id, pkg);
              }}
              onOpenConnect={() => openConnectModal('usb')}
              onReboot={() => handleRebootForActive('')}
              onOpenTerminal={() => setActiveTab('terminal')}
            />
          </div>
        )}

        {activeTab === 'guide' && (
          <div className="min-w-0 flex-1">
            <GuideView env={env} onOpenConnect={() => openConnectModal('wireless')} />
          </div>
        )}
      </main>

      <ConnectModal
        open={connectModalOpen}
        initialMode={connectModalMode}
        onClose={() => setConnectModalOpen(false)}
        env={env}
        pairedDevices={pairedDevices}
        sessions={sessions}
        savedWirelessTargets={savedWirelessTargets}
        connecting={connecting}
        statusDetail={statusDetail}
        errorMessage={errorMessage}
        keyFingerprint={keyFingerprint}
        onRequestNewDevice={handleRequestNewDevice}
        onSelectDevice={connectUsbDevice}
        onForgetDevice={handleForgetDevice}
        onConnectWireless={connectWireless}
        onEnableTcpIpFromUsb={handleEnableTcpIpFromUsb}
        onRemoveWirelessTarget={removeWirelessTarget}
        onOpenSessionShell={(sessionId) => {
          setActiveSessionId(sessionId);
          setActiveTab('terminal');
          setConnectModalOpen(false);
        }}
        onDisconnectSession={disconnectSession}
        onRefreshDevices={refreshDevices}
        onResetKey={handleResetKey}
        onClearError={() => setErrorMessage(null)}
      />

      <OfflineIndicator />
    </div>
  );
}
