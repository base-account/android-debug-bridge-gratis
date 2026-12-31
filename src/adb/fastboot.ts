import type { FastbootInfo } from '../types/adb';
import { formatUsbDeviceLabel } from './protocol';

export interface FastbootCommandResult {
  status: 'OKAY' | 'FAIL' | 'DATA';
  message: string;
  infoLines: string[];
  dataLength?: number;
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8', { fatal: false });

export function isFastbootInterface(alt: USBAlternateInterface): boolean {
  return (
    alt.interfaceClass === 0xff &&
    alt.interfaceSubclass === 0x42 &&
    alt.interfaceProtocol === 0x03
  );
}

/**
 * Native WebUSB Fastboot / Bootloader / Fastbootd client.
 * Communicates directly over USB interface class 0xFF / subclass 0x42 / protocol 0x03.
 */
export class WebUsbFastbootClient {
  public readonly device: USBDevice;
  private interfaceNumber = 0;
  private endpointIn = 0;
  private endpointOut = 0;
  private maxPacketSize = 64;
  private connected = false;
  private commandChain: Promise<unknown> = Promise.resolve();

  constructor(device: USBDevice) {
    this.device = device;
  }

  public get isConnected(): boolean {
    return this.connected;
  }

  public get serial(): string {
    return this.device.serialNumber || `${this.device.vendorId}:${this.device.productId}`;
  }

  public get label(): string {
    return formatUsbDeviceLabel(this.device);
  }

  private findFastbootInterface(): {
    configurationValue: number;
    interfaceNumber: number;
    alternateSetting: number;
    endpointIn: number;
    endpointOut: number;
    maxPacketSize: number;
  } {
    for (const config of this.device.configurations) {
      for (const iface of config.interfaces) {
        for (const alt of iface.alternates) {
          if (isFastbootInterface(alt)) {
            const inEp = alt.endpoints.find((e) => e.direction === 'in' && e.type === 'bulk');
            const outEp = alt.endpoints.find((e) => e.direction === 'out' && e.type === 'bulk');
            if (inEp && outEp) {
              return {
                configurationValue: config.configurationValue,
                interfaceNumber: iface.interfaceNumber,
                alternateSetting: alt.alternateSetting,
                endpointIn: inEp.endpointNumber,
                endpointOut: outEp.endpointNumber,
                maxPacketSize: Math.max(64, inEp.packetSize || 64),
              };
            }
          }
        }
      }
    }
    throw new Error(
      'Interfaccia Fastboot (0xFF/0x42/0x03) non trovata. Verifica che il dispositivo sia in modalità Bootloader o Fastbootd e che il driver WinUSB sia attivo (su Windows).'
    );
  }

  public async connect(): Promise<void> {
    if (!this.device.opened) {
      await this.device.open();
    }

    const fb = this.findFastbootInterface();
    if (
      !this.device.configuration ||
      this.device.configuration.configurationValue !== fb.configurationValue
    ) {
      await this.device.selectConfiguration(fb.configurationValue);
    }

    try {
      await this.device.claimInterface(fb.interfaceNumber);
    } catch {
      throw new Error(
        'Impossibile accedere all’interfaccia Fastboot. Chiudi eventuali sessioni fastboot attive sul computer o altre schede aperte e riprova.'
      );
    }

    this.interfaceNumber = fb.interfaceNumber;
    this.endpointIn = fb.endpointIn;
    this.endpointOut = fb.endpointOut;
    this.maxPacketSize = fb.maxPacketSize;

    if (fb.alternateSetting !== 0) {
      await this.device.selectAlternateInterface(fb.interfaceNumber, fb.alternateSetting);
    }

    this.connected = true;
  }

  public sendCommand(
    command: string,
    onInfo?: (line: string) => void
  ): Promise<FastbootCommandResult> {
    const run = async (): Promise<FastbootCommandResult> => {
      if (!this.connected || !this.device.opened) {
        throw new Error('Dispositivo Fastboot non connesso.');
      }

      const trimmed = command.trim();
      const payload = textEncoder.encode(trimmed);
      if (payload.byteLength > 256) {
        throw new Error('Comando Fastboot troppo lungo.');
      }

      const out = await this.device.transferOut(this.endpointOut, new Uint8Array(payload));
      if (out.status !== 'ok') {
        throw new Error(`Invio comando Fastboot fallito (${out.status}).`);
      }

      const infoLines: string[] = [];

      // Read INFO* packets until terminal OKAY / FAIL / DATA packet
      while (true) {
        const res = await this.device.transferIn(this.endpointIn, Math.max(256, this.maxPacketSize));
        if (res.status !== 'ok' || !res.data) {
          throw new Error(`Lettura Fastboot interrotta (${res.status}).`);
        }

        const bytes = new Uint8Array(res.data.buffer, res.data.byteOffset, res.data.byteLength);
        if (bytes.byteLength < 4) continue;

        const text = textDecoder.decode(bytes);
        const tag = text.slice(0, 4);
        const message = text.slice(4).replace(/\0+$/, '').trim();

        if (tag === 'INFO') {
          infoLines.push(message);
          onInfo?.(message);
          continue;
        }

        if (tag === 'OKAY') {
          return { status: 'OKAY', message, infoLines };
        }

        if (tag === 'FAIL') {
          return { status: 'FAIL', message, infoLines };
        }

        if (tag === 'DATA') {
          const dataLength = Number.parseInt(message, 16);
          return {
            status: 'DATA',
            message,
            infoLines,
            dataLength: Number.isFinite(dataLength) ? dataLength : undefined,
          };
        }
      }
    };

    const next = this.commandChain.then(run, run);
    this.commandChain = next.catch(() => {});
    return next;
  }

  public async getVar(name: string): Promise<string> {
    const res = await this.sendCommand(`getvar:${name}`);
    if (res.status === 'OKAY') return res.message;
    return '';
  }

  public async fetchInfo(): Promise<FastbootInfo> {
    const varMap = new Map<string, string>();
    const variables: Array<{ key: string; value: string }> = [];

    // Try getvar:all first (fast & comprehensive on most bootloaders)
    try {
      const allRes = await this.sendCommand('getvar:all');
      for (const line of allRes.infoLines) {
        const clean = line.replace(/^\(bootloader\)\s*/i, '').trim();
        const colonIdx = clean.indexOf(':');
        if (colonIdx > 0) {
          const key = clean.slice(0, colonIdx).trim();
          const value = clean.slice(colonIdx + 1).trim();
          if (key) {
            varMap.set(key, value);
            variables.push({ key, value });
          }
        }
      }
    } catch {
      // Fallback to individual queries below
    }

    const fallbackKeys = [
      'product',
      'serialno',
      'version-bootloader',
      'version-baseband',
      'unlocked',
      'secure',
      'current-slot',
      'slot-count',
      'is-userspace',
      'battery-voltage',
      'max-download-size',
    ];

    if (variables.length === 0) {
      for (const key of fallbackKeys) {
        try {
          const val = await this.getVar(key);
          if (val) {
            varMap.set(key, val);
            variables.push({ key, value: val });
          }
        } catch {
          // Skip unsupported variable
        }
      }
    } else if (!varMap.has('is-userspace')) {
      try {
        const val = await this.getVar('is-userspace');
        if (val) {
          varMap.set('is-userspace', val);
          variables.push({ key: 'is-userspace', value: val });
        }
      } catch {
        // Ignore
      }
    }

    const isUserspace = varMap.get('is-userspace')?.toLowerCase() === 'yes';

    return {
      product: varMap.get('product') || this.device.productName || 'Dispositivo Fastboot',
      serial: varMap.get('serialno') || this.serial,
      bootloaderVersion: varMap.get('version-bootloader') || '—',
      basebandVersion: varMap.get('version-baseband') || '—',
      unlocked: varMap.get('unlocked') || '—',
      secure: varMap.get('secure') || '—',
      currentSlot: varMap.get('current-slot') || '—',
      slotCount: varMap.get('slot-count') || '—',
      isUserspace,
      batteryVoltage: varMap.get('battery-voltage') || '—',
      maxDownloadSize: varMap.get('max-download-size') || '—',
      variables,
    };
  }

  public async reboot(
    mode: '' | 'bootloader' | 'recovery' | 'fastboot' | 'continue' = ''
  ): Promise<FastbootCommandResult> {
    if (mode === 'continue') return this.sendCommand('continue');
    if (mode === 'bootloader') return this.sendCommand('reboot-bootloader');
    if (mode === 'recovery') return this.sendCommand('reboot-recovery');
    if (mode === 'fastboot') return this.sendCommand('reboot-fastboot');
    return this.sendCommand('reboot');
  }

  public async disconnect(): Promise<void> {
    this.connected = false;
    if (this.device.opened) {
      await this.device.releaseInterface(this.interfaceNumber).catch(() => {});
      await this.device.close().catch(() => {});
    }
  }
}

export const FASTBOOT_AUTOCOMPLETE_SUGGESTIONS: string[] = [
  'fastboot devices',
  'fastboot getvar all',
  'fastboot getvar product',
  'fastboot getvar serialno',
  'fastboot getvar current-slot',
  'fastboot getvar unlocked',
  'fastboot getvar is-userspace',
  'fastboot getvar battery-voltage',
  'fastboot reboot',
  'fastboot reboot bootloader',
  'fastboot reboot recovery',
  'fastboot reboot fastboot',
  'fastboot continue',
  'fastboot set_active a',
  'fastboot set_active b',
  'fastboot oem device-info',
  'fastboot disconnect',
  'help',
  'clear',
];
