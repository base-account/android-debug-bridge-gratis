export type ConnectionStatus =
  | 'disconnected'
  | 'connecting'
  | 'authorizing'
  | 'connected'
  | 'error';

export type ConnectionTransport = 'usb' | 'wireless';

export type DeviceMode = 'system' | 'recovery' | 'sideload' | 'fastboot' | 'fastbootd';

export type WorkspaceTab = 'terminal' | 'commands' | 'device' | 'system-apps' | 'guide';

export type TerminalEntryKind =
  | 'command'
  | 'stdout'
  | 'stderr'
  | 'info'
  | 'auth'
  | 'success';

export interface TerminalEntry {
  id: string;
  kind: TerminalEntryKind;
  text: string;
  timestamp: number;
  streaming?: boolean;
}

export interface DeviceInfo {
  serial: string;
  manufacturer: string;
  model: string;
  device: string;
  androidVersion: string;
  apiLevel: string;
  buildId: string;
  architecture: string;
  batteryLevel: string;
  batteryStatus: string;
  screenResolution: string;
  screenDensity: string;
  storageData: string;
  ipAddress: string;
  banner: string;
}

export interface SavedWirelessTarget {
  host: string;
  port: number;
  label?: string;
  lastConnected?: number;
}

export interface RootStatus {
  checked: boolean;
  hasRoot: boolean;
  identity: string;
  hasMagisk: boolean;
  detail: string;
}

export interface RootOperationResult {
  kind: 'success' | 'error' | 'warning';
  text: string;
  requiresReboot?: boolean;
}

export interface SystemAppEntry {
  packageName: string;
  apkPath: string;
  partition: '/system' | '/product' | '/system_ext' | '/vendor' | '/odm' | 'Altro';
  disabled: boolean;
  isProtected: boolean;
  isUpdatedOnData: boolean;
}

export interface FastbootInfo {
  product: string;
  serial: string;
  bootloaderVersion: string;
  basebandVersion: string;
  unlocked: string;
  secure: string;
  currentSlot: string;
  slotCount: string;
  isUserspace: boolean;
  batteryVoltage: string;
  maxDownloadSize: string;
  variables: Array<{ key: string; value: string }>;
}

export interface DeviceSession {
  id: string;
  transport: ConnectionTransport;
  mode: DeviceMode;
  usbDevice?: USBDevice;
  wirelessTarget?: { host: string; port: number };
  serial: string;
  label: string;
  status: ConnectionStatus;
  statusDetail: string;
  deviceInfo: DeviceInfo | null;
  fastbootInfo: FastbootInfo | null;
  loadingInfo: boolean;
  rootStatus: RootStatus;
  checkingRoot: boolean;
  systemApps: SystemAppEntry[];
  loadingSystemApps: boolean;
  busySystemPkg: string | null;
  rootOpLogs: string[];
  rootOpResult: RootOperationResult | null;
  entries: TerminalEntry[];
  inputValue: string;
  isStreaming: boolean;
  interactiveShellActive: boolean;
}

export interface AdbCommandPreset {
  id: string;
  category: 'Sistema' | 'Log e debug' | 'App e pacchetti' | 'Rete' | 'Schermo e input' | 'Riavvio';
  title: string;
  command: string;
  description: string;
  needsArgument?: boolean;
  isDanger?: boolean;
  streaming?: boolean;
}

export interface WebUsbEnvironment {
  supported: boolean;
  isSecureContext: boolean;
  inIframe: boolean;
}

export interface AdbStreamHandlers {
  onOpen?: () => void;
  onData?: (data: Uint8Array) => void;
  onClose?: () => void;
}

export interface AdbStreamHandle {
  write: (data: Uint8Array | string) => Promise<void>;
  close: () => Promise<void>;
}

export interface AdbClientLike {
  readonly transport: ConnectionTransport;
  readonly serial: string;
  readonly isConnected: boolean;
  readonly deviceBanner: string;
  readonly label: string;
  openStream: (service: string, handlers: AdbStreamHandlers) => Promise<AdbStreamHandle>;
  runShellStream: (
    command: string,
    onChunk: (text: string) => void,
    onComplete?: () => void
  ) => Promise<() => Promise<void>>;
  execShell: (command: string, timeoutMs?: number) => Promise<string>;
  captureScreenshotPng: () => Promise<Blob>;
  reboot: (mode?: '' | 'bootloader' | 'recovery' | 'fastboot') => Promise<void>;
  fetchDeviceInfo: () => Promise<DeviceInfo>;
  disconnect: () => Promise<void>;
}
