import { getAdbKeyPair } from './crypto';
import { DEVICE_INFO_SHELL_SCRIPT, parseDeviceInfo } from './deviceInfo';
import type {
  AdbClientLike,
  AdbStreamHandle,
  AdbStreamHandlers,
  ConnectionStatus,
  DeviceInfo,
  WebUsbEnvironment,
} from '../types/adb';

const CMD_CNXN = 0x4e584e43;
const CMD_AUTH = 0x48545541;
const CMD_OPEN = 0x4e45504f;
const CMD_OKAY = 0x59414b4f;
const CMD_CLSE = 0x45534c43;
const CMD_WRTE = 0x45545257;

const ADB_VERSION = 0x01000001;
const ADB_MAX_DATA = 256 * 1024;
const AUTH_TYPE_TOKEN = 1;
const AUTH_TYPE_SIGNATURE = 2;
const AUTH_TYPE_RSAPUBLICKEY = 3;

export const ADB_USB_FILTERS: USBDeviceFilter[] = [
  { classCode: 0xff, subclassCode: 0x42, protocolCode: 0x01 },
];

export const FASTBOOT_USB_FILTERS: USBDeviceFilter[] = [
  { classCode: 0xff, subclassCode: 0x42, protocolCode: 0x03 },
];

/**
 * Combined filter covering ADB (Android system, Recovery, Sideload)
 * and Fastboot (Bootloader, userspace Fastbootd).
 */
export const ANDROID_USB_FILTERS: USBDeviceFilter[] = [
  ...ADB_USB_FILTERS,
  ...FASTBOOT_USB_FILTERS,
];

export function detectUsbDeviceMode(
  device: USBDevice
): 'adb' | 'fastboot' | 'unknown' {
  for (const config of device.configurations) {
    for (const iface of config.interfaces) {
      for (const alt of iface.alternates) {
        if (
          alt.interfaceClass === 0xff &&
          alt.interfaceSubclass === 0x42 &&
          alt.interfaceProtocol === 0x03
        ) {
          return 'fastboot';
        }
        if (
          alt.interfaceClass === 0xff &&
          alt.interfaceSubclass === 0x42 &&
          alt.interfaceProtocol === 0x01
        ) {
          return 'adb';
        }
      }
    }
  }
  return 'unknown';
}

export function parseAdbBannerMode(
  banner: string
): 'system' | 'recovery' | 'sideload' {
  const lower = banner.trim().toLowerCase();
  if (lower.startsWith('sideload::')) return 'sideload';
  if (lower.startsWith('recovery::')) return 'recovery';
  return 'system';
}

interface AdbPacket {
  command: number;
  arg0: number;
  arg1: number;
  data: Uint8Array;
}

interface InternalStream {
  localId: number;
  remoteId: number;
  ready: boolean;
  closed: boolean;
  pendingWrites: Uint8Array[];
  waiters: Array<() => void>;
  handlers: AdbStreamHandlers;
}

export type { AdbStreamHandle };

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8', { fatal: false });

function checksum(data: Uint8Array): number {
  let sum = 0;
  for (let i = 0; i < data.length; i += 1) {
    sum = (sum + data[i]) >>> 0;
  }
  return sum;
}

function encodeHeader(packet: AdbPacket): Uint8Array {
  const header = new Uint8Array(24);
  const view = new DataView(header.buffer);
  view.setUint32(0, packet.command, true);
  view.setUint32(4, packet.arg0, true);
  view.setUint32(8, packet.arg1, true);
  view.setUint32(12, packet.data.byteLength, true);
  view.setUint32(16, checksum(packet.data), true);
  view.setUint32(20, (packet.command ^ 0xffffffff) >>> 0, true);
  return header;
}

export function checkWebUsbEnvironment(): WebUsbEnvironment {
  const supported = typeof navigator !== 'undefined' && typeof navigator.usb !== 'undefined';
  const isSecureContext = typeof window !== 'undefined' ? window.isSecureContext : false;
  let inIframe = false;
  try {
    inIframe = typeof window !== 'undefined' && window.self !== window.top;
  } catch {
    inIframe = true;
  }
  return { supported, isSecureContext, inIframe };
}

export function formatUsbDeviceLabel(device: USBDevice): string {
  const parts = [device.manufacturerName, device.productName].filter(Boolean);
  if (parts.length > 0) return parts.join(' ');
  const vid = device.vendorId.toString(16).padStart(4, '0').toUpperCase();
  const pid = device.productId.toString(16).padStart(4, '0').toUpperCase();
  return `Dispositivo USB (${vid}:${pid})`;
}

export class WebUsbAdbClient implements AdbClientLike {
  public readonly transport = 'usb' as const;
  public readonly device: USBDevice;
  private interfaceNumber = 0;
  private endpointIn = 0;
  private endpointOut = 0;
  private maxData = ADB_MAX_DATA;
  private nextLocalId = 1;
  private streams = new Map<number, InternalStream>();
  private reading = false;
  private connected = false;
  private writeChain: Promise<void> = Promise.resolve();
  private sentPublicKey = false;
  private banner = '';
  private onStatus?: (status: ConnectionStatus, detail?: string) => void;
  private onDisconnect?: () => void;

  constructor(
    device: USBDevice,
    callbacks?: {
      onStatus?: (status: ConnectionStatus, detail?: string) => void;
      onDisconnect?: () => void;
    }
  ) {
    this.device = device;
    this.onStatus = callbacks?.onStatus;
    this.onDisconnect = callbacks?.onDisconnect;
  }

  public get isConnected(): boolean {
    return this.connected;
  }

  public get deviceBanner(): string {
    return this.banner;
  }

  public get label(): string {
    return formatUsbDeviceLabel(this.device);
  }

  public get serial(): string {
    return this.device.serialNumber || `${this.device.vendorId}:${this.device.productId}`;
  }

  private findAdbInterface(): {
    configurationValue: number;
    interfaceNumber: number;
    alternateSetting: number;
    endpointIn: number;
    endpointOut: number;
  } {
    for (const config of this.device.configurations) {
      for (const iface of config.interfaces) {
        for (const alt of iface.alternates) {
          if (
            alt.interfaceClass === 0xff &&
            alt.interfaceSubclass === 0x42 &&
            alt.interfaceProtocol === 0x01
          ) {
            const inEp = alt.endpoints.find((e) => e.direction === 'in' && e.type === 'bulk');
            const outEp = alt.endpoints.find((e) => e.direction === 'out' && e.type === 'bulk');
            if (inEp && outEp) {
              return {
                configurationValue: config.configurationValue,
                interfaceNumber: iface.interfaceNumber,
                alternateSetting: alt.alternateSetting,
                endpointIn: inEp.endpointNumber,
                endpointOut: outEp.endpointNumber,
              };
            }
          }
        }
      }
    }
    throw new Error(
      'Interfaccia ADB non trovata sul dispositivo. Verifica che il Debug USB sia attivo e che nessun altro programma (es. adb server locale) stia occupando la porta.'
    );
  }

  private async readExact(length: number): Promise<Uint8Array> {
    if (length === 0) return new Uint8Array(0);
    const out = new Uint8Array(length);
    let offset = 0;

    while (offset < length) {
      const remaining = length - offset;
      const res = await this.device.transferIn(this.endpointIn, remaining);
      if (res.status !== 'ok' || !res.data) {
        throw new Error(`Lettura USB interrotta (${res.status}).`);
      }
      const chunk = new Uint8Array(res.data.buffer, res.data.byteOffset, res.data.byteLength);
      if (chunk.byteLength === 0) continue;
      if (offset + chunk.byteLength > length) {
        out.set(chunk.subarray(0, remaining), offset);
        offset += remaining;
      } else {
        out.set(chunk, offset);
        offset += chunk.byteLength;
      }
    }
    return out;
  }

  private async readPacket(): Promise<AdbPacket> {
    const headerBytes = await this.readExact(24);
    const view = new DataView(headerBytes.buffer, headerBytes.byteOffset, headerBytes.byteLength);
    const command = view.getUint32(0, true);
    const arg0 = view.getUint32(4, true);
    const arg1 = view.getUint32(8, true);
    const dataLength = view.getUint32(12, true);
    const data = dataLength > 0 ? await this.readExact(dataLength) : new Uint8Array(0);
    return { command, arg0, arg1, data };
  }

  private sendPacket(packet: AdbPacket): Promise<void> {
    const task = async () => {
      if (!this.device.opened) {
        throw new Error('Dispositivo USB non aperto.');
      }
      const header = encodeHeader(packet);
      const outHeader = await this.device.transferOut(this.endpointOut, new Uint8Array(header));
      if (outHeader.status !== 'ok') {
        throw new Error(`Scrittura header USB fallita (${outHeader.status}).`);
      }
      if (packet.data.byteLength > 0) {
        const outData = await this.device.transferOut(
          this.endpointOut,
          new Uint8Array(packet.data)
        );
        if (outData.status !== 'ok') {
          throw new Error(`Scrittura payload USB fallita (${outData.status}).`);
        }
      }
    };

    this.writeChain = this.writeChain.then(task, task);
    return this.writeChain;
  }

  public async connect(): Promise<{ banner: string; fingerprint: string }> {
    this.onStatus?.('connecting', 'Apertura connessione USB…');

    if (!this.device.opened) {
      await this.device.open();
    }

    const adbIface = this.findAdbInterface();
    if (
      !this.device.configuration ||
      this.device.configuration.configurationValue !== adbIface.configurationValue
    ) {
      await this.device.selectConfiguration(adbIface.configurationValue);
    }

    try {
      await this.device.claimInterface(adbIface.interfaceNumber);
    } catch {
      throw new Error(
        'Impossibile accedere all’interfaccia ADB. Chiudi eventuali sessioni attive di adb locale (esegui "adb kill-server" sul computer) o altre schede aperte e riprova.'
      );
    }

    this.interfaceNumber = adbIface.interfaceNumber;
    this.endpointIn = adbIface.endpointIn;
    this.endpointOut = adbIface.endpointOut;

    if (adbIface.alternateSetting !== 0) {
      await this.device.selectAlternateInterface(
        adbIface.interfaceNumber,
        adbIface.alternateSetting
      );
    }

    const keyPair = await getAdbKeyPair();
    this.sentPublicKey = false;

    const cnxnPayload = textEncoder.encode('host::features=cmd\0');
    await this.sendPacket({
      command: CMD_CNXN,
      arg0: ADB_VERSION,
      arg1: ADB_MAX_DATA,
      data: cnxnPayload,
    });

    // Handshake loop until CNXN response from device
    while (true) {
      const pkt = await this.readPacket();
      if (pkt.command === CMD_AUTH && pkt.arg0 === AUTH_TYPE_TOKEN) {
        if (!this.sentPublicKey) {
          this.onStatus?.('connecting', 'Verifica chiave RSA locale…');
          const sig = keyPair.signToken(pkt.data);
          await this.sendPacket({
            command: CMD_AUTH,
            arg0: AUTH_TYPE_SIGNATURE,
            arg1: 0,
            data: sig,
          });
          this.sentPublicKey = true;
        } else {
          this.onStatus?.(
            'authorizing',
            'In attesa di autorizzazione: conferma "Consenti debug USB" sullo schermo del dispositivo.'
          );
          await this.sendPacket({
            command: CMD_AUTH,
            arg0: AUTH_TYPE_RSAPUBLICKEY,
            arg1: 0,
            data: keyPair.publicKeyPayload,
          });
        }
      } else if (pkt.command === CMD_CNXN) {
        this.maxData = Math.min(ADB_MAX_DATA, pkt.arg1 > 0 ? pkt.arg1 : ADB_MAX_DATA);
        this.banner = textDecoder.decode(pkt.data).replace(/\0+$/, '');
        this.connected = true;
        this.onStatus?.('connected', 'Connesso');
        this.startReadLoop();
        return { banner: this.banner, fingerprint: keyPair.fingerprint };
      }
    }
  }

  private startReadLoop(): void {
    if (this.reading) return;
    this.reading = true;

    (async () => {
      try {
        while (this.connected) {
          const pkt = await this.readPacket();
          await this.handleIncomingPacket(pkt);
        }
      } catch {
        if (this.connected) {
          this.connected = false;
          this.closeAllStreams();
          this.onStatus?.('disconnected', 'Dispositivo scollegato');
          this.onDisconnect?.();
        }
      } finally {
        this.reading = false;
      }
    })();
  }

  private async handleIncomingPacket(pkt: AdbPacket): Promise<void> {
    if (pkt.command === CMD_OKAY) {
      const stream = this.streams.get(pkt.arg1);
      if (!stream || stream.closed) return;
      const wasOpen = stream.remoteId !== 0;
      stream.remoteId = pkt.arg0;
      stream.ready = true;
      if (!wasOpen) {
        stream.handlers.onOpen?.();
      }
      this.flushStreamQueue(stream);
      const waiters = stream.waiters.splice(0);
      for (const w of waiters) w();
    } else if (pkt.command === CMD_WRTE) {
      const stream = this.streams.get(pkt.arg1);
      if (!stream || stream.closed) {
        await this.sendPacket({ command: CMD_CLSE, arg0: pkt.arg1, arg1: pkt.arg0, data: new Uint8Array(0) }).catch(() => {});
        return;
      }
      if (pkt.data.byteLength > 0) {
        stream.handlers.onData?.(pkt.data);
      }
      await this.sendPacket({
        command: CMD_OKAY,
        arg0: stream.localId,
        arg1: stream.remoteId || pkt.arg0,
        data: new Uint8Array(0),
      }).catch(() => {});
    } else if (pkt.command === CMD_CLSE) {
      const stream = this.streams.get(pkt.arg1);
      if (!stream) return;
      if (!stream.closed) {
        stream.closed = true;
        this.streams.delete(stream.localId);
        if (stream.remoteId !== 0) {
          await this.sendPacket({
            command: CMD_CLSE,
            arg0: stream.localId,
            arg1: stream.remoteId,
            data: new Uint8Array(0),
          }).catch(() => {});
        }
        const waiters = stream.waiters.splice(0);
        for (const w of waiters) w();
        stream.handlers.onClose?.();
      }
    }
  }

  private flushStreamQueue(stream: InternalStream): void {
    if (!stream.ready || stream.closed || stream.remoteId === 0 || stream.pendingWrites.length === 0) {
      return;
    }
    const next = stream.pendingWrites.shift()!;
    stream.ready = false;
    void this.sendPacket({
      command: CMD_WRTE,
      arg0: stream.localId,
      arg1: stream.remoteId,
      data: next,
    }).catch(() => {
      stream.closed = true;
      stream.handlers.onClose?.();
    });
  }

  private closeAllStreams(): void {
    for (const stream of this.streams.values()) {
      stream.closed = true;
      const waiters = stream.waiters.splice(0);
      for (const w of waiters) w();
      stream.handlers.onClose?.();
    }
    this.streams.clear();
  }

  public async openStream(service: string, handlers: AdbStreamHandlers): Promise<AdbStreamHandle> {
    if (!this.connected) {
      throw new Error('Nessun dispositivo ADB connesso.');
    }

    const localId = this.nextLocalId++;
    const stream: InternalStream = {
      localId,
      remoteId: 0,
      ready: false,
      closed: false,
      pendingWrites: [],
      waiters: [],
      handlers,
    };

    this.streams.set(localId, stream);
    const payload = textEncoder.encode(`${service}\0`);

    await this.sendPacket({
      command: CMD_OPEN,
      arg0: localId,
      arg1: 0,
      data: payload,
    });

    const waitReady = () =>
      new Promise<void>((resolve) => {
        if (stream.ready || stream.closed) {
          resolve();
          return;
        }
        stream.waiters.push(resolve);
      });

    return {
      write: async (data: Uint8Array | string) => {
        if (stream.closed) return;
        const bytes = typeof data === 'string' ? textEncoder.encode(data) : data;
        const chunkSize = Math.max(1024, this.maxData);
        for (let offset = 0; offset < bytes.byteLength; offset += chunkSize) {
          if (stream.closed) break;
          const slice = bytes.subarray(offset, offset + chunkSize);
          await waitReady();
          if (stream.closed) break;
          stream.pendingWrites.push(slice);
          this.flushStreamQueue(stream);
        }
      },
      close: async () => {
        if (stream.closed) return;
        stream.closed = true;
        this.streams.delete(stream.localId);
        const waiters = stream.waiters.splice(0);
        for (const w of waiters) w();
        if (stream.remoteId !== 0 && this.connected) {
          await this.sendPacket({
            command: CMD_CLSE,
            arg0: stream.localId,
            arg1: stream.remoteId,
            data: new Uint8Array(0),
          }).catch(() => {});
        }
        stream.handlers.onClose?.();
      },
    };
  }

  public async runShellStream(
    command: string,
    onChunk: (text: string) => void,
    onComplete?: () => void
  ): Promise<() => Promise<void>> {
    const decoder = new TextDecoder('utf-8', { fatal: false });
    let closed = false;
    const handle = await this.openStream(`shell:${command}`, {
      onData: (bytes) => {
        const text = decoder.decode(bytes, { stream: true });
        if (text) onChunk(text);
      },
      onClose: () => {
        if (closed) return;
        closed = true;
        const tail = decoder.decode();
        if (tail) onChunk(tail);
        onComplete?.();
      },
    });
    return () => handle.close();
  }

  public async execShell(command: string, timeoutMs = 10000): Promise<string> {
    return new Promise((resolve, reject) => {
      let output = '';
      let settled = false;
      let closeFn: (() => Promise<void>) | null = null;

      const timer = window.setTimeout(() => {
        if (settled) return;
        settled = true;
        void closeFn?.();
        resolve(output.trim());
      }, timeoutMs);

      this.runShellStream(
        command,
        (chunk) => {
          output += chunk;
        },
        () => {
          if (settled) return;
          settled = true;
          window.clearTimeout(timer);
          resolve(output.trim());
        }
      )
        .then((fn) => {
          closeFn = fn;
        })
        .catch((err) => {
          if (settled) return;
          settled = true;
          window.clearTimeout(timer);
          reject(err);
        });
    });
  }

  public async execBinary(service: string, timeoutMs = 15000): Promise<Uint8Array> {
    return new Promise((resolve, reject) => {
      const chunks: Uint8Array[] = [];
      let settled = false;
      let handle: AdbStreamHandle | null = null;

      const finish = () => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        const total = chunks.reduce((acc, c) => acc + c.byteLength, 0);
        const out = new Uint8Array(total);
        let offset = 0;
        for (const c of chunks) {
          out.set(c, offset);
          offset += c.byteLength;
        }
        resolve(out);
      };

      const timer = window.setTimeout(() => {
        void handle?.close();
        finish();
      }, timeoutMs);

      this.openStream(service, {
        onData: (data) => {
          chunks.push(new Uint8Array(data));
        },
        onClose: finish,
      })
        .then((h) => {
          handle = h;
        })
        .catch((err) => {
          if (settled) return;
          settled = true;
          window.clearTimeout(timer);
          reject(err);
        });
    });
  }

  public async captureScreenshotPng(): Promise<Blob> {
    // Prefer exec:screencap -p for clean binary PNG without CRLF mangling
    let bytes = await this.execBinary('exec:screencap -p', 20000);
    if (bytes.byteLength < 8 || bytes[0] !== 0x89 || bytes[1] !== 0x50) {
      // Fallback for older devices: shell:screencap -p with CRLF->LF fix
      const raw = await this.execBinary('shell:screencap -p', 20000);
      const fixed: number[] = [];
      for (let i = 0; i < raw.byteLength; i += 1) {
        if (raw[i] === 0x0d && raw[i + 1] === 0x0a) continue;
        fixed.push(raw[i]);
      }
      bytes = new Uint8Array(fixed);
    }
    if (bytes.byteLength < 8 || bytes[0] !== 0x89 || bytes[1] !== 0x50) {
      throw new Error('Impossibile acquisire uno screenshot PNG valido dal dispositivo.');
    }
    return new Blob([new Uint8Array(bytes)], { type: 'image/png' });
  }

  public async reboot(mode: '' | 'bootloader' | 'recovery' | 'fastboot' = ''): Promise<void> {
    const service = mode ? `reboot:${mode}` : 'reboot:';
    const handle = await this.openStream(service, {});
    window.setTimeout(() => {
      void handle.close();
    }, 800);
  }

  public async fetchDeviceInfo(): Promise<DeviceInfo> {
    const raw = await this.execShell(DEVICE_INFO_SHELL_SCRIPT, 12000);
    return parseDeviceInfo(raw, {
      serial: this.serial,
      manufacturer: this.device.manufacturerName,
      model: this.device.productName,
      banner: this.banner,
    });
  }

  public async disconnect(): Promise<void> {
    this.connected = false;
    this.closeAllStreams();
    try {
      if (this.device.opened) {
        await this.device.releaseInterface(this.interfaceNumber).catch(() => {});
        await this.device.close().catch(() => {});
      }
    } finally {
      this.onStatus?.('disconnected', 'Disconnesso');
    }
  }
}
