/**
 * SliceDrop — Zero-Dependency Chrome CDP Visual E2E Verification & Screenshot Capture
 * Uses pure Node.js 24 built-in WebSocket + fetch + child_process + assert.
 * Drives headless Chrome with an isolated temp profile (respecting TEMP/TMP) and cleans up in finally.
 */

import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');
const SCREENSHOT_DIR = process.env.SLICEDROP_CAPTURE_DIR || path.join(PROJECT_ROOT, 'docs', 'screenshots');

const BASE_URL = (
  process.env.SLICEDROP_URL || 'https://slicedrop.quiet-ledger-27a12e8884b5.workers.dev'
).replace(/\/+$/, '');

const CHROME_PATH =
  process.env.CHROME_PATH || (process.env.ProgramFiles ? path.join(process.env.ProgramFiles, 'Google', 'Chrome', 'Application', 'chrome.exe') : 'google-chrome');
const TMP_ROOT = process.env.SLICEDROP_TMP_DIR || process.env.TEMP || process.env.TMP || os.tmpdir();

const FORBIDDEN_JARGON_RE =
  /\b(Mint|Slippage|bps|TVL|AMM|ATA|SPL|Token-2022|RPC|Lamports|CU|VersionedTransaction|Solscan)\b/i;

const DEMO_PUBKEY = 'MfDuWeqSHEqTFVYZ7LoexgAK9dxk7cy4DFJWjWMGVWa';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function killProcessTree(pid) {
  if (!pid) return;
  try {
    if (process.platform === 'win32') {
      execFileSync('taskkill', ['/F', '/T', '/PID', String(pid)], {
        stdio: 'ignore',
        timeout: 5000,
      });
    } else {
      process.kill(pid, 'SIGKILL');
    }
  } catch {
    // Already exited
  }
}

function launchHeadlessChrome(userDataDir) {
  return new Promise((resolve, reject) => {
    fs.mkdirSync(userDataDir, { recursive: true });
    const args = [
      '--headless=new',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--disable-background-networking',
      '--disable-sync',
      '--disable-translate',
      '--metrics-recording-only',
      '--mute-audio',
      '--hide-scrollbars',
      '--window-size=1440,900',
      '--remote-debugging-port=0',
      `--user-data-dir=${userDataDir}`,
      'about:blank',
    ];

    const proc = spawn(CHROME_PATH, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        TEMP: TMP_ROOT,
        TMP: TMP_ROOT,
      },
    });

    let stderrBuf = '';
    const timer = setTimeout(() => {
      killProcessTree(proc.pid);
      reject(new Error(`Timed out waiting for Chrome DevTools WS URL. stderr: ${stderrBuf.slice(-400)}`));
    }, 15000);

    const onData = (chunk) => {
      stderrBuf += chunk.toString('utf8');
      const m = stderrBuf.match(/DevTools listening on (ws:\/\/127\.0\.0\.1:(\d+)\/devtools\/browser\/[^\s]+)/);
      if (m) {
        clearTimeout(timer);
        proc.stderr.off('data', onData);
        resolve({ proc, browserWsUrl: m[1], port: Number(m[2]) });
      }
    };

    proc.stderr.on('data', onData);
    proc.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    proc.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Chrome exited prematurely with code ${code}: ${stderrBuf.slice(-400)}`));
    });
  });
}

class CdpClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
  }

  async connect() {
    await new Promise((resolve, reject) => {
      const ws = new WebSocket(this.wsUrl);
      this.ws = ws;
      ws.addEventListener('open', () => resolve());
      ws.addEventListener('error', (ev) => reject(new Error(`CDP WebSocket error: ${ev?.message || 'open failed'}`)));
      ws.addEventListener('message', (ev) => {
        const msg = JSON.parse(String(ev.data));
        if (msg.id && this.pending.has(msg.id)) {
          const { resolve: res, reject: rej } = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          if (msg.error) rej(new Error(`CDP ${msg.error.code}: ${msg.error.message}`));
          else res(msg.result);
        } else if (msg.method) {
          const handlers = this.listeners.get(msg.method) || [];
          for (const h of handlers) h(msg.params);
        }
      });
    });
  }

  on(method, handler) {
    if (!this.listeners.has(method)) this.listeners.set(method, []);
    this.listeners.get(method).push(handler);
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(
        `Page eval error: ${res.exceptionDetails.text || res.exceptionDetails.exception?.description || 'unknown'}`
      );
    }
    return res.result?.value;
  }

  async waitFor(fnExpr, { timeoutMs = 20000, intervalMs = 200, label = 'condition' } = {}) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const ok = await this.evaluate(`Boolean((${fnExpr})())`).catch(() => false);
      if (ok) return true;
      await sleep(intervalMs);
    }
    throw new Error(`Timed out after ${timeoutMs}ms waiting for: ${label}`);
  }

  async click(selector) {
    const clicked = await this.evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return false;
      el.scrollIntoView({ block: 'center' });
      el.click();
      return true;
    })()`);
    assert.equal(clicked, true, `Element not found to click: ${selector}`);
  }

  async screenshot(filePath) {
    const { data } = await this.send('Page.captureScreenshot', {
      format: 'png',
      fromSurface: true,
    });
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, Buffer.from(data, 'base64'));
  }

  close() {
    try {
      this.ws?.close();
    } catch {
      // ignore
    }
  }
}

async function runPreChecks() {
  const healthRes = await fetch(`${BASE_URL}/api/health`);
  assert.equal(healthRes.status, 200, 'GET /api/health must return 200');
  const health = await healthRes.json();
  assert.equal(health.ok, true, 'health.ok must be true');
  if (process.env.SLICEDROP_PREVIEW === '1' && new URL(BASE_URL).hostname === '127.0.0.1') {
    assert.equal(health.kvBacked, false, 'Preview must use memory only');
    assert.equal(health.devnetSignerConfigured, false, 'Preview must use ephemeral signing');
  } else {
    assert.equal(health.kvBacked, true, 'health.kvBacked must be true on live Worker');
    assert.equal(health.devnetSignerConfigured, true, 'health.devnetSignerConfigured must be true');
  }

  const catRes = await fetch(`${BASE_URL}/api/catalog?currency=USD&amountUsd=10&simulateWeekend=0`);
  assert.equal(catRes.status, 200, 'GET /api/catalog must return 200');
  const catalog = await catRes.json();
  assert.equal(catalog.cards?.length, 5, 'Catalog must contain 5 cards');
  assert.equal(catalog.attribution?.text, 'Data powered by CoinGecko');
  console.log(`PASS pre-check: health OK (kv=${health.kvBacked}, devnetSigner=${health.devnetSignerConfigured}), catalog=5 cards, tier=${catalog.tier}`);
}

async function verifyBlinkChaining(giftId) {
  const getRes = await fetch(`${BASE_URL}/api/actions/gift/${encodeURIComponent(giftId)}`);
  assert.equal(getRes.status, 200, 'GET /api/actions/gift/:id must return 200');
  const actionCard = await getRes.json();
  assert.equal(actionCard.type, 'action', 'Blink GET must return type: "action"');
  assert.ok(Array.isArray(actionCard.links?.actions) && actionCard.links.actions.length >= 1, 'Blink GET must expose actions');

  const postRes = await fetch(`${BASE_URL}/api/actions/gift/${encodeURIComponent(giftId)}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ account: DEMO_PUBKEY }),
  });
  assert.equal(postRes.status, 200, 'POST /api/actions/gift/:id must return 200');
  const txResp = await postRes.json();
  assert.equal(txResp.type, 'transaction', 'Blink POST must return type: "transaction"');
  assert.ok(typeof txResp.transaction === 'string' && txResp.transaction.length > 60, 'Blink POST must include base64 transaction');
  assert.equal(txResp.links?.next?.type, 'post', 'Blink Action Chaining must include links.next.type="post"');
  assert.equal(
    txResp.links?.next?.href,
    `/api/actions/gift/${encodeURIComponent(giftId)}/unwrapped`,
    'Blink Action Chaining must point to /unwrapped'
  );
  console.log(`PASS Blink v2.1.3 Action Chaining verified for ${giftId}`);
}

async function main() {
  fs.mkdirSync(TMP_ROOT, { recursive: true });
  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

  await runPreChecks();

  const rand = Math.random().toString(36).slice(2, 10);
  const userDataDir = path.join(TMP_ROOT, `slicedrop-cdp-${rand}`);
  let chromeProc = null;
  let cdp = null;

  try {
    const launched = await launchHeadlessChrome(userDataDir);
    chromeProc = launched.proc;

    // Wait briefly and obtain page WebSocket target
    let pageWsUrl = null;
    for (let i = 0; i < 20; i++) {
      const list = await fetch(`http://127.0.0.1:${launched.port}/json/list`).then((r) => r.json()).catch(() => []);
      const target = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
      if (target) {
        pageWsUrl = target.webSocketDebuggerUrl;
        break;
      }
      await sleep(150);
    }
    assert.ok(pageWsUrl, 'Could not locate Chrome page debugger target');

    cdp = new CdpClient(pageWsUrl);
    await cdp.connect();
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Log.enable');

    const consoleErrors = [];
    const pageExceptions = [];

    cdp.on('Runtime.consoleAPICalled', (params) => {
      if (params.type === 'error') {
        const txt = (params.args || []).map((a) => a.value ?? a.description ?? '').join(' ');
        consoleErrors.push(txt);
      }
    });
    cdp.on('Runtime.exceptionThrown', (params) => {
      pageExceptions.push(params.exceptionDetails?.text || 'Uncaught exception');
    });
    cdp.on('Log.entryAdded', (params) => {
      if (params.entry?.level === 'error') {
        consoleErrors.push(params.entry.text || 'Log error');
      }
    });

    // =========================================================================
    // SCENE 1: 1440x900 Main Studio + Foil Card + Fair-Price Shield
    // =========================================================================
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1440,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await cdp.send('Page.navigate', { url: `${BASE_URL}/` });

    await cdp.waitFor(
      () => {
        const card = document.getElementById('active-foil-card');
        const shield = document.getElementById('card-shield-text')?.textContent || '';
        const spark = document.getElementById('sparkline-line')?.getAttribute('d') || '';
        return card && !card.classList.contains('is-loading') && !shield.includes('Checking') && spark.length > 10;
      },
      { timeoutMs: 25000, label: 'live catalog render on /' }
    );
    await sleep(300);

    const s1 = await cdp.evaluate(`(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
      visibleText: document.body.innerText,
      whisperText: document.getElementById('studio-whisper')?.textContent?.trim(),
      shieldText: document.getElementById('card-shield-text')?.textContent?.trim(),
      amountText: document.getElementById('card-display-amount')?.textContent?.trim(),
      storyText: document.getElementById('card-story-line')?.textContent?.trim(),
    }))()`);

    assert.ok(s1.scrollWidth <= s1.innerWidth, `Desktop overflow: ${s1.scrollWidth} > ${s1.innerWidth}`);
    const jargonMatch = s1.visibleText.match(FORBIDDEN_JARGON_RE);
    assert.equal(jargonMatch, null, `Forbidden crypto jargon leaked on first screen: ${jargonMatch?.[0]}`);
    assert.ok(s1.whisperText?.includes('Nvidia'), `Expected 1-line whisper headline, got: ${s1.whisperText}`);
    const demoMatches = s1.visibleText.match(/Try Demo Wallet/g) || [];
    assert.equal(demoMatches.length, 1, `Expected single Try Demo Wallet CTA, found ${demoMatches.length}`);
    assert.ok(s1.visibleText.includes('Data powered by CoinGecko'), 'Footer CoinGecko attribution must be visible');
    assert.equal(consoleErrors.length, 0, `Console errors on Scene 1: ${consoleErrors.join('; ')}`);
    assert.equal(pageExceptions.length, 0, `Exceptions on Scene 1: ${pageExceptions.join('; ')}`);

    await cdp.screenshot(path.join(SCREENSHOT_DIR, '01-main-foil-shield.png'));
    console.log(`PASS Scene 1 (1440x900 Main Studio): shield="${s1.shieldText}", amount="${s1.amountText}", 1x Demo CTA, 0 jargon, 0 overflow`);

    // =========================================================================
    // SCENE 2: KRW Wise FX + Try Demo Wallet + Smart Spare Change Sheet
    // =========================================================================
    await cdp.click('#currency-group [data-currency="KRW"]');
    await sleep(220);

    const krwAmount = await cdp.evaluate(`document.getElementById('card-display-amount')?.textContent?.trim()`);
    assert.ok(krwAmount?.startsWith('\u20a9'), `Expected KRW \u20a9 amount, got: ${krwAmount}`);

    await cdp.click('#wallet-action-btn');
    await cdp.waitFor(
      () => {
        const strip = document.getElementById('smart-strip');
        const txt = document.getElementById('smart-summary-text')?.textContent || '';
        return strip && !strip.hidden && !txt.includes('Checking') && txt.length > 10;
      },
      { timeoutMs: 20000, label: 'Demo Wallet Smart Spare Change load' }
    );

    await cdp.click('#open-smart-sheet-btn');
    await cdp.waitFor(
      () => {
        const sheet = document.getElementById('smart-sheet');
        const rows = document.querySelectorAll('#smart-token-list .token-row');
        return sheet && !sheet.hidden && rows.length >= 3;
      },
      { timeoutMs: 10000, label: 'Change Payment Token bottom sheet' }
    );
    await sleep(260);

    const s2 = await cdp.evaluate(`(() => {
      const rows = Array.from(document.querySelectorAll('#smart-token-list .token-row'));
      const locked = rows.filter((r) => r.classList.contains('is-protected') && r.disabled);
      const tokenListText = document.getElementById('smart-token-list')?.innerText || '';
      const sheetText = document.getElementById('smart-sheet')?.innerText || '';
      return {
        krwAmount: document.getElementById('card-display-amount')?.textContent?.trim(),
        summaryLine: document.getElementById('smart-summary-text')?.textContent?.trim(),
        totalTokens: rows.length,
        lockedCount: locked.length,
        hasBestBadge: sheetText.includes('Best to pay with'),
        hasProtectedBadge: sheetText.includes('Investment — protected'),
        hasKrwSavings: tokenListText.includes('Saves ~\u20a9'),
        hasMixedUsd: tokenListText.includes('$'),
      };
    })()`);

    assert.ok(s2.lockedCount >= 2, `Expected >=2 locked protected investments, got ${s2.lockedCount}`);
    assert.equal(s2.hasBestBadge, true, 'Expected "Best to pay with" badge');
    assert.equal(s2.hasProtectedBadge, true, 'Expected "Investment — protected" badge');
    assert.equal(s2.hasKrwSavings, true, 'Expected KRW-formatted savings ("Saves ~\u20a9...") inside sheet');
    assert.equal(s2.hasMixedUsd, false, 'Must not mix USD "$" symbols inside KRW payment sheet');

    await cdp.screenshot(path.join(SCREENSHOT_DIR, '02-smart-spend-fx.png'));
    console.log(`PASS Scene 2 (KRW FX + Smart Spare Change): krw="${s2.krwAmount}", locked=${s2.lockedCount}, tokens=${s2.totalTokens}, 100% KRW`);

    // =========================================================================
    // SCENE 3: Wrap & Drop Gift Card -> Live Drop + 1200x630 Canvas PNG + Blink
    // =========================================================================
    await cdp.click('[data-close-sheet="smart-sheet"]');
    await sleep(120);
    await cdp.click('#currency-group [data-currency="USD"]');
    await cdp.waitFor(() => !document.getElementById('wrap-drop-btn').disabled,
      { label: 'USD quote and payment refresh' });

    await cdp.click('#wrap-drop-btn');
    await cdp.waitFor(
      () => {
        const v = document.getElementById('wrapped-view');
        const img = document.getElementById('wrapped-png-preview');
        return (
          v &&
          !v.hidden &&
          img &&
          img.src.startsWith('data:image/png;base64,') &&
          img.complete &&
          img.naturalWidth === 1200
        );
      },
      { timeoutMs: 30000, label: 'Wrap & Drop completion and 1200x630 canvas PNG render' }
    );
    await sleep(250);

    const s3 = await cdp.evaluate(`(() => {
      const img = document.getElementById('wrapped-png-preview');
      const shareUrl = document.getElementById('wrapped-share-url')?.value || '';
      const visiblePath = document.getElementById('wrapped-share-path')?.textContent?.trim() || '';
      const dialToUrl = document.getElementById('open-dialto-link')?.href || '';
      const src = img?.src || '';
      const b64 = src.replace(/^data:image\\/png;base64,/, '');
      const approxBytes = Math.floor((b64.length * 3) / 4);
      return {
        giftId: img?.dataset?.giftId || '',
        shareUrl,
        visiblePath,
        dialToUrl,
        naturalWidth: img?.naturalWidth || 0,
        naturalHeight: img?.naturalHeight || 0,
        pngBytes: approxBytes,
        verifyText: document.getElementById('wrapped-verify-pills')?.innerText?.trim() || '',
      };
    })()`);

    assert.match(s3.giftId, /^sd_[a-z0-9]+$/, `Expected real sd_... giftId, got: ${s3.giftId}`);
    assert.equal(s3.visiblePath, `/g/${s3.giftId}`, `Visible share path must show /g/${s3.giftId}, got: ${s3.visiblePath}`);
    assert.equal(s3.naturalWidth, 1200, 'Canvas PNG width must be 1200');
    assert.equal(s3.naturalHeight, 630, 'Canvas PNG height must be 630');
    assert.ok(s3.pngBytes > 25000, `Canvas PNG must be > 25KB, got ${s3.pngBytes} bytes`);

    await verifyBlinkChaining(s3.giftId);
    await cdp.screenshot(path.join(SCREENSHOT_DIR, '03-wrapped-blink-png.png'));
    console.log(`PASS Scene 3 (Wrapped + PNG + Blink): giftId=${s3.giftId}, visiblePath=${s3.visiblePath}, png=${s3.naturalWidth}x${s3.naturalHeight} (${s3.pngBytes}B)`);

    // =========================================================================
    // SCENE 4: Live /g/:id Recipient Unwrap + Peel Animation + Fair-Price Receipt
    // =========================================================================
    const liveShareUrl = `${BASE_URL}/g/${encodeURIComponent(s3.giftId)}`;
    await cdp.send('Page.navigate', { url: liveShareUrl });
    await cdp.waitFor(
      () => {
        const stage = document.getElementById('sealed-stage');
        return stage && !stage.hidden;
      },
      { timeoutMs: 20000, label: 'live /g/:id sealed gift envelope' }
    );
    await sleep(200);

    await cdp.click('#peel-unwrap-btn');
    await cdp.waitFor(
      () => {
        const rev = document.getElementById('revealed-stage');
        return rev && !rev.hidden;
      },
      { timeoutMs: 10000, label: 'peel unwrap animation -> revealed card' }
    );
    await sleep(250);

    await cdp.click('#rev-receipt-btn');
    await cdp.waitFor(
      () => {
        const sheet = document.getElementById('receipt-sheet');
        return sheet && !sheet.hidden;
      },
      { timeoutMs: 10000, label: 'Fair-Price Receipt drawer on /g/:id' }
    );
    await sleep(360);

    const s4 = await cdp.evaluate(`(() => {
      const cardRect = document.getElementById('revealed-foil-card')?.getBoundingClientRect();
      const drawerRect = document.querySelector('#receipt-sheet .sheet-panel')?.getBoundingClientRect();
      return {
        liveValue: document.getElementById('rev-live-value')?.textContent?.trim(),
        noteText: document.getElementById('rev-note-text')?.textContent?.trim(),
        refPrice: document.getElementById('receipt-ref-price')?.textContent?.trim(),
        execPrice: document.getElementById('receipt-exec-price')?.textContent?.trim(),
        simStatus: document.getElementById('tech-sim-status')?.textContent?.trim(),
        devnetStatus: document.getElementById('tech-devnet-status')?.textContent?.trim(),
        sheetText: document.getElementById('receipt-sheet')?.innerText || '',
        cardLeft: cardRect ? Math.round(cardRect.left) : -1,
        cardRight: cardRect ? Math.round(cardRect.right) : -1,
        drawerLeft: drawerRect ? Math.round(drawerRect.left) : -1,
        drawerRight: drawerRect ? Math.round(drawerRect.right) : -1,
      };
    })()`);

    assert.ok(s4.liveValue?.startsWith('$'), `Expected revealed live value, got ${s4.liveValue}`);
    assert.ok(s4.refPrice?.startsWith('$'), `Expected CoinGecko reference price, got ${s4.refPrice}`);
    assert.ok(s4.execPrice?.startsWith('$'), `Expected DEX execution price, got ${s4.execPrice}`);
    assert.equal(s4.sheetText.includes('SIGNED_VERIFIED_AWAITING_FAUCET'), false, 'Raw developer enum must never leak into Receipt');
    assert.equal(s4.sheetText.includes('Awaiting Faucet'), false, 'Loud "Awaiting Faucet" copy must not appear in Receipt');
    assert.ok(
      s4.devnetStatus?.includes('Ed25519 Signed & Verified') || s4.devnetStatus?.includes('Confirmed on Devnet'),
      `Expected calm human Ed25519 status, got: ${s4.devnetStatus}`
    );
    assert.ok(
      s4.simStatus?.includes('Verified PASS'),
      `Expected persisted Mainnet simulation proof on /g/:id, got: ${s4.simStatus}`
    );
    assert.ok(
      s4.cardLeft >= 0 && s4.cardRight < s4.drawerLeft && s4.drawerRight <= 1440,
      `Desktop split layout must not overlap: card=[${s4.cardLeft}..${s4.cardRight}], drawer=[${s4.drawerLeft}..${s4.drawerRight}]`
    );
    assert.ok(s4.sheetText.includes('Data powered by CoinGecko'), 'Receipt must display CoinGecko attribution');

    await cdp.screenshot(path.join(SCREENSHOT_DIR, '04-unwrap-receipt.png'));
    console.log(
      `PASS Scene 4 (Split Unwrap + Receipt Drawer): liveValue=${s4.liveValue}, sim="${s4.simStatus}", devnet="${s4.devnetStatus}", split=[${s4.cardLeft}..${s4.cardRight} | ${s4.drawerLeft}..${s4.drawerRight}]`
    );

    // =========================================================================
    // SCENE 5: Mobile 390x844 Zero-Overflow Check
    // =========================================================================
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 390,
      height: 844,
      deviceScaleFactor: 2,
      mobile: true,
    });
    await cdp.send('Page.navigate', { url: `${BASE_URL}/` });
    await cdp.waitFor(
      () => {
        const card = document.getElementById('active-foil-card');
        const shield = document.getElementById('card-shield-text')?.textContent || '';
        return card && !card.classList.contains('is-loading') && !shield.includes('Checking');
      },
      { timeoutMs: 20000, label: 'mobile 390x844 live render' }
    );
    await sleep(200);

    const mobileMetrics = await cdp.evaluate(`(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
      scrollHeight: document.documentElement.scrollHeight,
    }))()`);

    // Cycle all 5 card themes on mobile to confirm zero overflow or JS errors
    for (const cid of ['gold', 'tsla', 'aapl', 'safe-pick', 'nvda']) {
      await cdp.click(`#card-pills [data-card-id="${cid}"]`);
      await sleep(90);
      const ov = await cdp.evaluate(`document.documentElement.scrollWidth <= window.innerWidth`);
      assert.equal(ov, true, `Mobile overflow detected on card theme: ${cid}`);
    }

    assert.ok(
      mobileMetrics.scrollWidth <= mobileMetrics.innerWidth,
      `Mobile horizontal overflow: ${mobileMetrics.scrollWidth} > ${mobileMetrics.innerWidth}`
    );
    assert.equal(consoleErrors.length, 0, `Total console errors must be 0, got: ${consoleErrors.join('; ')}`);
    assert.equal(pageExceptions.length, 0, `Total page exceptions must be 0, got: ${pageExceptions.join('; ')}`);
    console.log(`PASS Scene 5 (Mobile 390x844 + All 5 Themes): scrollWidth=${mobileMetrics.scrollWidth} <= ${mobileMetrics.innerWidth}, 0 errors`);

    const summary = {
      ok: true,
      baseUrl: BASE_URL,
      giftId: s3.giftId,
      shareUrl: liveShareUrl,
      blinkUrl: `${BASE_URL}/api/actions/gift/${s3.giftId}`,
      dialToUrl: s3.dialToUrl,
      simStatus: s4.simStatus,
      devnetStatus: s4.devnetStatus,
      canvasPng: { width: s3.naturalWidth, height: s3.naturalHeight, bytes: s3.pngBytes },
      desktopOverflow: false,
      mobileOverflow: false,
      consoleErrors: 0,
      pageExceptions: 0,
      screenshots: [
        'docs/screenshots/01-main-foil-shield.png',
        'docs/screenshots/02-smart-spend-fx.png',
        'docs/screenshots/03-wrapped-blink-png.png',
        'docs/screenshots/04-unwrap-receipt.png',
      ],
    };
    console.log('E2E_SUMMARY_JSON=' + JSON.stringify(summary));
  } finally {
    if (cdp) cdp.close();
    if (chromeProc) killProcessTree(chromeProc.pid);
    for (let attempt = 0; attempt < 5; attempt++) {
      await sleep(350);
      try {
        fs.rmSync(userDataDir, { recursive: true, force: true });
        if (!fs.existsSync(userDataDir)) break;
      } catch {
        // Retry while Windows releases Chrome file handles
      }
    }
  }
}

main().catch((err) => {
  console.error('E2E_FAILED:', err?.stack || err);
  process.exit(1);
});
