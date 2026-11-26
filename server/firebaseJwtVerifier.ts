import crypto from 'node:crypto';

export interface VerifiedFirebaseJwt {
  uid: string;
  email?: string;
  signInProvider?: string;
  aud: string;
  iss: string;
  exp: number;
  iat: number;
}

const GOOGLE_SECURETOKEN_CERTS_URL =
  'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';

let cachedCerts: Record<string, string> | null = null;
let cachedCertsExpiresAt = 0;

function decodeBase64UrlToBuffer(segment: string): Buffer {
  const padded = segment.replace(/-/g, '+').replace(/_/g, '/');
  const mod = padded.length % 4;
  const normalized = mod === 0 ? padded : padded + '='.repeat(4 - mod);
  return Buffer.from(normalized, 'base64');
}

function parseMaxAgeSeconds(cacheControl: string | null): number {
  if (!cacheControl) return 3600;
  const match = cacheControl.match(/max-age=(\d+)/i);
  const val = match ? Number(match[1]) : 3600;
  return Number.isFinite(val) && val > 60 ? Math.min(val, 86400) : 3600;
}

export async function fetchGooglePublicCerts(forceRefresh = false): Promise<Record<string, string>> {
  const now = Date.now();
  if (!forceRefresh && cachedCerts && now < cachedCertsExpiresAt) {
    return cachedCerts;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const resp = await fetch(GOOGLE_SECURETOKEN_CERTS_URL, {
      method: 'GET',
      signal: controller.signal,
    });
    if (!resp.ok) {
      throw new Error(`Gagal mengambil sertifikat publik Google (HTTP ${resp.status}).`);
    }
    const certs = (await resp.json()) as Record<string, string>;
    const maxAgeSec = parseMaxAgeSeconds(resp.headers.get('cache-control'));
    cachedCerts = certs;
    cachedCertsExpiresAt = now + maxAgeSec * 1000;
    return certs;
  } finally {
    clearTimeout(timer);
  }
}

export function verifyFirebaseIdTokenWithCerts(
  token: string,
  projectId: string,
  certs: Record<string, string>,
  nowSec = Math.floor(Date.now() / 1000),
  options?: { allowAnonymous?: boolean }
): VerifiedFirebaseJwt {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) {
    throw new Error('Format JWT Firebase ID Token tidak valid.');
  }

  const [headerB64, payloadB64, signatureB64] = parts;
  let header: any;
  let payload: any;
  try {
    header = JSON.parse(decodeBase64UrlToBuffer(headerB64).toString('utf8'));
    payload = JSON.parse(decodeBase64UrlToBuffer(payloadB64).toString('utf8'));
  } catch {
    throw new Error('Header atau payload JWT tidak dapat didekode.');
  }

  if (header?.alg !== 'RS256' || typeof header?.kid !== 'string' || !header.kid) {
    throw new Error('Algoritma atau key ID JWT tidak didukung.');
  }

  const publicCertPem = certs[header.kid];
  if (!publicCertPem) {
    throw new Error('CERT_KID_NOT_FOUND');
  }

  const verifier = crypto.createVerify('RSA-SHA256');
  verifier.update(`${headerB64}.${payloadB64}`);
  verifier.end();
  const signature = decodeBase64UrlToBuffer(signatureB64);

  if (!verifier.verify(publicCertPem, signature)) {
    throw new Error('Tanda tangan digital JWT tidak valid.');
  }

  const expectedIssuer = `https://securetoken.google.com/${projectId}`;
  if (payload?.aud !== projectId) {
    throw new Error('Audience JWT tidak cocok dengan Firebase project.');
  }
  if (payload?.iss !== expectedIssuer) {
    throw new Error('Issuer JWT tidak valid.');
  }
  if (typeof payload?.sub !== 'string' || payload.sub.trim().length === 0 || payload.sub.length > 128) {
    throw new Error('Subject (UID) JWT tidak valid.');
  }
  if (typeof payload?.exp !== 'number' || payload.exp <= nowSec) {
    throw new Error('Firebase ID Token sudah kedaluwarsa.');
  }
  if (typeof payload?.iat !== 'number' || payload.iat > nowSec + 300) {
    throw new Error('Waktu terbit (iat) Firebase ID Token tidak valid.');
  }
  if (typeof payload?.auth_time === 'number' && payload.auth_time > nowSec + 300) {
    throw new Error('Waktu autentikasi (auth_time) JWT tidak valid.');
  }

  const signInProvider = payload?.firebase?.sign_in_provider;
  if (!options?.allowAnonymous && signInProvider === 'anonymous') {
    throw new Error('Akun pengunjung anonim tidak diizinkan mengakses endpoint pemilik.');
  }

  return {
    uid: payload.sub,
    email: typeof payload.email === 'string' ? payload.email : undefined,
    signInProvider: typeof signInProvider === 'string' ? signInProvider : undefined,
    aud: payload.aud,
    iss: payload.iss,
    exp: payload.exp,
    iat: payload.iat,
  };
}

export async function verifyFirebaseIdToken(
  token: string,
  projectId: string,
  options?: { allowAnonymous?: boolean }
): Promise<VerifiedFirebaseJwt> {
  let certs = await fetchGooglePublicCerts(false);
  try {
    return verifyFirebaseIdTokenWithCerts(token, projectId, certs, Math.floor(Date.now() / 1000), options);
  } catch (err: any) {
    if (err?.message === 'CERT_KID_NOT_FOUND') {
      certs = await fetchGooglePublicCerts(true);
      return verifyFirebaseIdTokenWithCerts(token, projectId, certs, Math.floor(Date.now() / 1000), options);
    }
    throw err;
  }
}
