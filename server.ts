import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import express, { type Request, type Response } from 'express';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';

// ADB TCP protocol constants
const CMD_CNXN = 0x4e584e43;
const CMD_AUTH = 0x48545541;
const CMD_OPEN = 0x4e45504f;
const CMD_OKAY = 0x59414b4f;
const CMD_CLSE = 0x45534c43;
const CMD_WRTE = 0x45545257;
const CMD_STLS = 0x534c5453;

const ADB_VERSION = 0x01000001;
const ADB_MAX_DATA = 256 * 1024;
const AUTH_TYPE_TOKEN = 1;
const AUTH_TYPE_SIGNATURE = 2;
const AUTH_TYPE_RSAPUBLICKEY = 3;

const MAX_SESSIONS = 8;
const SESSION_IDLE_MS = 10 * 60 * 1000;
const CONNECT_TIMEOUT_MS = 5000;
const HANDSHAKE_TIMEOUT_MS = 15000;
const MAX_PACKET_SIZE = 1024 * 1024;

interface AdbPacket {
  command: number;
  arg0: number;
  arg1: number;
  data: Buffer;
}

interface ActiveStream {
  localId: number;
  remoteId: number;
  ready: boolean;
  closed: boolean;
  pendingWrites: Buffer[];
  waiters: Array<() => void>;
  res: Response;
  keepAliveTimer?: NodeJS.Timeout;
}

interface TcpAdbSession {
  id: string;
  host: string;
  port: number;
  socket: net.Socket;
  rxBuffer: Buffer;
  connected: boolean;
  maxData: number;
  nextLocalId: number;
  lastActivity: number;
  streams: Map<number, ActiveStream>;
  pendingHandshakeResolve: ((pkt: AdbPacket) => void) | null;
  pendingHandshakeReject: ((err: Error) => void) | null;
  handshakeTimer: NodeJS.Timeout | null;
  destroyed: boolean;
}

const sessions = new Map<string, TcpAdbSession>();

function adbChecksum(data: Buffer): number {
  let sum = 0;
  for (let i = 0; i < data.length; i += 1) {
    sum = (sum + data[i]) >>> 0;
  }
  return sum;
}

function encodeAdbPacket(packet: AdbPacket): Buffer {
  const header = Buffer.alloc(24);
  header.writeUInt32LE(packet.command >>> 0, 0);
  header.writeUInt32LE(packet.arg0 >>> 0, 4);
  header.writeUInt32LE(packet.arg1 >>> 0, 8);
  header.writeUInt32LE(packet.data.length >>> 0, 12);
  header.writeUInt32LE(adbChecksum(packet.data) >>> 0, 16);
  header.writeUInt32LE((packet.command ^ 0xffffffff) >>> 0, 20);
  return packet.data.length > 0 ? Buffer.concat([header, packet.data]) : header;
}

function isBlockedIpAddress(rawHost: string): boolean {
  const normalized = rawHost.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!normalized || normalized === 'localhost' || normalized.endsWith('.localhost')) {
    return true;
  }

  const ipVersion = net.isIP(normalized);
  if (ipVersion === 4) {
    const octets = normalized.split('.').map(Number);
    if (octets.length !== 4 || octets.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
      return true;
    }
    const [a, b] = octets;
    // Block unspecified (0.0.0.0/8), loopback (127.0.0.0/8), link-local/cloud metadata (169.254.0.0/16), multicast (224.0.0.0/4+)
    if (a === 0 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a >= 224) return true;
    return false;
  }

  if (ipVersion === 6) {
    if (
      normalized === '::' ||
      normalized === '::1' ||
      normalized === '0:0:0:0:0:0:0:1' ||
      normalized === '0:0:0:0:0:0:0:0' ||
      normalized.startsWith('fe80:') ||
      normalized.startsWith('ff')
    ) {
      return true;
    }
    // Check IPv4-mapped IPv6 addresses (e.g. ::ffff:127.0.0.1)
    if (normalized.startsWith('::ffff:')) {
      return isBlockedIpAddress(normalized.slice(7));
    }
    return false;
  }

  // Only allow valid IPv4/IPv6 literals or simple local mDNS hostnames (*.local) without schemes/paths
  if (/^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.local$/i.test(normalized)) {
    return false;
  }

  return true;
}

function validateHostAndPort(rawHost: unknown, rawPort: unknown): {
  host: string;
  port: number;
} {
  if (typeof rawHost !== 'string' || typeof rawPort === 'undefined') {
    throw new Error('Inserisci un indirizzo IP e una porta validi.');
  }

  const host = rawHost.trim().replace(/^\[|\]$/g, '');
  if (!host || host.length > 100 || /[\s/\\?#@]/.test(host)) {
    throw new Error('Formato indirizzo IP non valido. Esempio: 192.168.1.42');
  }

  if (net.isIP(host) === 0 && !/^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.local$/i.test(host)) {
    throw new Error('Inserisci un indirizzo IPv4/IPv6 valido (es. 192.168.1.42).');
  }

  if (isBlockedIpAddress(host)) {
    throw new Error(
      'Indirizzo non consentito. Non è possibile connettersi a loopback (127.0.0.1), metadata o indirizzi riservati.'
    );
  }

  const portNum = Number(rawPort);
  if (!Number.isInteger(portNum) || portNum < 1024 || portNum > 65535) {
    throw new Error('La porta deve essere un numero intero compreso tra 1024 e 65535 (es. 5555).');
  }

  return { host, port: portNum };
}

function isAllowedAdbService(service: string): boolean {
  if (typeof service !== 'string' || service.length === 0 || service.length > 4096) {
    return false;
  }
  if (service.includes('\0')) return false;
  return (
    service.startsWith('shell:') ||
    service === 'exec:screencap -p' ||
    service === 'reboot:' ||
    service === 'reboot:bootloader' ||
    service === 'reboot:recovery' ||
    service === 'reboot:fastboot'
  );
}

const STRICT_BASE64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

function isValidBase64(value: string): boolean {
  const cleaned = value.trim();
  return cleaned.length > 0 && cleaned.length % 4 === 0 && STRICT_BASE64_RE.test(cleaned);
}

function isLikelyRemoteCloud(): boolean {
  return Boolean(
    process.env.K_SERVICE ||
      process.env.K_REVISION ||
      process.env.CLOUD_RUN_JOB ||
      process.env.FLY_APP_NAME ||
      process.env.RENDER
  );
}

function safeSocketWrite(session: TcpAdbSession, packet: AdbPacket): boolean {
  if (session.destroyed || session.socket.destroyed || !session.socket.writable) {
    return false;
  }
  try {
    session.socket.write(encodeAdbPacket(packet));
    return true;
  } catch {
    destroySession(session.id);
    return false;
  }
}

function closeActiveStream(
  session: TcpAdbSession,
  stream: ActiveStream,
  options?: { sendClse?: boolean; emitSseClose?: boolean }
): void {
  if (stream.closed) return;
  stream.closed = true;
  session.streams.delete(stream.localId);

  if (stream.keepAliveTimer) {
    clearInterval(stream.keepAliveTimer);
    stream.keepAliveTimer = undefined;
  }

  if (options?.sendClse && stream.remoteId !== 0) {
    safeSocketWrite(session, {
      command: CMD_CLSE,
      arg0: stream.localId,
      arg1: stream.remoteId,
      data: Buffer.alloc(0),
    });
  }

  const waiters = stream.waiters.splice(0);
  for (const w of waiters) w();

  if (options?.emitSseClose && !stream.res.writableEnded && !stream.res.destroyed) {
    writeSseEvent(stream.res, 'close', {});
    stream.res.end();
  }
}

function writeSseEvent(res: Response, event: string, payload: unknown): void {
  if (res.writableEnded || res.destroyed) return;
  res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
}

function destroySession(sessionId: string): void {
  const session = sessions.get(sessionId);
  if (!session || session.destroyed) return;
  session.destroyed = true;
  sessions.delete(sessionId);

  if (session.handshakeTimer) {
    clearTimeout(session.handshakeTimer);
    session.handshakeTimer = null;
  }
  if (session.pendingHandshakeReject) {
    const reject = session.pendingHandshakeReject;
    session.pendingHandshakeResolve = null;
    session.pendingHandshakeReject = null;
    reject(new Error('Connessione chiusa.'));
  }

  for (const stream of Array.from(session.streams.values())) {
    closeActiveStream(session, stream, { sendClse: false, emitSseClose: true });
  }
  session.streams.clear();
  session.socket.destroy();
}

function flushStreamWrites(session: TcpAdbSession, stream: ActiveStream): void {
  if (!stream.ready || stream.closed || stream.remoteId === 0 || stream.pendingWrites.length === 0) {
    return;
  }
  const chunk = stream.pendingWrites.shift()!;
  stream.ready = false;
  safeSocketWrite(session, {
    command: CMD_WRTE,
    arg0: stream.localId,
    arg1: stream.remoteId,
    data: chunk,
  });
}

function handleIncomingAdbPacket(session: TcpAdbSession, pkt: AdbPacket): void {
  session.lastActivity = Date.now();

  if (!session.connected) {
    if (session.pendingHandshakeResolve) {
      if (pkt.command === CMD_STLS) {
        const reject = session.pendingHandshakeReject;
        session.pendingHandshakeResolve = null;
        session.pendingHandshakeReject = null;
        if (session.handshakeTimer) {
          clearTimeout(session.handshakeTimer);
          session.handshakeTimer = null;
        }
        destroySession(session.id);
        reject?.(
          new Error(
            'Questa porta appartiene al Debug wireless con cifratura TLS (Android 11+), che richiede l’abbinamento con codice (adb pair). Per connetterti da questa console, attiva la modalità TCP/IP classica sulla porta 5555 tramite USB con "adb tcpip 5555" (o dal pulsante "Attiva TCP/IP 5555").'
          )
        );
        return;
      }

      if (pkt.command !== CMD_CNXN && pkt.command !== CMD_AUTH) {
        const reject = session.pendingHandshakeReject;
        session.pendingHandshakeResolve = null;
        session.pendingHandshakeReject = null;
        if (session.handshakeTimer) {
          clearTimeout(session.handshakeTimer);
          session.handshakeTimer = null;
        }
        destroySession(session.id);
        reject?.(
          new Error(
            'Il dispositivo remoto non risponde con un protocollo ADB valido. Verifica IP e porta (es. 5555).'
          )
        );
        return;
      }

      const resolve = session.pendingHandshakeResolve;
      session.pendingHandshakeResolve = null;
      session.pendingHandshakeReject = null;
      if (session.handshakeTimer) {
        clearTimeout(session.handshakeTimer);
        session.handshakeTimer = null;
      }
      resolve(pkt);
    }
    return;
  }

  if (pkt.command === CMD_OKAY) {
    const stream = session.streams.get(pkt.arg1);
    if (!stream || stream.closed) return;
    stream.remoteId = pkt.arg0;
    stream.ready = true;
    flushStreamWrites(session, stream);
    const waiters = stream.waiters.splice(0);
    for (const w of waiters) w();
    return;
  }

  if (pkt.command === CMD_WRTE) {
    const stream = session.streams.get(pkt.arg1);
    if (!stream || stream.closed) {
      safeSocketWrite(session, {
        command: CMD_CLSE,
        arg0: pkt.arg1,
        arg1: pkt.arg0,
        data: Buffer.alloc(0),
      });
      return;
    }
    if (pkt.data.length > 0) {
      writeSseEvent(stream.res, 'data', { chunk: pkt.data.toString('base64') });
    }
    safeSocketWrite(session, {
      command: CMD_OKAY,
      arg0: stream.localId,
      arg1: stream.remoteId || pkt.arg0,
      data: Buffer.alloc(0),
    });
    return;
  }

  if (pkt.command === CMD_CLSE) {
    const stream = session.streams.get(pkt.arg1);
    if (!stream) return;
    closeActiveStream(session, stream, { sendClse: true, emitSseClose: true });
  }
}

function attachSocketParser(session: TcpAdbSession): void {
  session.socket.on('data', (chunk: Buffer) => {
    session.rxBuffer = Buffer.concat([session.rxBuffer, chunk]);
    while (session.rxBuffer.length >= 24) {
      const command = session.rxBuffer.readUInt32LE(0);
      const arg0 = session.rxBuffer.readUInt32LE(4);
      const arg1 = session.rxBuffer.readUInt32LE(8);
      const dataLength = session.rxBuffer.readUInt32LE(12);
      const magic = session.rxBuffer.readUInt32LE(20);

      if (((command ^ 0xffffffff) >>> 0) !== magic || dataLength > MAX_PACKET_SIZE) {
        const reject = session.pendingHandshakeReject;
        session.pendingHandshakeResolve = null;
        session.pendingHandshakeReject = null;
        destroySession(session.id);
        reject?.(
          new Error(
            'Risposta non valida dal dispositivo remoto. Assicurati che sulla porta indicata sia attivo ADB wireless.'
          )
        );
        return;
      }

      if (session.rxBuffer.length < 24 + dataLength) {
        break;
      }

      const data = session.rxBuffer.subarray(24, 24 + dataLength);
      session.rxBuffer = session.rxBuffer.subarray(24 + dataLength);
      handleIncomingAdbPacket(session, {
        command,
        arg0,
        arg1,
        data: Buffer.from(data),
      });
    }
  });

  session.socket.on('close', () => {
    destroySession(session.id);
  });

  session.socket.on('error', () => {
    destroySession(session.id);
  });
}

function waitForHandshakePacket(session: TcpAdbSession, timeoutMs = HANDSHAKE_TIMEOUT_MS): Promise<AdbPacket> {
  return new Promise((resolve, reject) => {
    session.pendingHandshakeResolve = resolve;
    session.pendingHandshakeReject = reject;
    session.handshakeTimer = setTimeout(() => {
      session.pendingHandshakeResolve = null;
      session.pendingHandshakeReject = null;
      destroySession(session.id);
      reject(
        new Error(
          'Timeout durante la risposta ADB. Verifica di aver autorizzato il debug sul telefono.'
        )
      );
    }, timeoutMs);
  });
}

function getSessionFromHeader(req: Request): TcpAdbSession | null {
  const headerVal = req.header('x-adb-session');
  if (!headerVal || !/^[a-f0-9]{64}$/.test(headerVal)) {
    return null;
  }
  const session = sessions.get(headerVal);
  if (!session || session.destroyed) return null;
  session.lastActivity = Date.now();
  return session;
}

// Periodically reap idle sessions
setInterval(() => {
  const now = Date.now();
  for (const [id, session] of sessions.entries()) {
    if (now - session.lastActivity > SESSION_IDLE_MS) {
      destroySession(id);
    }
  }
}, 60 * 1000).unref();

async function startServer(): Promise<void> {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '64kb' }));

  // Lightweight capability check for the wireless UI
  app.get('/api/adb/wireless/status', (_req: Request, res: Response) => {
    res.json({
      bridgeActive: true,
      likelyRemoteCloud: isLikelyRemoteCloud(),
      activeSessions: sessions.size,
      maxSessions: MAX_SESSIONS,
    });
  });

  // Connect to Android device over ADB TCP/IP
  app.post('/api/adb/wireless/connect', async (req: Request, res: Response) => {
    let createdSessionId: string | null = null;
    try {
      if (sessions.size >= MAX_SESSIONS) {
        res.status(429).json({
          error: 'Troppe sessioni wireless attive contemporaneamente. Chiudine una e riprova.',
        });
        return;
      }

      const { host, port } = validateHostAndPort(req.body?.host, req.body?.port);

      const socket = await new Promise<net.Socket>((resolve, reject) => {
        const s = net.createConnection({ host, port });
        const timer = setTimeout(() => {
          s.destroy();
          const cloudHint = isLikelyRemoteCloud()
            ? ' Stai usando l’app in ambiente cloud remoto: il server non può raggiungere gli IP privati della tua rete Wi-Fi (es. 192.168.x.x). Esegui l’app in locale sul tuo PC (npm run dev) oppure usa la connessione USB WebUSB.'
            : ' Assicurati che PC e telefono siano sulla stessa rete Wi-Fi e che la porta TCP/IP sia aperta.';
          reject(new Error(`Impossibile raggiungere ${host}:${port} entro 5 secondi.${cloudHint}`));
        }, CONNECT_TIMEOUT_MS);

        s.once('connect', () => {
          clearTimeout(timer);
          s.setNoDelay(true);
          s.setKeepAlive(true, 15000);
          resolve(s);
        });
        s.once('error', (err: NodeJS.ErrnoException) => {
          clearTimeout(timer);
          s.destroy();
          if (err.code === 'ECONNREFUSED') {
            reject(
              new Error(
                `Connessione rifiutata su ${host}:${port}. Verifica che ADB TCP/IP sia attivo su questa porta (es. "adb tcpip ${port}").`
              )
            );
          } else if (err.code === 'ENOTFOUND') {
            reject(
              new Error(
                `Impossibile risolvere il nome host "${host}". Prova a inserire direttamente l’indirizzo IP numerico (es. 192.168.1.42).`
              )
            );
          } else if (err.code === 'EHOSTUNREACH' || err.code === 'ENETUNREACH') {
            reject(
              new Error(
                `Rete non raggiungibile verso ${host}:${port}. Assicurati che dispositivo e host siano sulla stessa rete locale.`
              )
            );
          } else if (err.code === 'ETIMEDOUT') {
            reject(
              new Error(
                `Timeout di connessione verso ${host}:${port}. Verifica firewall, isolamento Wi-Fi del router e che l’app sia in esecuzione sulla stessa rete del dispositivo.`
              )
            );
          } else {
            reject(new Error(`Errore di rete verso ${host}:${port} (${err.code || err.message}).`));
          }
        });
      });

      const sessionId = crypto.randomBytes(32).toString('hex');
      createdSessionId = sessionId;
      const session: TcpAdbSession = {
        id: sessionId,
        host,
        port,
        socket,
        rxBuffer: Buffer.alloc(0),
        connected: false,
        maxData: ADB_MAX_DATA,
        nextLocalId: 1,
        lastActivity: Date.now(),
        streams: new Map(),
        pendingHandshakeResolve: null,
        pendingHandshakeReject: null,
        handshakeTimer: null,
        destroyed: false,
      };
      sessions.set(sessionId, session);
      attachSocketParser(session);

      const handshakePromise = waitForHandshakePacket(session, 5000);
      const wrote = safeSocketWrite(session, {
        command: CMD_CNXN,
        arg0: ADB_VERSION,
        arg1: ADB_MAX_DATA,
        // Do not advertise shell_v2 because this bridge streams raw shell: bytes
        data: Buffer.from('host::features=cmd\0', 'utf8'),
      });
      if (!wrote) {
        throw new Error('Impossibile inviare il pacchetto iniziale ADB al dispositivo.');
      }

      const pkt = await handshakePromise;
      if (pkt.command === CMD_AUTH && pkt.arg0 === AUTH_TYPE_TOKEN) {
        res.json({
          sessionId,
          status: 'auth',
          token: pkt.data.toString('base64'),
          host,
          port,
        });
        return;
      }

      if (pkt.command === CMD_CNXN) {
        session.connected = true;
        session.maxData = Math.min(ADB_MAX_DATA, pkt.arg1 > 0 ? pkt.arg1 : ADB_MAX_DATA);
        const banner = pkt.data.toString('utf8').replace(/\0+$/, '');
        res.json({
          sessionId,
          status: 'connected',
          banner,
          host,
          port,
        });
        return;
      }

      destroySession(sessionId);
      createdSessionId = null;
      res.status(502).json({ error: 'Risposta inattesa dal demone ADB.' });
    } catch (err) {
      if (createdSessionId) {
        destroySession(createdSessionId);
      }
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Connessione wireless fallita.',
      });
    }
  });

  // Forward client-signed RSA token or public key payload
  app.post('/api/adb/wireless/auth', async (req: Request, res: Response) => {
    const session = getSessionFromHeader(req);
    if (!session || session.socket.destroyed) {
      res.status(401).json({ error: 'Sessione wireless scaduta o non valida.' });
      return;
    }

    if (session.connected) {
      res.status(400).json({ error: 'Sessione wireless già autenticata.' });
      return;
    }

    const type = req.body?.type;
    const dataB64 = req.body?.data;
    if (
      (type !== 'signature' && type !== 'publickey') ||
      typeof dataB64 !== 'string' ||
      !isValidBase64(dataB64)
    ) {
      res.status(400).json({ error: 'Parametri di autenticazione non validi.' });
      return;
    }

    const payload = Buffer.from(dataB64.trim(), 'base64');
    if (payload.length === 0 || payload.length > 4096) {
      res.status(400).json({ error: 'Dimensione chiave o firma non valida.' });
      return;
    }

    try {
      // Allow extra time when waiting for user to tap "Allow" on Android screen
      const waitMs = type === 'publickey' ? 45000 : 8000;
      const handshakePromise = waitForHandshakePacket(session, waitMs);

      const wrote = safeSocketWrite(session, {
        command: CMD_AUTH,
        arg0: type === 'signature' ? AUTH_TYPE_SIGNATURE : AUTH_TYPE_RSAPUBLICKEY,
        arg1: 0,
        data: payload,
      });
      if (!wrote) {
        destroySession(session.id);
        throw new Error('Connessione interrotta dal dispositivo durante l’autenticazione.');
      }

      const pkt = await handshakePromise;
      if (pkt.command === CMD_AUTH && pkt.arg0 === AUTH_TYPE_TOKEN) {
        res.json({
          status: 'auth',
          token: pkt.data.toString('base64'),
        });
        return;
      }

      if (pkt.command === CMD_CNXN) {
        session.connected = true;
        session.maxData = Math.min(ADB_MAX_DATA, pkt.arg1 > 0 ? pkt.arg1 : ADB_MAX_DATA);
        const banner = pkt.data.toString('utf8').replace(/\0+$/, '');
        res.json({
          status: 'connected',
          banner,
        });
        return;
      }

      destroySession(session.id);
      res.status(502).json({ error: 'Autenticazione ADB rifiutata dal dispositivo.' });
    } catch (err) {
      destroySession(session.id);
      res.status(408).json({
        error: err instanceof Error ? err.message : 'Autorizzazione wireless scaduta.',
      });
    }
  });

  // Open an ADB stream and relay chunks in real time over SSE
  app.post('/api/adb/wireless/stream/open', (req: Request, res: Response) => {
    const session = getSessionFromHeader(req);
    if (!session || !session.connected || session.socket.destroyed) {
      if (session) destroySession(session.id);
      res.status(401).json({ error: 'Nessuna sessione wireless attiva.' });
      return;
    }

    const service = req.body?.service;
    if (typeof service !== 'string' || !isAllowedAdbService(service)) {
      res.status(400).json({ error: 'Servizio ADB richiesto non consentito.' });
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const localId = session.nextLocalId++;
    const keepAliveTimer = setInterval(() => {
      if (res.writableEnded || res.destroyed) {
        clearInterval(keepAliveTimer);
        return;
      }
      res.write(': keepalive\n\n');
    }, 20000);
    keepAliveTimer.unref();

    const stream: ActiveStream = {
      localId,
      remoteId: 0,
      ready: false,
      closed: false,
      pendingWrites: [],
      waiters: [],
      res,
      keepAliveTimer,
    };
    session.streams.set(localId, stream);

    writeSseEvent(res, 'open', { streamId: localId });

    const wrote = safeSocketWrite(session, {
      command: CMD_OPEN,
      arg0: localId,
      arg1: 0,
      data: Buffer.from(`${service}\0`, 'utf8'),
    });
    if (!wrote) {
      closeActiveStream(session, stream, { sendClse: false, emitSseClose: true });
      return;
    }

    // IMPORTANT: listen to res 'close' (not req 'close', which fires immediately after JSON body ends)
    res.on('close', () => {
      if (!res.writableEnded) {
        closeActiveStream(session, stream, { sendClse: true, emitSseClose: false });
      }
    });
  });

  app.post('/api/adb/wireless/stream/write', async (req: Request, res: Response) => {
    const session = getSessionFromHeader(req);
    if (!session || !session.connected || session.socket.destroyed) {
      res.status(401).json({ error: 'Sessione wireless non attiva.' });
      return;
    }

    const streamId = Number(req.body?.streamId);
    const dataB64 = req.body?.data;
    const stream = session.streams.get(streamId);
    if (!stream || stream.closed || typeof dataB64 !== 'string' || (dataB64.length > 0 && !isValidBase64(dataB64))) {
      res.status(404).json({ error: 'Stream non trovato o chiuso.' });
      return;
    }

    const bytes = dataB64.length > 0 ? Buffer.from(dataB64.trim(), 'base64') : Buffer.alloc(0);
    if (bytes.length > 64 * 1024) {
      res.status(400).json({ error: 'Payload troppo grande.' });
      return;
    }

    const chunkSize = Math.max(1024, session.maxData);
    for (let offset = 0; offset < bytes.length; offset += chunkSize) {
      if (stream.closed) break;
      if (!stream.ready) {
        const ok = await new Promise<boolean>((resolve) => {
          const timer = setTimeout(() => {
            const idx = stream.waiters.indexOf(onReady);
            if (idx >= 0) stream.waiters.splice(idx, 1);
            resolve(false);
          }, 10000);
          const onReady = () => {
            clearTimeout(timer);
            resolve(!stream.closed);
          };
          stream.waiters.push(onReady);
        });
        if (!ok) {
          res.status(408).json({ error: 'Timeout in attesa che lo stream wireless sia pronto.' });
          return;
        }
      }
      if (stream.closed) break;
      stream.pendingWrites.push(bytes.subarray(offset, offset + chunkSize));
      flushStreamWrites(session, stream);
    }

    res.json({ ok: true });
  });

  app.post('/api/adb/wireless/stream/close', (req: Request, res: Response) => {
    const session = getSessionFromHeader(req);
    if (!session) {
      res.json({ ok: true });
      return;
    }
    const streamId = Number(req.body?.streamId);
    const stream = session.streams.get(streamId);
    if (stream) {
      closeActiveStream(session, stream, { sendClse: true, emitSseClose: true });
    }
    res.json({ ok: true });
  });

  app.post('/api/adb/wireless/disconnect', (req: Request, res: Response) => {
    const session = getSessionFromHeader(req);
    if (session) {
      destroySession(session.id);
    }
    res.json({ ok: true });
  });

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Not Found');
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`ADB Console server listening on http://localhost:${PORT}`);
  });
}

void startServer();
