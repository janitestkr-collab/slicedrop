/**
 * SliceDrop — Pure HTML5 Canvas 1200x630 Holographic Foil Gift Card PNG Generator
 * Zero external dependencies. Matches all 5 bespoke brushed-metal foil finishes.
 */

const CANVAS_W = 1200;
const CANVAS_H = 630;

const FOIL_PALETTES = {
  'emerald-silver': {
    canvasBgA: '#F5F4EF',
    canvasBgB: '#EAE7DE',
    bg0: '#061A14',
    bg1: '#0F382B',
    bg2: '#05120E',
    foil0: '#A7F3D0',
    foil1: '#F8FAFC',
    foil2: '#10B981',
    glow: 'rgba(16, 185, 129, 0.36)',
    sparkLine: '#6EE7B7',
    sparkFillTop: 'rgba(110, 231, 183, 0.28)',
    sparkFillBot: 'rgba(110, 231, 183, 0.0)',
    rim: 'rgba(167, 243, 208, 0.72)',
  },
  'champagne-gold': {
    canvasBgA: '#F7F5EE',
    canvasBgB: '#ECE6D6',
    bg0: '#1D1608',
    bg1: '#3D2C0C',
    bg2: '#120D04',
    foil0: '#FEF3C7',
    foil1: '#F5D06B',
    foil2: '#C28B22',
    glow: 'rgba(234, 179, 8, 0.34)',
    sparkLine: '#FDE68A',
    sparkFillTop: 'rgba(253, 230, 138, 0.28)',
    sparkFillBot: 'rgba(253, 230, 138, 0.0)',
    rim: 'rgba(253, 230, 138, 0.72)',
  },
  'crimson-slate': {
    canvasBgA: '#F6F4F2',
    canvasBgB: '#EAE4E2',
    bg0: '#1B0A0E',
    bg1: '#3C141E',
    bg2: '#100609',
    foil0: '#FECACA',
    foil1: '#F8FAFC',
    foil2: '#EF4444',
    glow: 'rgba(239, 68, 68, 0.34)',
    sparkLine: '#FCA5A5',
    sparkFillTop: 'rgba(252, 165, 165, 0.28)',
    sparkFillBot: 'rgba(252, 165, 165, 0.0)',
    rim: 'rgba(254, 202, 202, 0.68)',
  },
  'titanium-silver': {
    canvasBgA: '#F5F6F7',
    canvasBgB: '#E6E8EC',
    bg0: '#111827',
    bg1: '#273449',
    bg2: '#0B101B',
    foil0: '#FFFFFF',
    foil1: '#CBD5E1',
    foil2: '#64748B',
    glow: 'rgba(148, 163, 184, 0.34)',
    sparkLine: '#E2E8F0',
    sparkFillTop: 'rgba(226, 232, 240, 0.26)',
    sparkFillBot: 'rgba(226, 232, 240, 0.0)',
    rim: 'rgba(226, 232, 240, 0.72)',
  },
  'prism-iridescent': {
    canvasBgA: '#F5F4F8',
    canvasBgB: '#E7E5F0',
    bg0: '#110E2B',
    bg1: '#262063',
    bg2: '#0A081A',
    foil0: '#C7D2FE',
    foil1: '#7DD3FC',
    foil2: '#C084FC',
    glow: 'rgba(129, 140, 248, 0.38)',
    sparkLine: '#A5B4FC',
    sparkFillTop: 'rgba(165, 180, 252, 0.28)',
    sparkFillBot: 'rgba(165, 180, 252, 0.0)',
    rim: 'rgba(199, 210, 254, 0.74)',
  },
};

function drawRoundedRect(ctx, x, y, w, h, r) {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  ctx.lineTo(x + rad, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
  ctx.lineTo(x, y + rad);
  ctx.quadraticCurveTo(x, y, x + rad, y);
  ctx.closePath();
}

function wrapLines(ctx, text, maxWidth, maxLines = 2) {
  const words = String(text || '').trim().split(/\s+/).filter(Boolean);
  if (!words.length) return ['A little piece of the market to follow.'];
  const lines = [];
  let current = '';

  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (ctx.measureText(candidate).width <= maxWidth) {
      current = candidate;
    } else {
      if (current) lines.push(current);
      current = word;
      if (lines.length === maxLines - 1) break;
    }
  }
  if (current && lines.length < maxLines) {
    lines.push(current);
  }
  if (lines.length === maxLines) {
    let last = lines[maxLines - 1];
    while (ctx.measureText(`${last}…`).width > maxWidth && last.length > 4) {
      last = last.slice(0, -1);
    }
    const joined = lines.join(' ');
    if (words.join(' ').length > joined.length + 1) {
      lines[maxLines - 1] = `${last}…`;
    }
  }
  return lines;
}

function drawSparkline(ctx, points, x, y, w, h, palette) {
  const clean = Array.isArray(points)
    ? points.map(Number).filter((n) => Number.isFinite(n) && n > 0)
    : [];
  if (clean.length < 2) return;

  const min = Math.min(...clean);
  const max = Math.max(...clean);
  const span = max - min || 1;
  const padY = 6;
  const coords = clean.map((val, i) => ({
    px: x + (i / (clean.length - 1)) * w,
    py: y + h - padY - ((val - min) / span) * (h - padY * 2),
  }));

  // Gradient area fill
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(coords[0].px, y + h);
  for (const c of coords) ctx.lineTo(c.px, c.py);
  ctx.lineTo(coords[coords.length - 1].px, y + h);
  ctx.closePath();
  const fillGrad = ctx.createLinearGradient(x, y, x, y + h);
  fillGrad.addColorStop(0, palette.sparkFillTop);
  fillGrad.addColorStop(1, palette.sparkFillBot);
  ctx.fillStyle = fillGrad;
  ctx.fill();

  // Line stroke
  ctx.beginPath();
  ctx.moveTo(coords[0].px, coords[0].py);
  for (let i = 1; i < coords.length; i++) {
    ctx.lineTo(coords[i].px, coords[i].py);
  }
  ctx.strokeStyle = palette.sparkLine;
  ctx.lineWidth = 3;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.stroke();

  // Glowing end dot
  const last = coords[coords.length - 1];
  ctx.beginPath();
  ctx.arc(last.px, last.py, 5, 0, Math.PI * 2);
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();
  ctx.restore();
}

/**
 * Renders a crisp 1200x630 PNG holographic foil gift card onto an offscreen canvas.
 * @returns {{ dataUrl: string, width: number, height: number, approxBytes: number }}
 */
export function renderGiftCardPngDataUrl(state = {}) {
  const canvas = document.createElement('canvas');
  canvas.width = CANVAS_W;
  canvas.height = CANVAS_H;
  const ctx = canvas.getContext('2d');

  const themeKey = state.foilTheme || 'emerald-silver';
  const palette = FOIL_PALETTES[themeKey] || FOIL_PALETTES['emerald-silver'];

  // 1. Warm Editorial Studio Backdrop
  const outerGrad = ctx.createLinearGradient(0, 0, CANVAS_W, CANVAS_H);
  outerGrad.addColorStop(0, palette.canvasBgA);
  outerGrad.addColorStop(1, palette.canvasBgB);
  ctx.fillStyle = outerGrad;
  ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);

  // Soft elevation shadow behind the metallic card
  const cx = 44;
  const cy = 36;
  const cw = CANVAS_W - 88;
  const ch = CANVAS_H - 72;
  const cr = 34;

  ctx.save();
  ctx.shadowColor = 'rgba(17, 19, 24, 0.26)';
  ctx.shadowBlur = 42;
  ctx.shadowOffsetY = 18;
  drawRoundedRect(ctx, cx, cy, cw, ch, cr);
  ctx.fillStyle = palette.bg0;
  ctx.fill();
  ctx.restore();

  // 2. Clip Inside Metallic Card Surface
  ctx.save();
  drawRoundedRect(ctx, cx, cy, cw, ch, cr);
  ctx.clip();

  const cardGrad = ctx.createLinearGradient(cx, cy, cx + cw, cy + ch);
  cardGrad.addColorStop(0, palette.bg0);
  cardGrad.addColorStop(0.52, palette.bg1);
  cardGrad.addColorStop(1, palette.bg2);
  ctx.fillStyle = cardGrad;
  ctx.fillRect(cx, cy, cw, ch);

  // Specular radial glow orb
  const orb = ctx.createRadialGradient(cx + cw * 0.78, cy + ch * 0.22, 18, cx + cw * 0.78, cy + ch * 0.22, 460);
  orb.addColorStop(0, palette.glow);
  orb.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = orb;
  ctx.fillRect(cx, cy, cw, ch);

  // Brushed diagonal metallic grain texture
  ctx.save();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.028)';
  ctx.lineWidth = 1;
  for (let d = -ch; d < cw + ch; d += 7) {
    ctx.beginPath();
    ctx.moveTo(cx + d, cy);
    ctx.lineTo(cx + d - ch * 0.65, cy + ch);
    ctx.stroke();
  }
  ctx.restore();

  // Holographic light sheen bands
  const sheenA = ctx.createLinearGradient(cx, cy, cx + 520, cy + ch);
  sheenA.addColorStop(0, 'rgba(255, 255, 255, 0.14)');
  sheenA.addColorStop(0.45, 'rgba(255, 255, 255, 0.02)');
  sheenA.addColorStop(1, 'rgba(255, 255, 255, 0)');
  ctx.fillStyle = sheenA;
  ctx.beginPath();
  ctx.moveTo(cx, cy);
  ctx.lineTo(cx + 470, cy);
  ctx.lineTo(cx + 210, cy + ch);
  ctx.lineTo(cx, cy + ch);
  ctx.closePath();
  ctx.fill();

  const sheenB = ctx.createLinearGradient(cx + 680, cy, cx + 1020, cy + ch);
  sheenB.addColorStop(0, 'rgba(255, 255, 255, 0.10)');
  sheenB.addColorStop(0.5, 'rgba(255, 255, 255, 0.02)');
  sheenB.addColorStop(1, 'rgba(255, 255, 255, 0)');
  ctx.fillStyle = sheenB;
  ctx.beginPath();
  ctx.moveTo(cx + 760, cy);
  ctx.lineTo(cx + 980, cy);
  ctx.lineTo(cx + 680, cy + ch);
  ctx.lineTo(cx + 510, cy + ch);
  ctx.closePath();
  ctx.fill();

  // Subtle concentric guilloché metallic rings
  const ringGrad = ctx.createLinearGradient(cx + 760, cy + 40, cx + 1120, cy + 360);
  ringGrad.addColorStop(0, palette.foil0);
  ringGrad.addColorStop(0.5, palette.foil1);
  ringGrad.addColorStop(1, palette.foil2);
  ctx.strokeStyle = ringGrad;
  for (const [radius, alpha] of [
    [215, 0.14],
    [155, 0.18],
    [98, 0.12],
  ]) {
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.arc(cx + cw - 170, cy + 160, radius, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  ctx.restore(); // end inner clip

  // 3. Double Metallic Foil Rim
  const rimGrad = ctx.createLinearGradient(cx, cy, cx + cw, cy + ch);
  rimGrad.addColorStop(0, palette.foil0);
  rimGrad.addColorStop(0.5, palette.foil1);
  rimGrad.addColorStop(1, palette.foil2);
  drawRoundedRect(ctx, cx, cy, cw, ch, cr);
  ctx.strokeStyle = rimGrad;
  ctx.lineWidth = 2.6;
  ctx.stroke();

  drawRoundedRect(ctx, cx + 10, cy + 10, cw - 20, ch - 20, cr - 8);
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
  ctx.lineWidth = 1;
  ctx.stroke();

  // Font helper
  const sans = '"SF Pro Display", "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  const foilTextGrad = ctx.createLinearGradient(cx + 50, cy + 140, cx + 700, cy + 360);
  foilTextGrad.addColorStop(0, palette.foil0);
  foilTextGrad.addColorStop(0.5, palette.foil1);
  foilTextGrad.addColorStop(1, palette.foil2);

  // 4. Top Header: SliceDrop Emblem + Wordmark
  const lx = cx + 52;
  const ty = cy + 54;
  ctx.save();
  ctx.fillStyle = rimGrad;
  ctx.beginPath();
  ctx.moveTo(lx + 15, ty);
  ctx.lineTo(lx + 30, ty + 15);
  ctx.lineTo(lx + 15, ty + 30);
  ctx.lineTo(lx, ty + 15);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = palette.bg0;
  ctx.beginPath();
  ctx.moveTo(lx + 15, ty + 6);
  ctx.lineTo(lx + 24, ty + 15);
  ctx.lineTo(lx + 15, ty + 24);
  ctx.lineTo(lx + 6, ty + 15);
  ctx.closePath();
  ctx.fill();
  ctx.restore();

  ctx.fillStyle = '#F8FAFC';
  ctx.font = `800 22px ${sans}`;
  ctx.fillText('SLICEDROP', lx + 44, ty + 22);

  ctx.fillStyle = 'rgba(226, 232, 240, 0.68)';
  ctx.font = `600 14px ${sans}`;
  ctx.fillText('GIFT PREVIEW · NO TRANSFER', lx + 190, ty + 21);

  // 5. Top-Right Fair-Price Shield Pill
  const shieldStatus = state.fairPrice?.status || 'UNAVAILABLE';
  const shieldDot =
    shieldStatus === 'MARKUP_WARNING'
      ? '#FB923C'
      : shieldStatus === 'ELEVATED'
        ? '#FBBF24'
        : shieldStatus === 'UNAVAILABLE' ? '#CBD5E1' : '#34D399';
  const shieldLabel = state.shieldLabel || state.fairPrice?.shortLabel || 'Price pending';

  ctx.font = `700 15px ${sans}`;
  const pillTextW = ctx.measureText(shieldLabel).width;
  const pillW = Math.min(340, pillTextW + 56);
  const pillH = 38;
  const pillX = cx + cw - 52 - pillW;
  const pillY = cy + 48;

  drawRoundedRect(ctx, pillX, pillY, pillW, pillH, 19);
  ctx.fillStyle = 'rgba(11, 18, 32, 0.72)';
  ctx.fill();
  ctx.strokeStyle = shieldDot;
  ctx.lineWidth = 1.4;
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(pillX + 22, pillY + pillH / 2, 5.5, 0, Math.PI * 2);
  ctx.fillStyle = shieldDot;
  ctx.fill();

  ctx.fillStyle = '#F8FAFC';
  ctx.fillText(shieldLabel, pillX + 36, pillY + 24);

  // 6. Center-Left Brand Identity + Sparkline
  const brandName = state.brandName || 'Nvidia';
  const subtitle = state.subtitle || 'AI chip leader';

  ctx.fillStyle = foilTextGrad;
  ctx.font = `800 76px ${sans}`;
  ctx.fillText(brandName, lx, cy + 218);

  ctx.fillStyle = 'rgba(226, 232, 240, 0.84)';
  ctx.font = `500 23px ${sans}`;
  ctx.fillText(subtitle, lx + 2, cy + 256);

  // Sparkline below brand identity
  if (Array.isArray(state.sparkline) && state.sparkline.length >= 2) {
    drawSparkline(ctx, state.sparkline, lx, cy + 278, 340, 56, palette);
  }
  if (state.storyLine) {
    ctx.fillStyle = 'rgba(203, 213, 225, 0.82)';
    ctx.font = `600 15px ${sans}`;
    ctx.fillText(String(state.storyLine), lx, cy + 356);
  }

  // 7. Center-Right Gift Value Foil Display
  const rx = cx + cw - 52;
  const displayAmount = state.displayAmount || `$${Number(state.amountUsd || 10).toFixed(2)}`;
  const giftIdText = state.giftId ? `#${state.giftId}` : 'WRAPPED GIFT';

  ctx.save();
  ctx.textAlign = 'right';
  ctx.fillStyle = 'rgba(203, 213, 225, 0.74)';
  ctx.font = `700 15px ${sans}`;
  ctx.fillText('GIFT VALUE', rx, cy + 168);

  const valFontSize = displayAmount.length > 8 ? 64 : 80;
  ctx.fillStyle = foilTextGrad;
  ctx.font = `800 ${valFontSize}px ${sans}`;
  ctx.fillText(displayAmount, rx, cy + 248);

  ctx.fillStyle = 'rgba(241, 245, 249, 0.88)';
  ctx.font = `600 17px ${sans}`;
  const usdSuffix =
    state.currency && state.currency !== 'USD'
      ? ` · $${Number(state.amountUsd || 10).toFixed(2)} USD`
      : '';
  ctx.fillText(`${giftIdText}${usdSuffix}`, rx, cy + 286);
  ctx.restore();

  // 8. Frosted Glass Personal Note Ribbon
  const noteX = lx;
  const noteY = cy + 382;
  const noteW = cw - 104;
  const noteH = 114;

  drawRoundedRect(ctx, noteX, noteY, noteW, noteH, 20);
  ctx.fillStyle = 'rgba(6, 10, 18, 0.52)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
  ctx.lineWidth = 1.2;
  ctx.stroke();

  const sender = (state.senderName || 'A friend').toUpperCase();
  const recipient = (state.recipientName || 'You').toUpperCase();
  ctx.fillStyle = 'rgba(203, 213, 225, 0.78)';
  ctx.font = `700 13px ${sans}`;
  ctx.fillText(`FROM ${sender}  →  TO ${recipient}`, noteX + 26, noteY + 32);

  ctx.fillStyle = '#F8FAFC';
  ctx.font = `600 21px ${sans}`;
  const lines = wrapLines(ctx, state.note || 'A little piece of the market to follow.', noteW - 56, 2);
  ctx.fillText(`“${lines[0]}${lines.length === 1 ? '”' : ''}`, noteX + 26, noteY + 66);
  if (lines[1]) {
    ctx.fillStyle = 'rgba(241, 245, 249, 0.92)';
    ctx.fillText(`${lines[1]}”`, noteX + 26, noteY + 95);
  }

  // 9. Bottom Engraved Attribution Footer
  const fy = cy + ch - 26;
  ctx.fillStyle = 'rgba(203, 213, 225, 0.75)';
  ctx.font = `600 14px ${sans}`;
  ctx.fillText('1-Tap Unwrap Gift Card · Fair-Price Shield', lx, fy);

  ctx.save();
  ctx.textAlign = 'right';
  ctx.fillStyle = 'rgba(203, 213, 225, 0.84)';
  ctx.font = `600 14px ${sans}`;
  ctx.fillText('Data powered by CoinGecko', rx, fy);
  ctx.restore();

  const dataUrl = canvas.toDataURL('image/png');
  const approxBytes = Math.round(((dataUrl.length - 'data:image/png;base64,'.length) * 3) / 4);
  return { dataUrl, width: CANVAS_W, height: CANVAS_H, approxBytes };
}

export function downloadGiftCardPng(state = {}, filename) {
  const rendered = renderGiftCardPngDataUrl(state);
  const safeId = String(state.giftId || state.cardId || 'gift').replace(/[^a-zA-Z0-9_-]/g, '');
  const dlName = filename || `slicedrop-${safeId}.png`;
  const link = document.createElement('a');
  link.href = rendered.dataUrl;
  link.download = dlName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  return rendered;
}
