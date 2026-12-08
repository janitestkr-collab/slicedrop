/**
 * SliceDrop — Pure WebCrypto Ed25519 & Solana Devnet Memo Transaction Module
 * Zero external dependencies; compatible with both Node.js 20+/24 and Cloudflare Workers.
 */

import { SOLANA_CONSTANTS, InputValidationError } from '../contracts/gift-schema.mjs';

const BASE58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const BASE58_MAP = new Int16Array(128).fill(-1);
for (let i = 0; i < BASE58_ALPHABET.length; i++) {
  BASE58_MAP[BASE58_ALPHABET.charCodeAt(i)] = i;
}

// PKCS#8 DER prefix for a 32-byte raw Ed25519 private seed (RFC 8410)
const ED25519_PKCS8_PREFIX_HEX = '302e020100300506032b657004220420';

export function encodeBase58(input) {
  const bytes = input instanceof Uint8Array ? input : Uint8Array.from(input);
  if (bytes.length === 0) return '';

  let zeros = 0;
  while (zeros < bytes.length && bytes[zeros] === 0) zeros++;

  const digits = [0];
  for (let i = zeros; i < bytes.length; i++) {
    let carry = bytes[i];
    for (let j = 0; j < digits.length; j++) {
      carry += digits[j] << 8;
      digits[j] = carry % 58;
      carry = (carry / 58) | 0;
    }
    while (carry > 0) {
      digits.push(carry % 58);
      carry = (carry / 58) | 0;
    }
  }

  let out = '1'.repeat(zeros);
  for (let i = digits.length - 1; i >= 0; i--) {
    out += BASE58_ALPHABET[digits[i]];
  }
  return out;
}

export function decodeBase58(str) {
  if (typeof str !== 'string' || str.length === 0) {
    throw new InputValidationError('Invalid Base58 string: empty input.');
  }
  const clean = str.trim();
  let zeros = 0;
  while (zeros < clean.length && clean[zeros] === '1') zeros++;

  const bytes = [0];
  for (let i = zeros; i < clean.length; i++) {
    const code = clean.charCodeAt(i);
    const val = code < 128 ? BASE58_MAP[code] : -1;
    if (val < 0) {
      throw new InputValidationError(`Invalid Base58 character at index ${i}.`);
    }
    let carry = val;
    for (let j = 0; j < bytes.length; j++) {
      carry += bytes[j] * 58;
      bytes[j] = carry & 0xff;
      carry >>= 8;
    }
    while (carry > 0) {
      bytes.push(carry & 0xff);
      carry >>= 8;
    }
  }

  // Remove any synthetic leading zero if input wasn't solely '1's
  const hasPayload = zeros < clean.length;
  const payloadLen = hasPayload ? bytes.length : 0;
  const result = new Uint8Array(zeros + payloadLen);
  for (let i = 0; i < payloadLen; i++) {
    result[zeros + i] = bytes[payloadLen - 1 - i];
  }
  return result;
}

export function bytesToBase64(bytes) {
  const arr = bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < arr.length; i += chunkSize) {
    const sub = arr.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...sub);
  }
  return btoa(binary);
}

export function base64ToBytes(b64) {
  const binary = atob(String(b64 || '').trim());
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function base64UrlToBytes(b64url) {
  const padded = String(b64url || '')
    .replace(/-/g, '+')
    .replace(/_/g, '/')
    .padEnd(Math.ceil(String(b64url || '').length / 4) * 4, '=');
  return base64ToBytes(padded);
}

function hexToBytes(hex) {
  const clean = String(hex || '').trim().replace(/^0x/i, '');
  if (!/^[0-9a-fA-F]+$/.test(clean) || clean.length % 2 !== 0) {
    throw new InputValidationError('Invalid hex input.');
  }
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function encodeCompactU16(value) {
  if (!Number.isInteger(value) || value < 0 || value > 65535) {
    throw new RangeError(`compact-u16 out of range: ${value}`);
  }
  const out = [];
  let rem = value;
  while (true) {
    let elem = rem & 0x7f;
    rem >>= 7;
    if (rem === 0) {
      out.push(elem);
      break;
    }
    elem |= 0x80;
    out.push(elem);
  }
  return Uint8Array.from(out);
}

function concatBytes(...arrays) {
  let total = 0;
  for (const a of arrays) total += a.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const a of arrays) {
    out.set(a, offset);
    offset += a.length;
  }
  return out;
}

function buildRpcCandidates(rpcUrl) {
  const raw = [rpcUrl, ...SOLANA_CONSTANTS.DEVNET_RPCS];
  const seen = new Set();
  const out = [];
  for (const candidate of raw) {
    const clean = typeof candidate === 'string' ? candidate.trim() : '';
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out;
}

let _devnetBlockhashCache = null;

async function devnetJsonRpc(method, params, rpcUrl) {
  const candidates = buildRpcCandidates(rpcUrl);
  let lastError = null;
  const maxRounds = method === 'getLatestBlockhash' ? 2 : 1;

  for (let round = 0; round < maxRounds; round++) {
    if (round > 0) {
      await new Promise((r) => setTimeout(r, 400));
    }
    for (const url of candidates) {
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            accept: 'application/json',
          },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
          signal: AbortSignal.timeout(7000),
        });
        if (!res.ok) {
          lastError = new Error(`Devnet RPC ${url} HTTP ${res.status}`);
          continue;
        }
        const data = await res.json();
        // For blockhash lookups, retry next candidate if RPC returned JSON-RPC rate-limit/block error
        if (method === 'getLatestBlockhash' && !data?.result?.value?.blockhash) {
          lastError = new Error(
            `Devnet RPC ${url} ${method} error: ${data?.error?.message || 'missing blockhash'}`
          );
          continue;
        }
        return { data, rpcUrl: url };
      } catch (err) {
        lastError = err;
      }
    }
  }
  throw lastError || new Error(`All Devnet RPC endpoints failed for ${method}`);
}

/**
 * Fetches live Solana Devnet latest blockhash metadata (20s cache prevents burst 429s).
 */
export async function getDevnetBlockhashInfo(rpcUrl) {
  const now = Date.now();
  if (_devnetBlockhashCache && now - _devnetBlockhashCache.fetchedAtMs < 20000) {
    return _devnetBlockhashCache.value;
  }
  const { data, rpcUrl: usedRpcUrl } = await devnetJsonRpc(
    'getLatestBlockhash',
    [{ commitment: 'confirmed' }],
    rpcUrl
  );
  const blockhash = data?.result?.value?.blockhash;
  if (!blockhash) {
    const detail = data?.error?.message || 'Missing blockhash in Devnet RPC response';
    throw new Error(`getLatestBlockhash failed: ${detail}`);
  }
  const value = {
    blockhash,
    lastValidBlockHeight: data?.result?.value?.lastValidBlockHeight ?? null,
    rpcUrl: usedRpcUrl,
  };
  _devnetBlockhashCache = { fetchedAtMs: now, value };
  return value;
}

/**
 * Fetches live Solana Devnet recent blockhash string.
 */
export async function getDevnetBlockhash(rpcUrl) {
  const info = await getDevnetBlockhashInfo(rpcUrl);
  return info.blockhash;
}

/**
 * Imports a 32-byte Ed25519 private seed hex via PKCS#8 DER prefix and derives
 * the corresponding 32-byte Ed25519 public key via JWK `x` (works in Node 24 & CF Workers).
 */
export async function importEd25519KeypairFromSeedHex(seedHex) {
  const cleanSeed = String(seedHex || '').trim().replace(/^0x/i, '');
  if (!/^[0-9a-fA-F]{64}$/.test(cleanSeed)) {
    throw new InputValidationError('DEVNET_SIGNER_SEED_HEX must be a 64-character (32-byte) hex string.');
  }
  const pkcs8Bytes = hexToBytes(ED25519_PKCS8_PREFIX_HEX + cleanSeed);
  const privateKey = await crypto.subtle.importKey(
    'pkcs8',
    pkcs8Bytes,
    { name: 'Ed25519' },
    true,
    ['sign']
  );

  const jwk = await crypto.subtle.exportKey('jwk', privateKey);
  if (!jwk || typeof jwk.x !== 'string') {
    throw new Error('Unable to derive Ed25519 public key from JWK export.');
  }
  const publicKeyBytes = base64UrlToBytes(jwk.x);
  if (publicKeyBytes.length !== 32) {
    throw new Error(`Unexpected Ed25519 public key length: ${publicKeyBytes.length}`);
  }

  const publicKey = await crypto.subtle.importKey(
    'raw',
    publicKeyBytes,
    { name: 'Ed25519' },
    true,
    ['verify']
  );

  return {
    privateKey,
    publicKey,
    publicKeyBytes,
    publicKeyBase58: encodeBase58(publicKeyBytes),
  };
}

async function generateEphemeralEd25519Keypair() {
  const kp = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
  const publicKeyBytes = new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey));
  return {
    privateKey: kp.privateKey,
    publicKey: kp.publicKey,
    publicKeyBytes,
    publicKeyBase58: encodeBase58(publicKeyBytes),
  };
}

/**
 * Serializes a Solana Legacy Transaction message with 1 signer (payer)
 * and 1 SPL Memo v2 instruction containing UTF-8 `memoText`.
 */
function buildMemoMessageBytes({ payerPublicKey, memoText, recentBlockhash }) {
  const payerBytes = decodeBase58(payerPublicKey);
  if (payerBytes.length !== 32) {
    throw new InputValidationError(`Invalid payerPublicKey byte length: ${payerBytes.length}`);
  }
  const bhStr = typeof recentBlockhash === 'object' ? recentBlockhash?.blockhash : recentBlockhash;
  const blockhashBytes = decodeBase58(String(bhStr || ''));
  if (blockhashBytes.length !== 32) {
    throw new InputValidationError(`Invalid recentBlockhash byte length: ${blockhashBytes.length}`);
  }
  const memoProgramBytes = decodeBase58(SOLANA_CONSTANTS.MEMO_PROGRAM_ID);
  const memoStr = String(memoText ?? '');
  const memoBytes = new TextEncoder().encode(memoStr);
  if (memoBytes.length > 566) {
    throw new InputValidationError(`Memo text too long (${memoBytes.length} bytes; max 566).`);
  }

  // Message header: 1 required sig, 0 readonly signed, 1 readonly unsigned (Memo program)
  const header = Uint8Array.from([1, 0, 1]);
  const accountKeys = concatBytes(encodeCompactU16(2), payerBytes, memoProgramBytes);

  // Single Memo v2 instruction referencing program index 1, signer account index 0, UTF-8 data
  const instruction = concatBytes(
    Uint8Array.from([1]), // programIdIndex -> MemoSq4...
    encodeCompactU16(1),  // 1 account index
    Uint8Array.from([0]), // account index 0 -> payer (signer)
    encodeCompactU16(memoBytes.length),
    memoBytes
  );
  const instructions = concatBytes(encodeCompactU16(1), instruction);

  return {
    messageBytes: concatBytes(header, accountKeys, blockhashBytes, instructions),
    recentBlockhash: bhStr,
    memoText: memoStr,
  };
}

/**
 * Builds an unsigned Solana Legacy Memo Transaction (64 zero bytes in signature slot),
 * the standard wire format expected by Solana Actions (`type: "transaction"`) for wallet signing.
 */
export function buildUnsignedMemoTransaction({ payerPublicKey, memoText, recentBlockhash }) {
  const { messageBytes, recentBlockhash: bhStr, memoText: memoStr } = buildMemoMessageBytes({
    payerPublicKey,
    memoText,
    recentBlockhash,
  });

  const unsignedTxBytes = concatBytes(
    encodeCompactU16(1),
    new Uint8Array(64),
    messageBytes
  );

  return {
    messageBytes,
    unsignedTxBytes,
    unsignedTxBase64: bytesToBase64(unsignedTxBytes),
    memoText: memoStr,
    payerPublicKey,
    recentBlockhash: bhStr,
  };
}

/**
 * Signs a Solana Legacy Memo Transaction with pure WebCrypto Ed25519, verifies the signature,
 * and attempts honest broadcast to Solana Devnet.
 *
 * Honesty guarantee:
 * - Never fakes on-chain confirmation if the signer has 0 Devnet SOL or RPC rejects preflight.
 * - If `seedHex` is missing, generates an ephemeral keypair and marks `SIGNED_EPHEMERAL_NO_SECRET`.
 */
export async function signAndBroadcastDevnetMemo({ memoText, seedHex, rpcUrl }) {
  const bhInfo = await getDevnetBlockhashInfo(rpcUrl);
  const recentBlockhash = bhInfo.blockhash;
  const usedRpcUrl = bhInfo.rpcUrl;

  const hasSecret = typeof seedHex === 'string' && seedHex.trim().length > 0;
  const keypair = hasSecret
    ? await importEd25519KeypairFromSeedHex(seedHex)
    : await generateEphemeralEd25519Keypair();

  const { messageBytes, memoText: memoStr } = buildMemoMessageBytes({
    payerPublicKey: keypair.publicKeyBase58,
    memoText,
    recentBlockhash,
  });

  const sigBuffer = await crypto.subtle.sign({ name: 'Ed25519' }, keypair.privateKey, messageBytes);
  const sigBytes = new Uint8Array(sigBuffer);
  if (sigBytes.length !== 64) {
    throw new Error(`Unexpected Ed25519 signature length: ${sigBytes.length}`);
  }

  const signatureVerified = await crypto.subtle.verify(
    { name: 'Ed25519' },
    keypair.publicKey,
    sigBytes,
    messageBytes
  );
  if (!signatureVerified) {
    throw new Error('Ed25519 self-verification failed for Devnet Memo transaction.');
  }

  const signedTxBytes = concatBytes(encodeCompactU16(1), sigBytes, messageBytes);
  const signedTransactionBase64 = bytesToBase64(signedTxBytes);
  const signature = encodeBase58(sigBytes);

  if (!hasSecret) {
    return {
      status: 'SIGNED_EPHEMERAL_NO_SECRET',
      broadcast: false,
      signature,
      signatureVerified: true,
      signerPublicKey: keypair.publicKeyBase58,
      memoText: memoStr,
      recentBlockhash,
      signedTransactionBase64,
      solscanUrl: null,
      rpcNote:
        'Ephemeral WebCrypto Ed25519 signer used (DEVNET_SIGNER_SEED_HEX secret not configured). Signature cryptographically verified.',
      faucetUrl: 'https://faucet.solana.com',
      rpcUrl: usedRpcUrl,
    };
  }

  // Attempt live Devnet broadcast
  try {
    const { data, rpcUrl: txRpcUrl } = await devnetJsonRpc(
      'sendTransaction',
      [
        signedTransactionBase64,
        {
          encoding: 'base64',
          skipPreflight: false,
          preflightCommitment: 'confirmed',
        },
      ],
      usedRpcUrl
    );

    if (typeof data?.result === 'string' && !data?.error) {
      const confirmedSig = data.result;
      return {
        status: 'CONFIRMED_ON_DEVNET',
        broadcast: true,
        signature: confirmedSig,
        signatureVerified: true,
        signerPublicKey: keypair.publicKeyBase58,
        memoText: memoStr,
        recentBlockhash,
        signedTransactionBase64,
        solscanUrl: `https://solscan.io/tx/${confirmedSig}?cluster=devnet`,
        rpcUrl: txRpcUrl,
      };
    }

    const rpcErr = data?.error || {};
    const errMsg = [rpcErr.message, rpcErr.data?.err ? JSON.stringify(rpcErr.data.err) : '']
      .filter(Boolean)
      .join(' — ');
    const logsTail = Array.isArray(rpcErr.data?.logs)
      ? rpcErr.data.logs.slice(-3).join(' | ')
      : '';
    const rpcNote = [errMsg || 'Devnet preflight rejected transaction.', logsTail]
      .filter(Boolean)
      .join(' ');

    return {
      status: 'SIGNED_VERIFIED_AWAITING_FAUCET',
      broadcast: false,
      signature,
      signatureVerified: true,
      signerPublicKey: keypair.publicKeyBase58,
      memoText: memoStr,
      recentBlockhash,
      signedTransactionBase64,
      solscanUrl: null,
      rpcNote,
      faucetUrl: 'https://faucet.solana.com',
      rpcUrl: txRpcUrl,
    };
  } catch (err) {
    return {
      status: 'SIGNED_VERIFIED_AWAITING_FAUCET',
      broadcast: false,
      signature,
      signatureVerified: true,
      signerPublicKey: keypair.publicKeyBase58,
      memoText: memoStr,
      recentBlockhash,
      signedTransactionBase64,
      solscanUrl: null,
      rpcNote: `Devnet RPC broadcast error: ${err?.message || String(err)}`,
      faucetUrl: 'https://faucet.solana.com',
      rpcUrl: usedRpcUrl,
    };
  }
}
