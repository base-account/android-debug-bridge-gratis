const STORAGE_KEY = 'adb_console_rsa_jwk_v1';

const SHA1_DIGEST_INFO = new Uint8Array([
  0x30, 0x21, 0x30, 0x09, 0x06, 0x05, 0x2b, 0x0e, 0x03, 0x02, 0x1a, 0x05, 0x00, 0x04, 0x14,
]);

export interface AdbRsaKeyPair {
  publicKeyPayload: Uint8Array;
  signToken: (token: Uint8Array) => Uint8Array;
  fingerprint: string;
}

function base64UrlToBytes(input: string): Uint8Array {
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function bytesToBigInt(bytes: Uint8Array): bigint {
  let result = 0n;
  for (let i = 0; i < bytes.length; i += 1) {
    result = (result << 8n) | BigInt(bytes[i]);
  }
  return result;
}

function bigIntToFixedBytesLE(value: bigint, length: number): Uint8Array {
  const out = new Uint8Array(length);
  let remaining = value;
  for (let i = 0; i < length; i += 1) {
    out[i] = Number(remaining & 0xffn);
    remaining >>= 8n;
  }
  return out;
}

function bigIntToFixedBytesBE(value: bigint, length: number): Uint8Array {
  const out = new Uint8Array(length);
  let remaining = value;
  for (let i = length - 1; i >= 0; i -= 1) {
    out[i] = Number(remaining & 0xffn);
    remaining >>= 8n;
  }
  return out;
}

function modPow(base: bigint, exponent: bigint, modulus: bigint): bigint {
  if (modulus === 1n) return 0n;
  let result = 1n;
  let b = ((base % modulus) + modulus) % modulus;
  let e = exponent;
  while (e > 0n) {
    if (e & 1n) {
      result = (result * b) % modulus;
    }
    e >>= 1n;
    b = (b * b) % modulus;
  }
  return result;
}

function modInverse(a: bigint, m: bigint): bigint {
  let oldR = ((a % m) + m) % m;
  let r = m;
  let oldS = 1n;
  let s = 0n;

  while (r !== 0n) {
    const q = oldR / r;
    [oldR, r] = [r, oldR - q * r];
    [oldS, s] = [s, oldS - q * s];
  }

  return ((oldS % m) + m) % m;
}

function encodeBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

/**
 * Serializes a 2048-bit RSA public key into Android's 524-byte RSAPublicKey struct
 * and formats it as the null-terminated payload sent in AUTH(RSAPUBLICKEY).
 */
function buildAndroidPublicKeyPayload(n: bigint, e: bigint): Uint8Array {
  const modulusWords = 64;
  const modulusBytes = 256;
  const base32 = 1n << 32n;
  const n0 = n & 0xffffffffn;
  const n0inv = (base32 - modInverse(n0, base32)) % base32;
  const r = 1n << 2048n;
  const rr = (r * r) % n;

  const struct = new Uint8Array(524);
  const view = new DataView(struct.buffer);
  view.setUint32(0, modulusWords, true);
  view.setUint32(4, Number(n0inv), true);
  struct.set(bigIntToFixedBytesLE(n, modulusBytes), 8);
  struct.set(bigIntToFixedBytesLE(rr, modulusBytes), 264);
  view.setUint32(520, Number(e), true);

  const encoded = `${encodeBase64(struct)} web-adb@browser\0`;
  return new TextEncoder().encode(encoded);
}

async function computeFingerprint(bytes: Uint8Array): Promise<string> {
  const bufferCopy = new Uint8Array(bytes).buffer;
  const digest = await crypto.subtle.digest('SHA-256', bufferCopy);
  const view = new Uint8Array(digest).slice(0, 8);
  return Array.from(view)
    .map((b) => b.toString(16).toUpperCase().padStart(2, '0'))
    .join(':');
}

function buildPkcs1Sha1Block(token: Uint8Array, blockLength = 256): Uint8Array {
  if (token.length !== 20) {
    throw new Error(`Lunghezza token ADB non valida: ${token.length}`);
  }
  const block = new Uint8Array(blockLength);
  block[0] = 0x00;
  block[1] = 0x01;
  const padEnd = blockLength - 1 - SHA1_DIGEST_INFO.length - token.length;
  for (let i = 2; i < padEnd; i += 1) {
    block[i] = 0xff;
  }
  block[padEnd] = 0x00;
  block.set(SHA1_DIGEST_INFO, padEnd + 1);
  block.set(token, padEnd + 1 + SHA1_DIGEST_INFO.length);
  return block;
}

async function loadOrCreateJwk(): Promise<JsonWebKey> {
  try {
    const cached = localStorage.getItem(STORAGE_KEY);
    if (cached) {
      const parsed = JSON.parse(cached) as JsonWebKey;
      if (parsed.n && parsed.e && parsed.p && parsed.q && parsed.dp && parsed.dq && parsed.qi) {
        return parsed;
      }
    }
  } catch {
    // Fallback to generating a fresh keypair
  }

  const keyPair = await crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-1',
    },
    true,
    ['sign', 'verify']
  );

  const jwk = await crypto.subtle.exportKey('jwk', keyPair.privateKey);
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(jwk));
  } catch {
    // Storage quota or privacy mode; key remains active for this session
  }
  return jwk;
}

let cachedKeyPromise: Promise<AdbRsaKeyPair> | null = null;

export function getAdbKeyPair(): Promise<AdbRsaKeyPair> {
  if (!cachedKeyPromise) {
    cachedKeyPromise = (async () => {
      const jwk = await loadOrCreateJwk();
      const n = bytesToBigInt(base64UrlToBytes(jwk.n!));
      const e = bytesToBigInt(base64UrlToBytes(jwk.e!));
      const p = bytesToBigInt(base64UrlToBytes(jwk.p!));
      const q = bytesToBigInt(base64UrlToBytes(jwk.q!));
      const dp = bytesToBigInt(base64UrlToBytes(jwk.dp!));
      const dq = bytesToBigInt(base64UrlToBytes(jwk.dq!));
      const qi = bytesToBigInt(base64UrlToBytes(jwk.qi!));

      const publicKeyPayload = buildAndroidPublicKeyPayload(n, e);
      const fingerprint = await computeFingerprint(publicKeyPayload);

      const signToken = (token: Uint8Array): Uint8Array => {
        const padded = buildPkcs1Sha1Block(token, 256);
        const m = bytesToBigInt(padded);
        const m1 = modPow(m, dp, p);
        const m2 = modPow(m, dq, q);
        const diff = (((m1 - m2) % p) + p) % p;
        const h = (qi * diff) % p;
        const signature = m2 + h * q;
        return bigIntToFixedBytesBE(signature, 256);
      };

      return { publicKeyPayload, signToken, fingerprint };
    })().catch((err) => {
      cachedKeyPromise = null;
      throw err;
    });
  }
  return cachedKeyPromise;
}

export function resetAdbKeyPair(): void {
  cachedKeyPromise = null;
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}
