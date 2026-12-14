export interface E2EEEnvelope {
  v: 1;
  alg: 'RSA-OAEP-256+AES-256-GCM';
  iv: string;
  wrappedKey: string;
  ciphertext: string;
}

interface WrappedPrivateKey {
  v: 1;
  kdf: 'PBKDF2-SHA256';
  iter: number;
  salt: string;
  iv: string;
  ct: string;
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export function isWebCryptoAvailable(): boolean {
  return typeof window !== 'undefined' && typeof window.crypto?.subtle !== 'undefined';
}

function toBase64(bytes: ArrayBuffer | Uint8Array): string {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let binary = '';
  for (let i = 0; i < arr.byteLength; i++) {
    binary += String.fromCharCode(arr[i]);
  }
  return btoa(binary);
}

function fromBase64(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

async function derivePassphraseKey(
  passphrase: string,
  salt: Uint8Array,
  iterations: number
): Promise<CryptoKey> {
  const baseKey = await window.crypto.subtle.importKey(
    'raw',
    textEncoder.encode(passphrase),
    'PBKDF2',
    false,
    ['deriveKey']
  );

  return window.crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: toArrayBuffer(salt), iterations, hash: 'SHA-256' },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

/** Generate an Admin RSA-OAEP-2048 keypair and wrap the private key with PBKDF2 + AES-256-GCM. */
export async function generateAdminE2EEKeypair(passphrase: string): Promise<{
  publicKeySpki: string;
  encryptedPrivateKey: string;
  privateKey: CryptoKey;
}> {
  if (!isWebCryptoAvailable()) {
    throw new Error('Web Crypto API is unavailable in this browser context.');
  }

  const keyPair = await window.crypto.subtle.generateKey(
    {
      name: 'RSA-OAEP',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['encrypt', 'decrypt']
  );

  const spki = await window.crypto.subtle.exportKey('spki', keyPair.publicKey);
  const pkcs8 = await window.crypto.subtle.exportKey('pkcs8', keyPair.privateKey);

  const salt = window.crypto.getRandomValues(new Uint8Array(16));
  const iv = window.crypto.getRandomValues(new Uint8Array(12));
  const iter = 310000;

  const wrappingKey = await derivePassphraseKey(passphrase, salt, iter);
  const ct = await window.crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: toArrayBuffer(iv) },
    wrappingKey,
    pkcs8
  );

  const wrapped: WrappedPrivateKey = {
    v: 1,
    kdf: 'PBKDF2-SHA256',
    iter,
    salt: toBase64(salt),
    iv: toBase64(iv),
    ct: toBase64(ct),
  };

  // Re-import non-extractable private key for immediate in-memory use
  const privateKey = await window.crypto.subtle.importKey(
    'pkcs8',
    pkcs8,
    { name: 'RSA-OAEP', hash: 'SHA-256' },
    false,
    ['decrypt']
  );

  return {
    publicKeySpki: toBase64(spki),
    encryptedPrivateKey: JSON.stringify(wrapped),
    privateKey,
  };
}

/** Unlock the Admin RSA-OAEP private key in memory using the Vault passphrase. */
export async function unlockAdminPrivateKey(
  encryptedPrivateKeyJson: string,
  passphrase: string
): Promise<CryptoKey> {
  if (!isWebCryptoAvailable()) {
    throw new Error('Web Crypto API is unavailable.');
  }

  const parsed = JSON.parse(encryptedPrivateKeyJson) as WrappedPrivateKey;
  if (parsed.v !== 1 || parsed.kdf !== 'PBKDF2-SHA256') {
    throw new Error('Unsupported key format.');
  }

  const salt = fromBase64(parsed.salt);
  const iv = fromBase64(parsed.iv);
  const ct = fromBase64(parsed.ct);

  const wrappingKey = await derivePassphraseKey(passphrase, salt, parsed.iter);
  const pkcs8 = await window.crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: toArrayBuffer(iv) },
    wrappingKey,
    toArrayBuffer(ct)
  );

  return window.crypto.subtle.importKey(
    'pkcs8',
    pkcs8,
    { name: 'RSA-OAEP', hash: 'SHA-256' },
    false,
    ['decrypt']
  );
}

/** Encrypt sensitive JSON payload in-browser using a random AES-256-GCM key wrapped with Admin RSA-OAEP public key. */
export async function encryptPayloadWithPublicKey(
  publicKeySpki: string,
  payload: Record<string, unknown>
): Promise<E2EEEnvelope> {
  if (!isWebCryptoAvailable()) {
    throw new Error('Web Crypto API is unavailable.');
  }

  const rsaPub = await window.crypto.subtle.importKey(
    'spki',
    toArrayBuffer(fromBase64(publicKeySpki)),
    { name: 'RSA-OAEP', hash: 'SHA-256' },
    false,
    ['encrypt']
  );

  const dek = await window.crypto.subtle.generateKey(
    { name: 'AES-GCM', length: 256 },
    true,
    ['encrypt', 'decrypt']
  );

  const iv = window.crypto.getRandomValues(new Uint8Array(12));
  const plaintext = textEncoder.encode(JSON.stringify(payload));
  const ciphertext = await window.crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: toArrayBuffer(iv) },
    dek,
    plaintext
  );

  const rawDek = await window.crypto.subtle.exportKey('raw', dek);
  const wrappedKey = await window.crypto.subtle.encrypt({ name: 'RSA-OAEP' }, rsaPub, rawDek);

  return {
    v: 1,
    alg: 'RSA-OAEP-256+AES-256-GCM',
    iv: toBase64(iv),
    wrappedKey: toBase64(wrappedKey),
    ciphertext: toBase64(ciphertext),
  };
}

/** Decrypt an E2EE envelope in-browser using the unlocked Admin private key. */
export async function decryptEnvelopeWithPrivateKey<T = Record<string, unknown>>(
  envelope: E2EEEnvelope,
  privateKey: CryptoKey
): Promise<T> {
  if (!isWebCryptoAvailable()) {
    throw new Error('Web Crypto API is unavailable.');
  }

  const rawDek = await window.crypto.subtle.decrypt(
    { name: 'RSA-OAEP' },
    privateKey,
    toArrayBuffer(fromBase64(envelope.wrappedKey))
  );

  const dek = await window.crypto.subtle.importKey(
    'raw',
    rawDek,
    { name: 'AES-GCM', length: 256 },
    false,
    ['decrypt']
  );

  const plaintext = await window.crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: toArrayBuffer(fromBase64(envelope.iv)) },
    dek,
    toArrayBuffer(fromBase64(envelope.ciphertext))
  );

  return JSON.parse(textDecoder.decode(plaintext)) as T;
}

const TOKEN_PREFIX = 'order_token:';

export function saveOrderAccessToken(orderId: string, token: string): void {
  try {
    sessionStorage.setItem(`${TOKEN_PREFIX}${orderId}`, token);
    localStorage.setItem(`${TOKEN_PREFIX}${orderId}`, token);
  } catch {
    // Ignore storage quota errors in restricted browsing modes
  }
}

export function getOrderAccessToken(orderId: string): string | null {
  try {
    if (typeof window !== 'undefined' && window.location.hash) {
      const params = new URLSearchParams(window.location.hash.replace(/^#/, ''));
      const hashToken = params.get('t');
      if (hashToken) {
        saveOrderAccessToken(orderId, hashToken);
        // Scrub token from address bar/history
        window.history.replaceState(null, '', window.location.pathname + window.location.search);
        return hashToken;
      }
    }
    return (
      sessionStorage.getItem(`${TOKEN_PREFIX}${orderId}`) ||
      localStorage.getItem(`${TOKEN_PREFIX}${orderId}`)
    );
  } catch {
    return null;
  }
}

export function maskMobileNumber(mobile: string): string {
  const digits = mobile.replace(/\D/g, '');
  if (digits.length < 4) return '**********';
  return `${'*'.repeat(Math.max(digits.length - 4, 6))}${digits.slice(-4)}`;
}
