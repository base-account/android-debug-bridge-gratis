import { getAdbKeyPair } from './crypto';
import { DEVICE_INFO_SHELL_SCRIPT, parseDeviceInfo } from './deviceInfo';
import type {
  AdbClientLike,
  AdbStreamHandle,
  AdbStreamHandlers,
  ConnectionStatus,
  DeviceInfo,
} from '../types/adb';

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

const textEncoder = new TextEncoder();

export interface WirelessBridgeStatus {
  bridgeActive: boolean;
  likelyRemoteCloud: boolean;
  activeSessions: number;
  maxSessions: number;
}

export async function fetchWirelessBridgeStatus(): Promise<WirelessBridgeStatus | null> {
  try {
    const res = await fetch('/api/adb/wireless/status', { cache: 'no-store' });
    if (!res.ok) return null;
    return (await res.json()) as WirelessBridgeStatus;
  } catch {
    return null;
  }
}

export function extractInlineHostPort(rawValue: string): { host: string; port: string } | null {
  const cleaned = rawValue.trim().replace(/^adb\s+connect\s+/i, '').trim();
  const ipv6Match = cleaned.match(/^\[([^\]]+)\]:(\d{1,5})$/);
  if (ipv6Match) {
    return { host: ipv6Match[1], port: ipv6Match[2] };
  }
  const hostPortMatch = cleaned.match(/^([a-z0-9.-]+):(\d{1,5})$/i);
  if (hostPortMatch) {
    return { host: hostPortMatch[1], port: hostPortMatch[2] };
  }
  return null;
}

export function parseHostAndPortInput(
  rawHost: string,
  rawPort?: string | number
): { host: string; port: number } {
  let hostInput = rawHost.trim().replace(/^adb\s+connect\s+/i, '').trim();
  let portInput = rawPort !== undefined ? String(rawPort).trim() : '';

  // Support pasting "192.168.1.42:5555", "phone.local:5555", or "[fe80::1]:5555" directly into the IP field
  const inline = extractInlineHostPort(hostInput);
  if (inline) {
    hostInput = inline.host;
    portInput = inline.port;
  }

  hostInput = hostInput.replace(/^\[|\]$/g, '').trim();

  if (!hostInput) {
    throw new Error('Inserisci l’indirizzo IP del dispositivo Android.');
  }

  const portNum = portInput ? Number(portInput) : 5555;
  if (!Number.isInteger(portNum) || portNum < 1024 || portNum > 65535) {
    throw new Error('Inserisci una porta valida compresa tra 1024 e 65535 (es. 5555).');
  }

  return { host: hostInput, port: portNum };
}

export class WirelessAdbClient implements AdbClientLike {
  public readonly transport = 'wireless' as const;
  public readonly host: string;
  public readonly port: number;
  private sessionId: string | null = null;
  private connected = false;
  private banner = '';
  private activeClosers = new Set<() => Promise<void>>();
  private onStatus?: (status: ConnectionStatus, detail?: string) => void;
  private onDisconnect?: () => void;

  constructor(
    host: string,
    port: number,
    callbacks?: {
      onStatus?: (status: ConnectionStatus, detail?: string) => void;
      onDisconnect?: () => void;
    }
  ) {
    this.host = host;
    this.port = port;
    this.onStatus = callbacks?.onStatus;
    this.onDisconnect = callbacks?.onDisconnect;
  }

  public get isConnected(): boolean {
    return this.connected;
  }

  public get serial(): string {
    return `${this.host}:${this.port}`;
  }

  public get label(): string {
    return this.banner.match(/ro\.product\.model=([^;:]+)/)?.[1]?.trim() || `Android (${this.host})`;
  }

  public get deviceBanner(): string {
    return this.banner;
  }

  private headers(): Record<string, string> {
    const h: Record<string, string> = { 'Content-Type': 'application/json' };
    if (this.sessionId) {
      h['X-ADB-Session'] = this.sessionId;
    }
    return h;
  }

  public async connect(): Promise<{ banner: string; fingerprint: string }> {
    this.onStatus?.('connecting', `Connessione a ${this.host}:${this.port}…`);

    const connectRes = await fetch('/api/adb/wireless/connect', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ host: this.host, port: this.port }),
    });

    const connectData = (await connectRes.json().catch(() => ({}))) as {
      sessionId?: string;
      status?: 'auth' | 'connected';
      token?: string;
      banner?: string;
      error?: string;
    };

    if (!connectRes.ok || !connectData.sessionId) {
      throw new Error(
        connectData.error || `Impossibile connettersi a ${this.host}:${this.port}.`
      );
    }

    this.sessionId = connectData.sessionId;
    try {
      const keyPair = await getAdbKeyPair();

      if (connectData.status === 'connected') {
        this.banner = connectData.banner || '';
        this.connected = true;
        this.onStatus?.('connected', 'Connesso');
        return { banner: this.banner, fingerprint: keyPair.fingerprint };
      }

      // Handle ADB RSA AUTH challenge-response locally (private key never leaves browser)
      let tokenB64 = connectData.token;
      let sentPublicKey = false;

      while (tokenB64) {
        let authType: 'signature' | 'publickey';
        let payloadBytes: Uint8Array;

        if (!sentPublicKey) {
          this.onStatus?.('connecting', 'Verifica chiave RSA locale…');
          const tokenBytes = base64ToBytes(tokenB64);
          payloadBytes = keyPair.signToken(tokenBytes);
          authType = 'signature';
          sentPublicKey = true;
        } else {
          this.onStatus?.(
            'authorizing',
            'In attesa di autorizzazione: conferma "Consenti debug USB" sullo schermo del dispositivo.'
          );
          payloadBytes = keyPair.publicKeyPayload;
          authType = 'publickey';
        }

        const authRes = await fetch('/api/adb/wireless/auth', {
          method: 'POST',
          headers: this.headers(),
          body: JSON.stringify({
            type: authType,
            data: bytesToBase64(payloadBytes),
          }),
        });

        const authData = (await authRes.json().catch(() => ({}))) as {
          status?: 'auth' | 'connected';
          token?: string;
          banner?: string;
          error?: string;
        };

        if (!authRes.ok) {
          throw new Error(authData.error || 'Autorizzazione ADB wireless rifiutata.');
        }

        if (authData.status === 'connected') {
          this.banner = authData.banner || '';
          this.connected = true;
          this.onStatus?.('connected', 'Connesso');
          return { banner: this.banner, fingerprint: keyPair.fingerprint };
        }

        tokenB64 = authData.token;
      }

      throw new Error('Handshake ADB wireless incompleto.');
    } catch (err) {
      const staleId = this.sessionId;
      this.sessionId = null;
      this.connected = false;
      if (staleId) {
        void fetch('/api/adb/wireless/disconnect', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-ADB-Session': staleId,
          },
        }).catch(() => {});
      }
      throw err;
    }
  }

  public async openStream(
    service: string,
    handlers: AdbStreamHandlers
  ): Promise<AdbStreamHandle> {
    if (!this.connected || !this.sessionId) {
      throw new Error('Nessun dispositivo wireless connesso.');
    }

    const abortController = new AbortController();
    const res = await fetch('/api/adb/wireless/stream/open', {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify({ service }),
      signal: abortController.signal,
    });

    if (!res.ok || !res.body) {
      const errJson = (await res.json().catch(() => ({}))) as { error?: string };
      if (res.status === 401 && this.connected) {
        this.connected = false;
        this.onStatus?.('disconnected', 'Sessione wireless scaduta');
        this.onDisconnect?.();
      }
      throw new Error(errJson.error || 'Impossibile aprire il flusso ADB wireless.');
    }

    let streamId = 0;
    let closed = false;
    let resolveOpen!: () => void;
    const openedPromise = new Promise<void>((resolve) => {
      resolveOpen = resolve;
    });

    const closeStream = async () => {
      if (closed) return;
      closed = true;
      this.activeClosers.delete(closeStream);
      abortController.abort();
      if (streamId && this.sessionId) {
        await fetch('/api/adb/wireless/stream/close', {
          method: 'POST',
          headers: this.headers(),
          body: JSON.stringify({ streamId }),
        }).catch(() => {});
      }
      handlers.onClose?.();
    };

    this.activeClosers.add(closeStream);

    // Parse SSE stream in background
    (async () => {
      const reader = res.body!.getReader();
      const decoder = new TextDecoder('utf-8');
      let buffer = '';

      try {
        while (!closed) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');

          let separatorIdx = buffer.indexOf('\n\n');
          while (separatorIdx !== -1) {
            const rawEvent = buffer.slice(0, separatorIdx);
            buffer = buffer.slice(separatorIdx + 2);

            let eventType = 'message';
            let dataStr = '';
            for (const line of rawEvent.split('\n')) {
              if (line.startsWith(':')) continue;
              if (line.startsWith('event:')) {
                eventType = line.slice(6).trim();
              } else if (line.startsWith('data:')) {
                dataStr += line.slice(5).trim();
              }
            }

            if (dataStr) {
              try {
                const payload = JSON.parse(dataStr) as { streamId?: number; chunk?: string };
                if (eventType === 'open' && payload.streamId) {
                  streamId = payload.streamId;
                  resolveOpen();
                  handlers.onOpen?.();
                } else if (eventType === 'data' && payload.chunk) {
                  handlers.onData?.(base64ToBytes(payload.chunk));
                } else if (eventType === 'close') {
                  if (!closed) {
                    closed = true;
                    this.activeClosers.delete(closeStream);
                    handlers.onClose?.();
                  }
                  return;
                }
              } catch {
                // Ignore malformed SSE line
              }
            }

            separatorIdx = buffer.indexOf('\n\n');
          }
        }
      } catch {
        // Stream aborted or connection lost
      } finally {
        resolveOpen();
        if (!closed) {
          closed = true;
          this.activeClosers.delete(closeStream);
          handlers.onClose?.();
        }
      }
    })();

    await openedPromise;

    return {
      write: async (data: Uint8Array | string) => {
        if (closed || !streamId || !this.sessionId) return;
        const bytes = typeof data === 'string' ? textEncoder.encode(data) : data;
        const writeRes = await fetch('/api/adb/wireless/stream/write', {
          method: 'POST',
          headers: this.headers(),
          body: JSON.stringify({
            streamId,
            data: bytesToBase64(bytes),
          }),
        });
        if (writeRes.status === 401 && this.connected) {
          this.connected = false;
          this.onStatus?.('disconnected', 'Sessione wireless scaduta');
          this.onDisconnect?.();
        }
        if (!writeRes.ok && writeRes.status !== 404) {
          const errJson = (await writeRes.json().catch(() => ({}))) as { error?: string };
          throw new Error(errJson.error || 'Errore di invio dati sullo stream wireless.');
        }
      },
      close: closeStream,
    };
  }

  public async runShellStream(
    command: string,
    onChunk: (text: string) => void,
    onComplete?: () => void
  ): Promise<() => Promise<void>> {
    const decoder = new TextDecoder('utf-8', { fatal: false });
    let completed = false;

    const handle = await this.openStream(`shell:${command}`, {
      onData: (bytes) => {
        const text = decoder.decode(bytes, { stream: true });
        if (text) onChunk(text);
      },
      onClose: () => {
        if (completed) return;
        completed = true;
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

  public async execBinary(service: string, timeoutMs = 20000): Promise<Uint8Array> {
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
    let bytes = await this.execBinary('exec:screencap -p', 20000);
    if (bytes.byteLength < 8 || bytes[0] !== 0x89 || bytes[1] !== 0x50) {
      const raw = await this.execBinary('shell:screencap -p', 20000);
      const fixed: number[] = [];
      for (let i = 0; i < raw.byteLength; i += 1) {
        if (raw[i] === 0x0d && raw[i + 1] === 0x0a) continue;
        fixed.push(raw[i]);
      }
      bytes = new Uint8Array(fixed);
    }
    if (bytes.byteLength < 8 || bytes[0] !== 0x89 || bytes[1] !== 0x50) {
      throw new Error('Impossibile acquisire uno screenshot PNG valido dal dispositivo wireless.');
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
      model: this.label,
      banner: this.banner,
    });
  }

  public async disconnect(): Promise<void> {
    this.connected = false;
    for (const closer of Array.from(this.activeClosers)) {
      await closer().catch(() => {});
    }
    this.activeClosers.clear();

    if (this.sessionId) {
      await fetch('/api/adb/wireless/disconnect', {
        method: 'POST',
        headers: this.headers(),
      }).catch(() => {});
      this.sessionId = null;
    }
    this.onStatus?.('disconnected', 'Disconnesso');
  }
}
