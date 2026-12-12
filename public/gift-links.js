export function buildGiftUrls(origin, giftId) {
  const cleanOrigin = String(origin || '').replace(/\/+$/, '');
  const encodedId = encodeURIComponent(String(giftId || ''));
  const shareUrl = `${cleanOrigin}/g/${encodedId}`;
  const blinkUrl = `${cleanOrigin}/api/actions/gift/${encodedId}`;
  const dialToUrl = `https://dial.to/?action=${encodeURIComponent(`solana-action:${blinkUrl}`)}`;
  return { shareUrl, blinkUrl, dialToUrl };
}
