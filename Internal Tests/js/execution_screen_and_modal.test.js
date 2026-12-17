// Internal regression test (not deployed). Run from project root:
//   node "Internal Tests/js/execution_screen_and_modal.test.js"
// Two things that only matter in a real browser, so they are checked here against
// the REAL code sliced out of script.js (no browser, no network):
//   1. the screen wake lock: held while a run is in progress, released when it
//      ends, taken again when the tab comes back, and never able to stop a run;
//   2. the consent dialog: embedded in Meta Console the OUTER page scrolls, so a
//      position:fixed overlay lands off screen - the dialog must then be anchored
//      to the button that opened it.
const fs = require('fs'); const assert = require('assert'); const path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const src = fs.readFileSync(path.join(ROOT, 'script.js'), 'utf8');
const html = fs.readFileSync(path.join(ROOT, 'createbulkdata.html'), 'utf8');
let checks = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); checks++; };

const slice = (startMarker, endMarker) => {
  const s = src.indexOf(startMarker); assert.ok(s >= 0, 'missing ' + startMarker);
  const e = src.indexOf(endMarker, s); assert.ok(e > s, 'missing end ' + endMarker);
  return src.slice(s, e);
};

// --- DOM-lite ---------------------------------------------------------------
class FakeClassList {
  constructor(initial) { this.set = new Set(initial || []); }
  add(c) { this.set.add(c); }
  remove(c) { this.set.delete(c); }
  contains(c) { return this.set.has(c); }
  toggle(c, on) { if (on) this.add(c); else this.remove(c); }
}
class FakeNode {
  constructor(tag) { this.tag = tag || 'div'; this.classList = new FakeClassList(['hidden']); this.style = {}; this.listeners = {}; this.rect = { top: 0 }; this.scrolled = null; }
  addEventListener(t, fn) { (this.listeners[t] = this.listeners[t] || []).push(fn); }
  fire(t, e) { (this.listeners[t] || []).forEach(fn => fn(e)); }
  getBoundingClientRect() { return this.rect; }
  scrollIntoView(opts) { this.scrolled = opts; }
  querySelector() { return this.box; }
}

// =============================================================================
// 1. SCREEN WAKE LOCK
// =============================================================================
const wakeSrc = slice('// SCREEN WAKE LOCK', 'function startExecution');

function wakeHarness({ supported = true, fail = false } = {}) {
  const badge = new FakeNode();
  const docListeners = {};
  const sentinel = {};
  const released = [];
  const lock = {
    listeners: {},
    addEventListener(t, fn) { (this.listeners[t] = this.listeners[t] || []).push(fn); },
    release() { released.push(1); return Promise.resolve(); }
  };
  const navigator = supported
    ? { wakeLock: { request: (type) => fail ? Promise.reject(new Error('denied')) : Promise.resolve(Object.assign(lock, { type })) } }
    : {};
  const document = {
    getElementById: (id) => (id === 'wake-lock-badge' ? badge : null),
    addEventListener: (t, fn) => { (docListeners[t] = docListeners[t] || []).push(fn); },
    visibilityState: 'visible'
  };
  const sandbox = { navigator, document, window: sentinel, console: { log() {}, warn() {} } };
  const fn = new Function('navigator', 'document', 'window', 'console',
    wakeSrc + '\nreturn { acquireScreenWakeLock, releaseScreenWakeLock, get lock(){ return screenWakeLock; } };');
  const api = fn(sandbox.navigator, sandbox.document, sandbox.window, sandbox.console);
  return { api, badge, docListeners, lock, released, window: sentinel, document };
}

(async () => {
  // held during a run, badge shown
  let h = wakeHarness();
  await h.api.acquireScreenWakeLock();
  ok(h.api.lock && h.api.lock.type === 'screen', 'a screen wake lock is requested for a run');
  ok(!h.badge.classList.contains('hidden'), 'the badge tells the user the screen is held');

  // released when the run ends
  h.api.releaseScreenWakeLock();
  ok(h.released.length === 1 && h.api.lock === null, 'the lock is released when the run ends');
  ok(h.badge.classList.contains('hidden'), 'the badge goes away with the lock');

  // the browser dropping the lock is handled
  h = wakeHarness();
  await h.api.acquireScreenWakeLock();
  h.lock.listeners.release.forEach(fn => fn());
  ok(h.api.lock === null && h.badge.classList.contains('hidden'),
    'a lock released by the browser is forgotten, not reported as held');

  // taken again when the tab comes back, but only during a run
  h = wakeHarness();
  h.window.isExecutionActive = true;
  h.docListeners.visibilitychange.forEach(fn => fn());
  await new Promise(r => setImmediate(r));
  ok(h.api.lock !== null, 'returning to the tab during a run takes the lock again');

  h = wakeHarness();
  h.window.isExecutionActive = false;
  h.docListeners.visibilitychange.forEach(fn => fn());
  await new Promise(r => setImmediate(r));
  ok(h.api.lock === null, 'no lock is taken when no run is in progress');

  // a browser without the API, or a refusal, must not break anything
  h = wakeHarness({ supported: false });
  await h.api.acquireScreenWakeLock();
  ok(h.api.lock === null && h.badge.classList.contains('hidden'),
    'an unsupported browser just runs without the lock');
  h = wakeHarness({ fail: true });
  await h.api.acquireScreenWakeLock();
  ok(h.api.lock === null, 'a refused request is swallowed, never thrown into the run');

  // wired into the run's start and finish
  ok(/window\.isExecutionActive = true;[\s\S]{0,200}acquireScreenWakeLock\(\)/.test(src),
    'startExecution takes the lock');
  ok(/function completeExecution\(\)[\s\S]{0,120}releaseScreenWakeLock\(\)/.test(src),
    'completeExecution releases it');
  ok(/id="wake-lock-badge"[\s\S]{0,200}hidden/.test(html), 'the badge starts hidden in the page');

  // =============================================================================
  // 2. CONSENT DIALOG POSITION
  // =============================================================================
  const modalSrc = slice('// Opens the consent dialog WHERE THE USER IS.', 'function validateConsentForm');

  function modalHarness({ scrollsItself, triggerTop }) {
    const box = new FakeNode();
    const modal = new FakeNode();
    modal.box = box;
    const trigger = new FakeNode();
    trigger.rect = { top: triggerTop };
    const doc = { scrollHeight: scrollsItself ? 4000 : 2000, clientHeight: scrollsItself ? 800 : 2000 };
    const elements = { consentModal: modal, consentBtn: trigger, consentCheckbox: null, consentFeedback: null };
    const fn = new Function('document', 'window', 'elements', 'isPreReqChecked', 'preReqFeedback', 'validateConsentForm',
      modalSrc + '\nreturn { showConsentModal, hideConsentModal };');
    const api = fn({ documentElement: doc }, { scrollY: 0 }, elements, false, '', () => {});
    return { api, modal, box, trigger };
  }

  // standalone page: the document scrolls, so the normal centred overlay is kept
  let m = modalHarness({ scrollsItself: true, triggerTop: 600 });
  m.api.showConsentModal(m.trigger);
  ok(!m.modal.classList.contains('anchored'), 'on its own page the dialog stays centred in the viewport');
  ok(!m.modal.classList.contains('hidden'), 'the dialog is shown');
  ok(!m.box.style.marginTop, 'no anchoring offset is applied there');

  // embedded: the outer page scrolls, so the dialog is anchored to the button
  m = modalHarness({ scrollsItself: false, triggerTop: 1500 });
  m.api.showConsentModal(m.trigger);
  ok(m.modal.classList.contains('anchored'), 'embedded, the dialog is anchored instead of fixed');
  ok(m.box.style.marginTop === '1460px', 'it sits just above the button that opened it, not at the top of the page');
  ok(m.modal.style.height === '2000px', 'the dimmed backdrop still covers the whole embedded page');
  ok(m.box.scrolled && m.box.scrolled.block === 'center', 'and it is scrolled into view');

  // a button near the very top does not push the dialog off the page
  m = modalHarness({ scrollsItself: false, triggerTop: 10 });
  m.api.showConsentModal(m.trigger);
  ok(m.box.style.marginTop === '8px', 'a trigger near the top clamps instead of going negative');

  // reopening after a standalone-style open clears the anchoring
  m = modalHarness({ scrollsItself: true, triggerTop: 600 });
  m.modal.classList.add('anchored');
  m.modal.style.height = '999px';
  m.box.style.marginTop = '999px';
  m.api.showConsentModal(m.trigger);
  ok(!m.modal.classList.contains('anchored') && !m.modal.style.height && !m.box.style.marginTop,
    'anchoring from a previous open is cleared');

  m.api.hideConsentModal();
  ok(m.modal.classList.contains('hidden'), 'hiding the dialog works');

  ok(/\.consent-modal-overlay\.anchored\s*\{[^}]*position:\s*absolute/.test(html),
    'the anchored overlay is absolutely positioned in the stylesheet');

  console.log(`execution_screen_and_modal: ${checks} checks passed`);
})().catch(err => { console.error(err); process.exit(1); });
