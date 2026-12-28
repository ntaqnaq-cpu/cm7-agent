/* sb-bridge.js — جسر Space Base مع لوحة التحكم
 * يعمل خارج حزمة اللعبة: لا يلمس منطق اللعبة ولا يمنعها من الإقلاع.
 * قاعدة صارمة: إذا ما وصل للسيرفر، اللعبة تلعب عادي. ما في أي انتظار قبل البدء.
 */
(function () {
  'use strict';

  var params = new URLSearchParams(location.search);
  var BASE = params.get('sbapi') || 'https://sb-admin.kkvkkkkkkk100.workers.dev';
  var POLL_MS = 5000;
  var TIMEOUT_MS = 6000;
  var DEV_KEY = 'sb_device_id';
  var ERR_MAX = 5;

  var state = { ok: false, maintenance: false, banned: false, online: 0, ann: '', version: 0 };
  var errorsSent = 0;
  var annShown = '';
  var overlay = null;
  var badge = null;
  var toast = null;
  var toastTimer = null;

  function deviceId() {
    var id = '';
    try { id = localStorage.getItem(DEV_KEY) || ''; } catch (e) { id = ''; }
    if (!id || id.length < 8) {
      var a = '0123456789abcdef';
      id = '';
      for (var i = 0; i < 16; i++) id += a[Math.floor(Math.random() * 16)];
      try { localStorage.setItem(DEV_KEY, id); } catch (e) {}
    }
    return id;
  }
  var DEVICE = deviceId();

  function post(path, body) {
    if (!window.fetch) return Promise.reject(new Error('no-fetch'));
    var ctrl = null;
    var opts = { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) };
    try {
      ctrl = new AbortController();
      opts.signal = ctrl.signal;
      setTimeout(function () { try { ctrl.abort(); } catch (e) {} }, TIMEOUT_MS);
    } catch (e) {}
    return fetch(BASE + path, opts).then(function (r) {
      return r.text().then(function (t) {
        var d = null;
        try { d = JSON.parse(t); } catch (e) { d = null; }
        return { status: r.status, data: d };
      });
    });
  }

  function ensureUI() {
    if (!badge) {
      badge = document.createElement('div');
      badge.id = 'sb-online';
      badge.style.cssText = 'position:fixed;left:8px;bottom:8px;z-index:9998;font:600 12px/1.2 system-ui,sans-serif;' +
        'color:#dfe9ff;background:rgba(10,14,24,.72);border:1px solid rgba(120,160,255,.35);border-radius:10px;' +
        'padding:5px 8px;pointer-events:none;display:none';
      document.body.appendChild(badge);
    }
    if (!overlay) {
      overlay = document.createElement('div');
      overlay.id = 'sb-overlay';
      overlay.style.cssText = 'position:fixed;inset:0;z-index:9999;display:none;align-items:center;justify-content:center;' +
        'background:rgba(4,6,12,.94);color:#eaf0ff;font:600 16px/1.7 system-ui,sans-serif;text-align:center;padding:24px;' +
        'direction:rtl;touch-action:none';
      document.body.appendChild(overlay);
    }
  }

  function showOverlay(html) {
    ensureUI();
    overlay.innerHTML = html;
    overlay.style.display = 'flex';
  }
  function hideOverlay() {
    if (overlay) overlay.style.display = 'none';
  }

  function setBadge(n) {
    ensureUI();
    if (n > 0) {
      badge.textContent = '👥 ' + n;
      badge.style.display = 'block';
    } else {
      badge.style.display = 'none';
    }
  }

  function showToast(text) {
    if (!text) return;
    if (!toast) {
      toast = document.createElement('div');
      toast.id = 'sb-ann';
      toast.style.cssText = 'position:fixed;top:10px;left:50%;transform:translateX(-50%);z-index:9999;max-width:86vw;' +
        'background:rgba(28,18,54,.95);border:1px solid rgba(140,110,255,.5);border-radius:12px;color:#fff;' +
        'font:600 14px/1.5 system-ui,sans-serif;padding:10px 14px;text-align:center;direction:rtl;pointer-events:none';
      document.body.appendChild(toast);
    }
    toast.textContent = text;
    toast.style.display = 'block';
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { if (toast) toast.style.display = 'none'; }, 9000);
  }

  function maintenanceScreen(msg) {
    showOverlay(
      '<div><div style="font-size:34px;margin-bottom:10px">🛠</div>' +
      '<div style="font-size:19px;font-weight:800;margin-bottom:8px">اللعبة تحت الصيانة</div>' +
      '<div style="opacity:.85;font-size:15px">' + escapeHtml(msg || 'نرجع بعد شوي.') + '</div>' +
      '<button id="sb-retry" style="margin-top:18px;padding:12px 22px;border-radius:12px;border:0;font:800 15px system-ui;' +
      'background:linear-gradient(90deg,#7df9ff,#9d7bff);color:#0a0616">جرّب مرة تانية</button></div>'
    );
    var b = document.getElementById('sb-retry');
    if (b) b.addEventListener('click', function () { tick(); });
  }

  function bannedScreen() {
    showOverlay(
      '<div><div style="font-size:34px;margin-bottom:10px">🚫</div>' +
      '<div style="font-size:19px;font-weight:800">تم إيقاف هذا الجهاز عن اللعب</div>' +
      '<div style="opacity:.8;font-size:14px;margin-top:8px">إذا بتظن إنه خطأ، كلّم صاحب اللعبة.</div></div>'
    );
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function tick() {
    post('/p', { id: DEVICE, v: 'web' }).then(function (r) {
      if (r.status === 403) {
        state.ok = true;
        state.banned = true;
        bannedScreen();
        return;
      }
      if (r.status !== 200 || !r.data) {
        setBadge(0);
        return;
      }
      state.ok = true;
      if (r.data.maintenance) {
        state.maintenance = true;
        maintenanceScreen(r.data.msg);
        setBadge(0);
        return;
      }
      if (state.maintenance || state.banned) {
        state.maintenance = false;
        state.banned = false;
        hideOverlay();
      }
      state.online = Number(r.data.online || 0);
      setBadge(state.online);
      if (r.data.ann && r.data.ann.text && r.data.ann.text !== annShown) {
        annShown = r.data.ann.text;
        showToast(r.data.ann.text);
      }
    }).catch(function () {
      setBadge(0);
    });
  }

  function reportError(msg, stack) {
    if (errorsSent >= ERR_MAX) return;
    errorsSent++;
    try {
      post('/e', { id: DEVICE, msg: String(msg || '').slice(0, 300), stack: String(stack || '').slice(0, 800), v: 'web' }).catch(function () {});
    } catch (e) {}
  }

  window.addEventListener('error', function (e) {
    reportError((e && e.message) || 'error', (e && e.error && e.error.stack) || '');
  });
  window.addEventListener('unhandledrejection', function (e) {
    reportError('unhandledrejection: ' + ((e && e.reason && e.reason.message) || e.reason || ''), '');
  });

  function start() {
    try {
      ensureUI();
      tick();
      setInterval(tick, POLL_MS);
    } catch (e) {
      try { console.warn('sb-bridge:', e && e.message); } catch (e2) {}
    }
  }
  if (document.readyState === 'complete' || document.readyState === 'interactive') setTimeout(start, 0);
  else window.addEventListener('load', start);

  window.SB_BRIDGE = { state: state, device: DEVICE, tick: tick, base: BASE };
})();
