/**
 * SliceDrop — Non-Custodial Solana Browser Wallet Connector + Demo Mode
 * Supports Phantom, Solflare, Backpack, and 1-click Demo Wallet showcase.
 * Never handles or stores private keys.
 */

export function getAvailableWalletProvider() {
  if (typeof window === 'undefined') return null;
  if (window.phantom?.solana?.isPhantom) {
    return { name: 'Phantom', provider: window.phantom.solana };
  }
  if (window.solana?.isPhantom) {
    return { name: 'Phantom', provider: window.solana };
  }
  if (window.solflare?.isSolflare) {
    return { name: 'Solflare', provider: window.solflare };
  }
  if (window.backpack?.solana) {
    return { name: 'Backpack', provider: window.backpack.solana };
  }
  if (window.solana && typeof window.solana.connect === 'function') {
    return { name: 'Solana Wallet', provider: window.solana };
  }
  return null;
}

export function shortenAddress(address) {
  const str = String(address || '').trim();
  if (str.length <= 10) return str;
  return `${str.slice(0, 4)}…${str.slice(-4)}`;
}

export async function connectBrowserWallet() {
  const detected = getAvailableWalletProvider();
  if (!detected) {
    return {
      ok: false,
      reason: 'NO_WALLET',
      message: 'No Solana wallet extension found. Staying in Demo Wallet mode.',
    };
  }

  try {
    const resp = await detected.provider.connect();
    const pubkey =
      resp?.publicKey?.toString?.() ||
      detected.provider.publicKey?.toString?.() ||
      '';
    if (!pubkey) {
      return {
        ok: false,
        reason: 'NO_PUBLIC_KEY',
        message: 'Wallet did not return a public key.',
      };
    }
    return {
      ok: true,
      name: detected.name,
      address: pubkey,
      provider: detected.provider,
    };
  } catch (err) {
    return {
      ok: false,
      reason: 'USER_REJECTED',
      message: err?.message || 'Wallet connection was cancelled.',
    };
  }
}

export async function disconnectBrowserWallet(provider) {
  try {
    if (provider && typeof provider.disconnect === 'function') {
      await provider.disconnect();
    }
  } catch {
    // Non-fatal disconnect ignore
  }
}
