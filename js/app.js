/* ============================================================================
 * CheckLive — bảng theo dõi theo UID Telegram
 * Dữ liệu: trang KHÔNG chứa khoá cơ sở dữ liệu. Người dùng đăng nhập bằng
 *   Telegram Login Widget; n8n xác minh chữ ký bằng bot token rồi cấp token
 *   phiên. Mọi yêu cầu gửi token phiên qua webhook n8n (cfg.WEBHOOK_URL);
 *   server tự suy ra UID Telegram và chỉ trả dữ liệu của đúng UID đó.
 * Thao tác thêm / sửa / tạm dừng / xóa: webhook chỉ cho đúng UID sở hữu.
 * Thông báo đẩy: OneSignal Web SDK v16 (tuỳ chọn) — gắn thiết bị với UID (OneSignal.login)
 *   để chỉ nhận thông báo của nick thuộc UID đó; bấm thông báo mở link (?nick=… / link FB).
 * PWA: manifest + service worker + cài ứng dụng
 * Ghi chú: mọi chữ hiển thị cho người dùng đều bằng tiếng Việt đơn giản, không dùng thuật ngữ kỹ thuật.
 * ========================================================================== */
(function () {
  'use strict';

  var DEFAULTS = {
    WEBHOOK_URL: '',
    UPLOAD_URL: '',
    BROADCAST_URL: '',
    ONESIGNAL_APP_ID: '',
    TELEGRAM_BOT_USERNAME: 'Dvfb_live_bot',
    SITE_NAME: 'CheckLive',
    SITE_TAGLINE: 'Cập nhật trạng thái tự động',
    POLL_SECONDS: 20,
    SHOW_NOTES: true,
    SHOW_PAUSED: true,
  };
  var cfg = Object.assign({}, DEFAULTS, window.CHECKLIVE_CONFIG || {});
  var SESSION_KEY = 'checklive-web-session';
  var REF_KEY = 'checklive-ref-code';

  var STATUS = {
    live: { tone: 'live', label: 'LIVE' },
    die: { tone: 'die', label: 'DIE' },
    pending: { tone: 'wait', label: 'ĐANG CHỜ' },
    unknown: { tone: 'wait', label: 'CHƯA RÕ' },
  };
  var KIND = { username: 'Username', profile: 'Hồ sơ', page: 'Trang' };
  // Logo + màu thương hiệu thật của từng ứng dụng (SVG nội tuyến, không cần tải ảnh ngoài)
  var BRAND_ICONS = {
    facebook: '<span class="brand-badge brand-fb" aria-hidden="true"><svg viewBox="0 0 24 24"><path fill="#fff" d="M13.5 21v-7h2.3l.35-2.7H13.5V9.6c0-.78.22-1.3 1.33-1.3h1.42V5.88c-.25-.03-1.1-.1-2.08-.1-2.06 0-3.47 1.26-3.47 3.57v2H8.4V14h2.3v7h2.8z"/></svg></span>',
    instagram: '<span class="brand-badge brand-ig" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="1.9"><rect x="5" y="5" width="14" height="14" rx="4.2"/><circle cx="12" cy="12" r="3.4"/><circle cx="16.9" cy="7.1" r="1.05" fill="#fff" stroke="none"/></svg></span>',
    tiktok: '<span class="brand-badge brand-tt" aria-hidden="true"><svg viewBox="0 0 24 24"><path fill="#25F4EE" d="M14.2 4.2h2.3c.25 1.9 1.5 3.4 3.5 3.8v2.4c-1.4-.05-2.6-.5-3.6-1.25v5.35a5.35 5.35 0 1 1-5.35-5.35c.32 0 .63.03.93.08v2.55a2.9 2.9 0 1 0 2.05 2.78V4.2z"/><path fill="#FE2C55" d="M13.6 4.6h2.3c.25 1.9 1.5 3.4 3.5 3.8v2.4c-1.4-.05-2.6-.5-3.6-1.25v5.35a5.35 5.35 0 1 1-5.35-5.35c.32 0 .63.03.93.08v2.55a2.9 2.9 0 1 0 2.05 2.78V4.6z"/><path fill="#fff" d="M13.9 4.4h2.3c.25 1.9 1.5 3.4 3.5 3.8v2.4c-1.4-.05-2.6-.5-3.6-1.25v5.35a5.35 5.35 0 1 1-5.35-5.35c.32 0 .63.03.93.08v2.55a2.9 2.9 0 1 0 2.05 2.78V4.4z"/></svg></span>',
  };
  var PLATFORMS = {
    facebook: { label: 'Facebook' },
    instagram: { label: 'Instagram' },
    tiktok: { label: 'TikTok' },
  };
  var TABS = [
    { id: 'all', label: 'Tất cả', icon: '📋' },
    { id: 'live', label: 'LIVE', icon: '🟢' },
    { id: 'die', label: 'DIE', icon: '🔴' },
    { id: 'wait', label: 'Đang chờ', icon: '⏳' },
    { id: 'paused', label: 'Tạm dừng', icon: '⏸' },
  ];
  var PALETTES = [
    ['#6366f1', '#06b6d4'], ['#8b5cf6', '#ec4899'], ['#0ea5e9', '#22d3ee'],
    ['#f59e0b', '#ef4444'], ['#10b981', '#0ea5e9'], ['#f43f5e', '#8b5cf6'],
    ['#14b8a6', '#6366f1'], ['#eab308', '#f97316'],
  ];
  var ARROW_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 17 17 7M9 7h8v9"/></svg>';
  var THEME_KEY = 'checklive-theme';

  var state = {
    targets: [],
    ownerUid: '',
    ownerName: '',
    token: '',
    platformFilter: 'all',
    paywall: null,
    paywallBlocked: false,
    payment: null,
    paymentStarting: false,
    payPrice: 30000,
    payDays: 30,
    payMonths: 1,
    payPackages: { '1': 30000, '3': 80000, '6': 150000, '12': 300000 },
    access: null,
    telegramNotify: true,
    tgPrefBusy: false,
    filter: 'all',
    search: '',
    sortBy: 'created',
    onlyNotes: false,
    setup: false,
    libError: false,
    error: null,
    loaded: false,
    lastSync: null,
    conn: 'connecting',
    highlightUrl: null,
    flashUrl: null,
    newUrls: {},
    pendingScroll: null,
    deepLinkWanted: null,
    sharedUrl: null,
    addPending: false,
    historyUrl: null,
    adminStats: null,
    quietBusy: false,
    locked: null,
    giftQuote: null,
    giftBusy: false,
    memberSyncAt: 0,
    adminGifts: null,
    adminFeedback: null,
    adminFeedbackCounts: null,
    promoBanners: [],
    broadcastPhotos: [],
    appSubs: null,
    appSubsLoading: false,
    appSubsError: '',
  };

  var pollingTimer = null;
  var payPollTimer = null;
  var payClockTimer = null;
  var renderTimer = null;
  var flashTimer = null;
  var oneSignal = null;
  var deferredPrompt = null;
  var lastListSig = '';
  var lastTabsSig = '';
  var lastPlatformSig = '';
  var editingUrl = null;
  var deletingUrl = null;
  var addingBusy = false;
  var tgBusy = false;
  var loggingIn = false;
  var notifyBusy = false;
  var notifyFailed = false;

  /* ------------------------------------------------------------------ helpers */
  function $(sel, root) { return (root || document).querySelector(sel); }
  function esc(v) {
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function pad(n) { return String(n).padStart(2, '0'); }
  function webhookUrl() {
    var url = String(cfg.WEBHOOK_URL || '').trim();
    if (!/^https?:\/\/[^\s]+$/i.test(url)) return '';
    if (url.indexOf('YOUR-') !== -1 || url.indexOf('YOUR_') !== -1) return '';
    return url;
  }
  function isConfigured() {
    return !!webhookUrl();
  }
  function uploadWebhookUrl() {
    var u = String(cfg.UPLOAD_URL || '').trim();
    if (/^https?:\/\/[^\s]+$/i.test(u) && u.indexOf('YOUR-') === -1 && u.indexOf('YOUR_') === -1) return u;
    var w = webhookUrl();
    if (!w) return '';
    return w.replace(/\/checklive-web\/?(\?.*)?$/i, '/checklive-upload-photo');
  }
  function broadcastWebhookUrl() {
    var u = String(cfg.BROADCAST_URL || '').trim();
    if (/^https?:\/\/[^\s]+$/i.test(u) && u.indexOf('YOUR-') === -1 && u.indexOf('YOUR_') === -1) return u;
    var w = webhookUrl();
    if (w && /\/checklive-web\/?(\?.*)?$/i.test(w)) return w.replace(/\/checklive-web\/?(\?.*)?$/i, '/checklive-broadcast-v2');
    var up = uploadWebhookUrl();
    if (up && /\/checklive-upload-photo\/?(\?.*)?$/i.test(up)) return up.replace(/\/checklive-upload-photo\/?(\?.*)?$/i, '/checklive-broadcast-v2');
    return '';
  }
  function appPushWebhookUrl() {
    var u = String(cfg.APP_PUSH_URL || '').trim();
    if (/^https?:\/\/[^\s]+$/i.test(u) && u.indexOf('YOUR-') === -1 && u.indexOf('YOUR_') === -1) return u;
    var w = webhookUrl();
    if (!w) return '';
    return w.replace(/\/checklive-web\/?(\?.*)?$/i, '/checklive-app-push');
  }
  // Gửi yêu cầu dạng form (không gây preflight CORS) tới webhook n8n.
  // Trả về {ok:true,...} hoặc {ok:false, error:'network'} — không bao giờ ném lỗi ra ngoài.
  function webCall(payload) {
    var url = webhookUrl();
    if (!url) return Promise.resolve({ ok: false, error: 'disabled' });
    var data = Object.assign({}, payload || {});
    // Token phiên đăng nhập được gửi tự động; server tự suy ra UID, không nhận UID từ trình duyệt.
    if (state.token && data.token === undefined) data.token = state.token;
    var body = new URLSearchParams();
    Object.keys(data).forEach(function (k) {
      var v = data[k];
      if (v !== undefined && v !== null) body.set(k, String(v));
    });
    return fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
      cache: 'no-store',
    }).then(function (res) {
      if (!res || !res.ok) throw new Error('HTTP ' + (res ? res.status : '?'));
      return res.json();
    }).then(function (data) {
      if (data && typeof data === 'object') return data;
      return { ok: false, error: 'network' };
    }).catch(function (err) {
      console.warn('webhook error', err);
      return { ok: false, error: 'network' };
    });
  }
  // Gửi thông báo Telegram qua workflow riêng checklive-broadcast (tuần tự, báo lỗi rõ ràng).
  // Trả {ok:false, error:'no_workflow'} nếu workflow chưa import/Active để còn fallback đường cũ.
  function broadcastCall(payload) {
    var url = broadcastWebhookUrl();
    if (!url) return Promise.resolve({ ok: false, error: 'no_workflow' });
    var data = Object.assign({}, payload || {});
    if (state.token && data.token === undefined) data.token = state.token;
    var body = new URLSearchParams();
    Object.keys(data).forEach(function (k) {
      var v = data[k];
      if (v !== undefined && v !== null) body.set(k, String(v));
    });
    return fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
      cache: 'no-store',
    }).then(function (res) {
      if (!res) return { ok: false, error: 'no_workflow' };
      if (res.status === 404 || res.status === 405) return { ok: false, error: 'no_workflow' };
      if (!res.ok) return { ok: false, error: 'server', message: 'Máy chủ gửi thông báo trả lỗi HTTP ' + res.status + ' — kiểm tra workflow gửi thông báo đã Active và chọn credential Postgres.' };
      return res.json().then(function (d) {
        return (d && typeof d === 'object') ? d : { ok: false, error: 'server', message: 'Máy chủ gửi thông báo trả dữ liệu không hợp lệ.' };
      }).catch(function () { return { ok: false, error: 'server', message: 'Máy chủ gửi thông báo trả dữ liệu không hợp lệ.' }; });
    }).catch(function () {
      // Workflow riêng chưa Active thường trả 404 không kèm CORS nên trình duyệt báo lỗi mạng;
      // coi như chưa có workflow để còn tự chuyển sang đường dự phòng qua checklive-web.
      return { ok: false, error: 'no_workflow' };
    });
  }
  // Gửi thông báo ứng dụng OneSignal qua workflow checklive-app-push (gửi thử tới UID admin hoặc gửi riêng cho danh sách UID).
  function appPushCall(payload) {
    var url = appPushWebhookUrl();
    if (!url) return Promise.resolve({ ok: false, error: 'no_workflow' });
    var data = Object.assign({}, payload || {});
    if (state.token && data.token === undefined) data.token = state.token;
    var body = new URLSearchParams();
    Object.keys(data).forEach(function (k) {
      var v = data[k];
      if (v !== undefined && v !== null) body.set(k, String(v));
    });
    return fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
      cache: 'no-store',
    }).then(function (res) {
      if (!res) return { ok: false, error: 'network' };
      if (res.status === 404 || res.status === 405) return { ok: false, error: 'no_workflow' };
      if (!res.ok) return { ok: false, error: 'server', message: 'Máy chủ thông báo ứng dụng trả lỗi HTTP ' + res.status + ' — kiểm tra workflow Thông báo ứng dụng đã Active và chọn credential Postgres.' };
      return res.json().then(function (d) {
        return (d && typeof d === 'object') ? d : { ok: false, error: 'server', message: 'Máy chủ thông báo ứng dụng trả dữ liệu không hợp lệ.' };
      }).catch(function () { return { ok: false, error: 'server', message: 'Máy chủ thông báo ứng dụng trả dữ liệu không hợp lệ.' }; });
    }).catch(function () { return { ok: false, error: 'network' }; });
  }
  function oneSignalConfigured() {
    var id = String(cfg.ONESIGNAL_APP_ID || '').trim();
    return id.length > 8 && id.indexOf('YOUR_') === -1;
  }
  function validTelegramUid(uid) {
    return /^-?[0-9]{3,30}$/.test(String(uid || '').trim());
  }
  function isLoggedIn() {
    return !!state.token && validTelegramUid(state.ownerUid);
  }
  function applyUidUi() {
    var logged = isLoggedIn();
    var needsSetup = !!state.setup || !!state.libError;
    var paywall = logged && !!state.paywall;
    var paywallBlocked = paywall && !!state.paywallBlocked;
    var locked = logged && !!state.locked;
    var gate = $('#uid-gate');
    if (gate) gate.hidden = logged || needsSetup;
    var content = $('#app-content');
    if (content) content.hidden = (!logged && !needsSetup) || (paywallBlocked && !needsSetup) || locked;
    var pw = $('#paywall');
    if (pw) pw.hidden = !(paywall && !needsSetup) || locked;
    // Nút thanh toán luôn có cho khách (dùng thử / đã trả phí); admin được miễn phí nên ẩn.
    var payBtn = $('#btn-payment');
    if (payBtn) {
      var isAdmin = !!(state.access && state.access.reason === 'admin');
      payBtn.hidden = !logged || needsSetup || isAdmin || paywall || locked;
    }
    var reportBtn = $('#btn-report');
    if (reportBtn) reportBtn.hidden = !logged || needsSetup || paywall || locked;
    var adminBtn = $('#btn-admin');
    if (adminBtn) adminBtn.hidden = !(logged && state.access && state.access.reason === 'admin') || needsSetup || locked;
    updateBulkButtons();
    if (!logged && !needsSetup) startTelegramLogin(false);
  }
  function fmtAbs(ts) {
    var n = Number(ts);
    if (!n) return '—';
    var d = new Date((n + 7 * 3600) * 1000);
    return pad(d.getUTCHours()) + ':' + pad(d.getUTCMinutes()) + ':' + pad(d.getUTCSeconds()) + ' ' + pad(d.getUTCDate()) + '/' + pad(d.getUTCMonth() + 1) + '/' + d.getUTCFullYear();
  }
  function fmtClock(ts) {
    var d = ts ? new Date(ts) : new Date();
    return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
  }
  function fmtDur(ms) {
    var v = Math.max(0, Math.round(Number(ms) || 0));
    if (v < 1000) return String(Math.round(v / 10) / 100).replace('.', ',') + ' giây';
    var total = Math.max(0, Math.round(v / 1000));
    var units = [
      [Math.floor(total / 86400), 'ngày'],
      [Math.floor((total % 86400) / 3600), 'giờ'],
      [Math.floor((total % 3600) / 60), 'phút'],
      [total % 60, 'giây'],
    ];
    var start = 0;
    while (start < units.length - 1 && !units[start][0]) start += 1;
    var parts = [];
    for (var i = start; i < units.length; i++) parts.push(units[i][0] + ' ' + units[i][1]);
    return parts.join(' ');
  }
  function safeUrl(raw) {
    var v = String(raw || '').trim();
    return /^https?:\/\//i.test(v) ? v : '#';
  }
  function safeAvatarUrl(raw) {
    var v = String(raw || '').trim();
    if (!/^https?:\/\//i.test(v) || v.length > 1200) return '';
    return v;
  }
  function prettyUrl(raw) {
    return String(raw || '').replace(/^https?:\/\/(www\.|m\.)?/i, '').replace(/\/+$/, '');
  }
  function hashCode(str) {
    var h = 0;
    for (var i = 0; i < str.length; i++) h = ((h << 5) - h + str.charCodeAt(i)) | 0;
    return Math.abs(h);
  }
  function paletteFor(t) {
    return PALETTES[hashCode(String(t.handle || t.url || t.display_name || 'x')) % PALETTES.length];
  }
  function displayName(t) {
    var nm = String(t.display_name || '').trim();
    if (nm) return nm;
    if (t.kind === 'username' && t.handle) return '@' + t.handle;
    if (t.handle) return 'ID ' + t.handle;
    return t.url || 'Nick';
  }
  function initialOf(t) {
    var nm = String(t.display_name || t.handle || '?').trim();
    var m = nm.match(/[A-Za-zÀ-ỹ0-9]/);
    return (m ? m[0] : '?').toUpperCase();
  }
  function uidOf(t) {
    var uid = String(t.fb_uid || '').trim();
    if (uid) return uid;
    if (t.kind === 'profile' || t.kind === 'page') return String(t.handle || '').trim();
    return '';
  }
  function viewOf(t) {
    var st = String(t.status || 'pending').toLowerCase();
    var base = STATUS[st] || STATUS.unknown;
    if (t.paused) return { tone: 'paused', label: 'TẠM DỪNG', base: base };
    return base;
  }
  function changeLabel(t) {
    var st = String(t.status || 'pending').toLowerCase();
    var lc = Number(t.live_count || 0);
    var dc = Number(t.die_count || 0);
    if (st === 'die') return lc > 0 ? 'LIVE → DIE' : 'DIE';
    if (st === 'live') return dc > 0 ? 'DIE → LIVE' : 'LIVE';
    return 'Đổi trạng thái';
  }
  // Chỉ hiện "Thời gian xử lý" trên thẻ khi nick đã từng chuyển đổi LIVE ↔ DIE.
  function hasStatusTransition(t) {
    var st = String(t.status || 'pending').toLowerCase();
    var lc = Number(t.live_count || 0);
    var dc = Number(t.die_count || 0);
    return (st === 'die' && lc > 0) || (st === 'live' && dc > 0);
  }
  // Thời gian xử lý = từ lúc thêm nick (created_at) đến lúc chuyển đổi trạng thái (last_changed_at),
  // KHÔNG phải thời gian webhook dò nick chạy (last_latency_ms chỉ là thời gian dò nội bộ).
  function processingMs(t) {
    if (!t || !hasStatusTransition(t)) return null;
    var start = Number(t.created_at || 0);
    var end = Number(t.last_changed_at || 0);
    if (!start || !end || end < start) return null;
    return Math.max(0, (end - start) * 1000);
  }
  function liveModeLabel(mode) {
    var m = String(mode || 'all').toLowerCase();
    if (m === 'live') return '🟢 Chỉ báo LIVE';
    if (m === 'die') return '🔴 Chỉ báo DIE';
    if (m === 'off') return '🔕 Tắt cảnh báo';
    return '';
  }
  function normalizeRow(row) {
    var r = row || {};
    var out = {};
    Object.keys(r).forEach(function (k) { out[k] = r[k]; });
    out.url = String(r.url || '').trim();
    out.handle = String(r.handle || '').trim();
    out.kind = String(r.kind || '').trim().toLowerCase();
    out.platform = String(r.platform || 'facebook').trim().toLowerCase();
    out.display_name = r.display_name == null ? null : String(r.display_name);
    out.fb_uid = r.fb_uid == null ? null : String(r.fb_uid);
    out.avatar_url = r.avatar_url == null ? null : String(r.avatar_url);
    out.note = r.note == null ? null : String(r.note);
    out.label = r.label == null ? '' : String(r.label);
    out.watch_name = r.watch_name !== false;
    out.watch_avatar = r.watch_avatar !== false;
    out.watch_verified = r.watch_verified !== false;
    out.is_verified = r.is_verified === true;
    out.status = String(r.status || 'pending').toLowerCase();
    out.paused = !!r.paused;
    var am = String(r.alert_mode || 'all').toLowerCase();
    out.alert_mode = ['all', 'live', 'die', 'off'].indexOf(am) !== -1 ? am : 'all';
    out.last_checked_at = r.last_checked_at == null ? null : Number(r.last_checked_at);
    out.last_changed_at = r.last_changed_at == null ? null : Number(r.last_changed_at);
    out.last_latency_ms = r.last_latency_ms == null ? null : Number(r.last_latency_ms);
    out.live_count = r.live_count == null ? 0 : Number(r.live_count);
    out.die_count = r.die_count == null ? 0 : Number(r.die_count);
    out.live_started_at = r.live_started_at == null ? null : Number(r.live_started_at);
    out.live_seconds_total = r.live_seconds_total == null ? 0 : Number(r.live_seconds_total);
    out.created_at = r.created_at == null ? 0 : Number(r.created_at);
    return out;
  }
  function findTarget(url) {
    for (var i = 0; i < state.targets.length; i++) {
      if (state.targets[i].url === url) return state.targets[i];
    }
    return null;
  }
  function matchesPlatform(t, f) {
    var p = String(t.platform || 'facebook').trim().toLowerCase();
    var want = f || state.platformFilter || 'all';
    return want === 'all' || p === want;
  }
  function matchesSearch(t) {
    if (!state.search) return true;
    var hay = [t.display_name, t.handle, t.fb_uid, t.note, t.label, t.url, t.status, viewOf(t).label, t.kind, t.platform]
      .filter(Boolean).join(' ').toLowerCase();
    return hay.indexOf(state.search) !== -1;
  }
  function matchesFilter(t, f) {
    if (f === 'all') return true;
    if (f === 'paused') return !!t.paused;
    if (t.paused) return false;
    var st = String(t.status || 'pending').toLowerCase();
    if (f === 'live') return st === 'live';
    if (f === 'die') return st === 'die';
    if (f === 'wait') return st !== 'live' && st !== 'die';
    return true;
  }
  function sortTargets(list) {
    var arr = list.slice();
    var byUrl = function (a, b) { return String(a.url || '').localeCompare(String(b.url || '')); };
    var createdDesc = function (a, b) { return (Number(b.created_at || 0) - Number(a.created_at || 0)) || byUrl(a, b); };
    if (state.sortBy === 'changed') {
      arr.sort(function (a, b) {
        return (Number(b.last_changed_at || 0) - Number(a.last_changed_at || 0)) || createdDesc(a, b);
      });
    } else if (state.sortBy === 'name') {
      arr.sort(function (a, b) {
        return displayName(a).localeCompare(displayName(b), 'vi', { sensitivity: 'base' }) || createdDesc(a, b);
      });
    } else {
      arr.sort(createdDesc);
    }
    return arr;
  }
  function countTargets(list) {
    var c = { all: list.length, live: 0, die: 0, wait: 0, paused: 0 };
    list.forEach(function (t) {
      if (t.paused) { c.paused += 1; return; }
      if (t.status === 'live') c.live += 1;
      else if (t.status === 'die') c.die += 1;
      else c.wait += 1;
    });
    return c;
  }

  /* ------------------------------------------------------------------ theme */
  function applyTheme(theme) {
    var t = theme === 'light' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', t);
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', t === 'light' ? '#f2f5fb' : '#0b1220');
    try { localStorage.setItem(THEME_KEY, t); } catch (e) { /* ignore */ }
  }
  function initTheme() {
    var saved = null;
    try { saved = localStorage.getItem(THEME_KEY); } catch (e) { /* ignore */ }
    if (saved !== 'light' && saved !== 'dark') {
      saved = window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
    }
    applyTheme(saved);
  }
  function toggleTheme() {
    applyTheme(document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark');
  }

  /* ------------------------------------------------------------------ connection UI */
  function setConn(mode) {
    state.conn = mode;
    var eb = $('.eyebrow');
    if (!eb) return;
    eb.classList.remove('is-live', 'is-poll', 'is-off');
    var text = 'Đang kết nối…';
    if (mode === 'live') { eb.classList.add('is-live'); text = 'Đang cập nhật trực tiếp'; }
    else if (mode === 'poll') { eb.classList.add('is-poll'); text = 'Tự động làm mới mỗi ' + Number(cfg.POLL_SECONDS || 20) + ' giây'; }
    else if (mode === 'off') { eb.classList.add('is-off'); text = 'Mất kết nối — đang thử lại…'; }
    $('#conn-text').textContent = text;
  }

  /* ------------------------------------------------------------------ render: stats / tabs */
  function renderStats(counts) {
    // Hàng thống kê riêng đã bỏ để tránh lặp với các tab lọc trạng thái (số lượng nằm ngay trên tab).
    var total = $('#stat-total');
    if (!total) return;
    total.textContent = String(counts.all);
    $('#stat-live').textContent = String(counts.live);
    $('#stat-die').textContent = String(counts.die);
    $('#stat-wait').textContent = String(counts.wait);
    $('#stat-paused').textContent = String(counts.paused);
  }
  function renderTabs(countsBySearch) {
    var host = $('#tabs');
    if (!host) return;
    var sig = TABS.map(function (t) { return t.id + ':' + (countsBySearch[t.id] || 0); }).join('|') + '|' + state.filter;
    if (sig === lastTabsSig) return;
    lastTabsSig = sig;
    host.innerHTML = TABS.map(function (t) {
      var active = state.filter === t.id;
      return '<button class="tab' + (active ? ' active' : '') + '" type="button" role="tab" aria-selected="' + (active ? 'true' : 'false') + '" data-filter="' + t.id + '">' +
        '<span aria-hidden="true">' + t.icon + '</span>' + esc(t.label) +
        '<span class="tab-count">' + (countsBySearch[t.id] || 0) + '</span></button>';
    }).join('');
  }
  function renderPlatformTabs(list) {
    var host = $('#platform-tabs');
    if (!host) return;
    var counts = { all: list.length, facebook: 0, instagram: 0, tiktok: 0 };
    list.forEach(function (t) {
      var p = String(t.platform || 'facebook').toLowerCase();
      if (counts[p] != null) counts[p] += 1;
    });
    var order = [
      { id: 'all', label: 'Tất cả' },
      { id: 'facebook', label: 'Facebook' },
      { id: 'instagram', label: 'Instagram' },
      { id: 'tiktok', label: 'TikTok' },
    ];
    var sig = state.platformFilter + '|' + order.map(function (p) { return p.id + ':' + (counts[p.id] || 0); }).join('|');
    if (sig === lastPlatformSig) return;
    lastPlatformSig = sig;
    host.innerHTML = order.map(function (p) {
      var active = state.platformFilter === p.id;
      var ic = p.id === 'all' ? '<span class="brand-badge brand-all" aria-hidden="true">🌐</span>' : BRAND_ICONS[p.id];
      return '<button class="ptab ptab-' + p.id + (active ? ' active' : '') + '" type="button" role="tab" aria-selected="' + (active ? 'true' : 'false') + '" data-platform="' + p.id + '">' +
        ic + '<span>' + esc(p.label) + '</span><span class="tab-count">' + (counts[p.id] || 0) + '</span></button>';
    }).join('');
  }

  /* ------------------------------------------------------------------ render: card */
  function cardHtml(t) {
    var v = viewOf(t);
    var name = displayName(t);
    var uid = uidOf(t);
    var palette = paletteFor(t);
    var avatarUrl = safeAvatarUrl(t.avatar_url);
    var pfKey = (t.platform && PLATFORMS[t.platform]) ? t.platform : 'facebook';
    var kindLabel = (BRAND_ICONS[pfKey] || BRAND_ICONS.facebook) + ' ' + PLATFORMS[pfKey].label + ((pfKey === 'facebook' && (t.kind === 'profile' || t.kind === 'page')) ? ' · ' + KIND[t.kind] : '');
    // Mọi nền tảng: link dạng username luôn hiển thị @username (Facebook giống TikTok/Instagram)
    var handleText = (t.kind === 'username' && t.handle) ? '@' + t.handle : '';
    var classes = ['card', 'tone-' + v.tone];
    if (state.highlightUrl && state.highlightUrl === t.url) classes.push('is-highlight');
    if (state.flashUrl && state.flashUrl === t.url) classes.push('is-flash');
    if (state.newUrls[t.url]) classes.push('is-new');

    var noteHtml = (cfg.SHOW_NOTES && t.note)
      ? '<div class="card-note"><span class="ico" aria-hidden="true">📝</span><span>' + esc(t.note) + '</span></div>'
      : '';

    var meta = [];
    if (t.last_changed_at) {
      meta.push('<span class="meta-chip is-change" title="Thời gian đổi trạng thái">🔄 ' + esc(changeLabel(t)) + ': <b>' + esc(fmtAbs(t.last_changed_at)) + '</b></span>');
    }
    if (t.last_checked_at) {
      meta.push('<span class="meta-chip" title="Lần kiểm tra gần nhất">✅ Kiểm tra: ' + esc(fmtAbs(t.last_checked_at)) + '</span>');
    }
    var procMs = processingMs(t);
    if (procMs != null) {
      meta.push('<span class="meta-chip" title="Từ lúc thêm vào đến khi chuyển đổi trạng thái">⚡ Thời gian xử lý: <b>' + esc(fmtDur(procMs)) + '</b></span>');
    }
    var modeLabel = liveModeLabel(t.alert_mode);
    if (modeLabel) meta.push('<span class="meta-chip" title="Cài đặt cảnh báo riêng của nick này">' + esc(modeLabel) + '</span>');
    if (!meta.length) meta.push('<span class="meta-chip">🕒 Chưa có lần kiểm tra nào</span>');

    var watchOn = function (v) { return v !== false; };
    var watchHtml =
      '<div class="watch-toggles" role="group" aria-label="Bật/tắt theo dõi thay đổi: tên hiển thị, ảnh đại diện, tích xanh">' +
        '<button class="watch-toggle' + (watchOn(t.watch_name) ? ' is-on' : '') + '" type="button" data-act="watch" data-field="name" data-url="' + esc(t.url) + '" aria-pressed="' + (watchOn(t.watch_name) ? 'true' : 'false') + '" title="' + (watchOn(t.watch_name) ? 'Đang theo dõi tên hiển thị — bấm để tắt' : 'Đang tắt theo dõi tên hiển thị — bấm để bật') + '"><span class="watch-dot" aria-hidden="true"></span>👤 Tên</button>' +
        '<button class="watch-toggle' + (watchOn(t.watch_avatar) ? ' is-on' : '') + '" type="button" data-act="watch" data-field="avatar" data-url="' + esc(t.url) + '" aria-pressed="' + (watchOn(t.watch_avatar) ? 'true' : 'false') + '" title="' + (watchOn(t.watch_avatar) ? 'Đang theo dõi ảnh đại diện — bấm để tắt' : 'Đang tắt theo dõi ảnh đại diện — bấm để bật') + '"><span class="watch-dot" aria-hidden="true"></span>🖼 Ảnh</button>' +
        '<button class="watch-toggle' + (watchOn(t.watch_verified) ? ' is-on' : '') + '" type="button" data-act="watch" data-field="verified" data-url="' + esc(t.url) + '" aria-pressed="' + (watchOn(t.watch_verified) ? 'true' : 'false') + '" title="' + (watchOn(t.watch_verified) ? 'Đang theo dõi tích xanh — bấm để tắt' : 'Đang tắt theo dõi tích xanh — bấm để bật') + '"><span class="watch-dot" aria-hidden="true"></span>☑️ Tích xanh</button>' +
      '</div>';

    var toggleLabel = t.paused ? '▶️ Theo dõi tiếp' : '⏸ Tạm dừng';
    var toggleClass = t.paused ? ' chip-resume' : ' chip-pause';
    var actions =
      '<div class="card-actions">' +
        '<button class="chip-btn chip-check" type="button" data-act="check" data-url="' + esc(t.url) + '" title="Kiểm tra trạng thái nick này ngay">⚡ Kiểm tra ngay</button>' +
        '<button class="chip-btn' + toggleClass + '" type="button" data-act="toggle" data-url="' + esc(t.url) + '" title="' + (t.paused ? 'Bật lại theo dõi nick này' : 'Tạm dừng theo dõi nick này') + '">' + toggleLabel + '</button>' +
        '<button class="chip-btn" type="button" data-act="edit" data-url="' + esc(t.url) + '" title="Sửa tên hiển thị / ghi chú / cảnh báo">✏️ Sửa</button>' +
        '<button class="chip-btn" type="button" data-act="history" data-url="' + esc(t.url) + '" title="Xem lịch sử LIVE / DIE và thời lượng LIVE">📜 Lịch sử</button>' +
        '<button class="chip-btn chip-share" type="button" data-act="share" data-url="' + esc(t.url) + '" title="Gửi / sao chép link Facebook của nick">📤 Gửi link</button>' +
        '<button class="chip-btn chip-report" type="button" data-act="report" data-url="' + esc(t.url) + '" title="Báo lỗi trạng thái của nick này">⚠️ Báo lỗi</button>' +
        '<button class="chip-btn chip-danger" type="button" data-act="delete" data-url="' + esc(t.url) + '" title="Xóa nick khỏi danh sách theo dõi">🗑 Xóa</button>' +
      '</div>';

    return '<article class="' + classes.join(' ') + '" data-url="' + esc(t.url) + '" style="--a1:' + palette[0] + ';--a2:' + palette[1] + '">' +
      '<div class="card-head">' +
        '<div class="avatar' + (avatarUrl ? ' has-img' : '') + '" aria-hidden="true">' +
          (avatarUrl ? '<img class="avatar-img" src="' + esc(avatarUrl) + '" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" onerror="this.parentNode.classList.remove(\'has-img\');this.remove();">' : '') +
          '<span class="avatar-initial">' + esc(initialOf(t)) + '</span>' +
        '</div>' +
        '<div class="who">' +
          '<h3 class="name"><span class="name-text" title="' + esc(name) + '">' + esc(name) + '</span>' +
            (t.is_verified ? '<span class="verified-badge" title="Tích xanh" aria-label="Tích xanh">✓</span>' : '') +
            (uid ? '<span class="uid-chip" title="UID Facebook">🆔 ' + esc(uid) + '</span>' : '') +
          '</h3>' +
          '<div class="sub"><span class="kind-chip platform-chip platform-' + pfKey + '">' + kindLabel + '</span>' +
            (handleText ? '<span class="handle" title="' + esc(handleText) + '">' + esc(handleText) + '</span>' : '') +
            (t.label ? '<span class="card-label" title="Nhãn riêng: ' + esc(t.label) + '"><span aria-hidden="true">🏷</span><span class="card-label-text">' + esc(t.label) + '</span></span>' : '') +
          '</div>' +
        '</div>' +
        '<span class="pill" title="Trạng thái hiện tại"><span class="pill-dot" aria-hidden="true"></span>' + esc(v.label) + '</span>' +
      '</div>' +
      noteHtml +
      '<a class="card-link" href="' + esc(safeUrl(t.url)) + '" target="_blank" rel="noopener noreferrer" title="Mở ' + esc(PLATFORMS[pfKey].label) + ': ' + esc(t.url) + '">' +
        '<span class="ico" aria-hidden="true">🔗</span><span class="link-text">' + esc(prettyUrl(t.url)) + '</span>' + ARROW_SVG +
      '</a>' +
      '<div class="meta">' + meta.join('') + '</div>' +
      watchHtml +
      actions +
    '</article>';
  }

  /* ------------------------------------------------------------------ render: notice / empty */
  function noticeHtml() {
    if (state.setup) {
      return '<div class="notice-card is-warn"><div class="notice-icon">⚙️</div><div class="notice-body">' +
        '<strong>Trang chưa được kết nối dữ liệu</strong>' +
        '<p>Vui lòng liên hệ quản trị viên để cấu hình nguồn dữ liệu. Sau khi hoàn tất, tải lại trang để xem danh sách nick.</p>' +
        '<div class="notice-actions"><button class="btn btn-primary" type="button" data-action="reload">🔄 Tải lại trang</button></div></div></div>';
    }
    if (state.libError) {
      return '<div class="notice-card is-error"><div class="notice-icon">📡</div><div class="notice-body">' +
        '<strong>Không tải được dữ liệu</strong>' +
        '<p>Không thể kết nối tới nguồn dữ liệu. Vui lòng kiểm tra mạng rồi thử lại.</p>' +
        '<div class="notice-actions"><button class="btn btn-primary" type="button" data-action="reload">🔄 Tải lại trang</button></div></div></div>';
    }
    if (state.error) {
      return '<div class="notice-card is-error"><div class="notice-icon">⚠️</div><div class="notice-body">' +
        '<strong>Không tải được dữ liệu</strong>' +
        '<p>Vui lòng kiểm tra kết nối mạng và thử lại. Nếu tình trạng vẫn tiếp diễn, hãy liên hệ quản trị viên.</p>' +
        '<div class="notice-actions"><button class="btn btn-primary" type="button" data-action="retry">🔄 Thử lại</button></div></div></div>';
    }
    return '';
  }
  function renderNotice() {
    var host = $('#notice');
    var html = noticeHtml();
    if (!html) { host.hidden = true; host.innerHTML = ''; return; }
    host.hidden = false;
    if (host.innerHTML !== html) host.innerHTML = html;
  }
  function emptyHtml(hasAnyTargets) {
    if (hasAnyTargets) {
      return '<div class="empty-card"><div class="empty-icon">🔍</div><h3>Không có nick phù hợp</h3>' +
        '<p>Không tìm thấy nick nào khớp bộ lọc hoặc từ khoá hiện tại. Thử đổi bộ lọc hoặc xoá từ khoá tìm kiếm.</p>' +
        '<div class="empty-actions"><button class="btn btn-primary" type="button" data-action="clear-filters">🧹 Xoá bộ lọc &amp; tìm kiếm</button></div></div>';
    }
    return '<div class="empty-card"><div class="empty-icon">📭</div><h3>Chưa có nick nào đang theo dõi</h3>' +
      '<p>Bấm <b>Thêm link theo dõi</b> để thêm link Facebook, Instagram hoặc TikTok kèm ghi chú, hoặc nhắn bot Telegram bằng <b>/add &lt;link&gt; &lt;ghi chú&gt;</b>. Danh sách và trạng thái sẽ tự cập nhật tại đây.</p>' +
      '<div class="empty-actions"><button class="btn btn-primary" type="button" data-action="open-add">➕ Thêm link theo dõi</button>' +
      '<button class="btn btn-tg" type="button" data-action="open-telegram">🔔 Nhận thông báo Telegram</button></div></div>';
  }

  /* ------------------------------------------------------------------ banner mã quà tặng trên web */
  function activePromo() {
    var arr = Array.isArray(state.promoBanners) ? state.promoBanners : [];
    return arr.length ? arr[0] : null;
  }
  function loadPromoBanner() {
    if (!isConfigured() || !isLoggedIn()) return Promise.resolve();
    return webCall({ op: 'banner' }).then(function (res) {
      if (res && res.ok === true && Array.isArray(res.banners)) {
        state.promoBanners = res.banners;
      } else if (res && res.error === 'auth') {
        return;
      }
      renderPromoBanner();
    }).catch(function () { /* bỏ qua lỗi mạng — banner không bắt buộc */ });
  }
  function renderPromoBanner() {
    var p = activePromo();
    var isAdmin = !!(state.access && state.access.reason === 'admin');
    var show = !!(p && isLoggedIn() && !state.setup && !state.locked);
    var el = $('#promo-banner');
    if (el) {
      if (!show) { el.hidden = true; el.innerHTML = ''; }
      else {
        el.hidden = false;
        el.innerHTML = '<div class="promo-banner-row"><div class="promo-banner-text">' + esc(String(p.text || '')) + '</div>' +
          (isAdmin
            ? '<span class="promo-admin-tag">📢 Đang hiện banner trên web</span>'
            : '<button class="btn btn-primary promo-use-btn" type="button" data-action="use-promo-code" data-code="' + esc(String(p.code || '')) + '">🎁 Dùng mã ngay</button>') +
          '</div>';
      }
    }
    var pe = $('#pay-promo');
    if (pe) {
      if (!show) { pe.hidden = true; pe.innerHTML = ''; }
      else {
        pe.hidden = false;
        pe.innerHTML = '<span class="promo-paywall-text">' + esc(String(p.text || '')) + '</span>' +
          (isAdmin ? '' : '<button class="link-btn" type="button" data-action="use-promo-code" data-code="' + esc(String(p.code || '')) + '">Áp dụng mã ' + esc(String(p.code || '')) + '</button>');
      }
    }
  }
  function usePromoCode(code) {
    var c = String(code || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 24);
    if (!c) return;
    var pw = $('#paywall');
    var paywallOpen = !!(state.paywall && pw && !pw.hidden);
    if (paywallOpen) {
      var g = $('#pay-gift-code');
      if (g) g.value = c;
      if (state.paymentStarting) { renderPaywallCopy(); return; }
      applyGiftCode();
    } else {
      openPayment(c);
    }
  }

  function renderAccessBanner() {
    var el = $('#access-banner');
    if (!el) return;
    var a = state.access || null;
    var html = '';
    var warn = false;
    var nowSec = Math.floor(Date.now() / 1000);
    if (a && a.reason === 'trial' && a.trial_ends_at) {
      var left = Math.max(0, Number(a.trial_ends_at) - nowSec);
      var h = Math.floor(left / 3600), m = Math.floor((left % 3600) / 60);
      if (left <= 10800) {
        warn = true;
        html = '⏳ <strong>Dùng thử sắp kết thúc</strong> — còn <strong>' + h + ' giờ ' + m + ' phút</strong> (hết hạn ' + esc(fmtAbs(a.trial_ends_at)) + '). Gia hạn <strong>' + esc(fmtVnd(a.price || state.payPrice || 30000)) + '/' + esc(String(a.days || state.payDays || 30)) + ' ngày</strong> bằng mã VietQR để không gián đoạn theo dõi.';
      } else {
        html = '🎁 <strong>Bạn đang dùng thử miễn phí</strong> — còn <strong>' + h + ' giờ ' + m + ' phút</strong> (hết hạn ' + esc(fmtAbs(a.trial_ends_at)) + '). Gia hạn <strong>' + esc(fmtVnd(a.price || state.payPrice || 30000)) + '/' + esc(String(a.days || state.payDays || 30)) + ' ngày</strong> bằng mã VietQR — hệ thống tự cộng dồn ngày và kích hoạt.';
      }
    } else if (a && a.reason === 'paid' && a.paid_until) {
      var leftP = Math.max(0, Number(a.paid_until) - nowSec);
      if (leftP <= 86400) {
        warn = true;
        html = '⏳ <strong>Gói sắp hết hạn</strong> — còn <strong>' + esc(fmtDur(leftP * 1000)) + '</strong> (hết hạn ' + esc(fmtAbs(a.paid_until)) + '). Gia hạn ngay để không gián đoạn theo dõi và nhận cảnh báo.';
      } else {
        html = '✅ <strong>Gói sử dụng còn hạn</strong> đến ' + esc(fmtAbs(a.paid_until)) + ' — cảm ơn bạn đã gia hạn CheckLive. Gia hạn sớm được cộng dồn thêm ngày.';
      }
    }
    el.classList.toggle('is-warning', !!warn);
    el.hidden = !html;
    if (html) {
      el.innerHTML = '<div class="access-banner-row"><div>' + html + '</div><button class="btn btn-pay btn-banner-pay" type="button" data-action="open-pay">💳 Thanh toán / Gia hạn</button></div>';
    } else {
      el.innerHTML = '';
    }
  }

  function setBulkMenu(open) {
    var menu = $('#bulk-menu');
    var btn = $('#btn-more-actions');
    if (menu) menu.hidden = !open;
    if (btn) btn.setAttribute('aria-expanded', open ? 'true' : 'false');
  }
  function updateBulkButtons() {
    var show = isLoggedIn() && !state.setup && !state.paywallBlocked && state.targets.length > 0;
    var wrap = $('#bulk-menu-wrap');
    if (wrap) wrap.hidden = !show;
    if (!show) setBulkMenu(false);
  }

  function renderReferralBanner() {
    var el = $('#referral-banner');
    if (!el) return;
    var a = state.access || null;
    var code = a && a.referral_code ? String(a.referral_code).trim() : '';
    var wallet = Number(a && a.wallet_balance || 0);
    if (!code) { el.hidden = true; el.innerHTML = ''; return; }
    el.hidden = false;
    el.innerHTML = '<div class="access-banner-row"><div>🎁 Mã giới thiệu của bạn: <strong class="ref-code">' + esc(code) + '</strong>' +
      '<button class="link-btn ref-copy-btn" type="button" data-action="copy-ref" data-code="' + esc(code) + '">Sao chép mã</button>' +
      '<button class="link-btn ref-copy-btn" type="button" data-action="copy-ref-link" data-code="' + esc(code) + '">Sao chép link</button>' +
      ' · 💰 Ví hoa hồng: <strong class="ref-wallet">' + esc(fmtVnd(wallet)) + '</strong>' +
      '<span> — nhận 10% mỗi lần người được giới thiệu nạp tiền. Có thể dùng số dư ví để gia hạn.</span></div></div>';
  }

  /* ------------------------------------------------------------------ render main */
  function render() {
    renderPromoBanner();
    renderAccessBanner();
    renderReferralBanner();
    updateBulkButtons();
    var all = sortTargets(state.targets);
    renderNotice();

    var sortSel = $('#sort-by');
    if (sortSel && sortSel.value !== state.sortBy) sortSel.value = state.sortBy;
    var notesBtn = $('#toggle-notes');
    if (notesBtn) {
      notesBtn.classList.toggle('is-active', !!state.onlyNotes);
      notesBtn.setAttribute('aria-pressed', state.onlyNotes ? 'true' : 'false');
    }

    var searched = all.filter(matchesSearch);
    renderPlatformTabs(searched);
    var platformScoped = searched.filter(function (t) { return matchesPlatform(t); });
    var countsBySearch = countTargets(platformScoped);
    renderTabs(countsBySearch);

    var visible = platformScoped.filter(function (t) { return matchesFilter(t, state.filter); });
    if (state.onlyNotes) visible = visible.filter(function (t) { return !!(t.note && String(t.note).trim()); });
    if (cfg.SHOW_PAUSED === false) visible = visible.filter(function (t) { return !t.paused; });

    var listEl = $('#list');
    var emptyEl = $('#empty');
    if (visible.length) {
      var sig = visible.map(function (t) {
        return [t.url, t.display_name, t.handle, t.kind, t.fb_uid, t.note, t.label || '', t.is_verified ? 1 : 0,
          t.watch_name === false ? 0 : 1, t.watch_avatar === false ? 0 : 1, t.watch_verified === false ? 0 : 1,
          t.status, t.paused ? 1 : 0,
          t.alert_mode,
          t.last_checked_at, t.last_changed_at, t.created_at, t.live_count, t.die_count,
          state.highlightUrl === t.url ? 1 : 0, state.flashUrl === t.url ? 1 : 0, state.newUrls[t.url] ? 1 : 0].join('~');
      }).join('||');
      if (sig !== lastListSig) {
        lastListSig = sig;
        listEl.innerHTML = visible.map(cardHtml).join('');
      }
      emptyEl.hidden = true;
      emptyEl.innerHTML = '';
    } else {
      lastListSig = '';
      listEl.innerHTML = '';
      emptyEl.hidden = false;
      var ehtml = emptyHtml(all.length > 0);
      if (emptyEl.innerHTML !== ehtml) emptyEl.innerHTML = ehtml;
    }

    var updated = $('#updated-text');
    if (state.setup) updated.textContent = 'Trang chưa được kết nối dữ liệu';
    else if (state.lastSync) updated.textContent = 'Cập nhật lúc ' + fmtClock(state.lastSync) + ' · ' + all.length + ' nick đang theo dõi';
    else if (state.error || state.libError) updated.textContent = 'Chưa tải được dữ liệu';
    else updated.textContent = 'Đang tải dữ liệu…';

    var fc = $('#footer-count');
    if (fc) fc.textContent = state.lastSync ? ('Cập nhật lần cuối: ' + fmtClock(state.lastSync)) : '';
  }
  function scheduleRender() {
    if (renderTimer) return;
    renderTimer = setTimeout(function () { renderTimer = null; render(); }, 40);
  }

  /* ------------------------------------------------------------------ toasts */
  function toast(tone, ico, title, text, ms) {
    var host = $('#toasts');
    if (!host) return;
    while (host.children.length >= 3) host.removeChild(host.firstChild);
    var el = document.createElement('div');
    el.className = 'toast toast-' + (tone || 'warn');
    el.innerHTML = '<span class="toast-ico" aria-hidden="true">' + esc(ico) + '</span><div><strong>' + esc(title) + '</strong>' +
      (text ? '<span>' + esc(text) + '</span>' : '') + '</div>';
    host.appendChild(el);
    setTimeout(function () {
      el.classList.add('is-out');
      setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, 240);
    }, ms || 5600);
  }
  function changeDetail(t) {
    var parts = [];
    if (t.fb_uid) parts.push('UID ' + t.fb_uid);
    if (t.last_changed_at) parts.push('Đổi trạng thái lúc ' + fmtAbs(t.last_changed_at));
    var procMs = processingMs(t);
    if (procMs != null) parts.push('Thời gian xử lý ' + fmtDur(procMs));
    return parts.join(' · ');
  }
  function toastForChange(prev, t) {
    var name = displayName(t);
    if (!prev && String(t.status || '').toLowerCase() === 'pending') { toast('live', '➕', name + ' đã được thêm vào theo dõi', 'Hệ thống sẽ kiểm tra ở lượt quét tới.'); return; }
    if (prev && !prev.paused && t.paused) { toast('warn', '⏸', name + ' đã tạm dừng theo dõi', ''); return; }
    if (prev && prev.paused && !t.paused) { toast('live', '▶️', name + ' đã theo dõi tiếp', ''); return; }
    var tail = changeDetail(t);
    if (t.status === 'live') toast('live', '🟢', name + ' vừa LIVE', tail, 6500);
    else if (t.status === 'die') toast('die', '🔴', name + ' vừa DIE', tail, 6500);
    else toast('warn', '⏳', name + ' vừa cập nhật', tail);
  }

  /* ------------------------------------------------------------------ realtime / fetch */
  function flashCard(url) {
    if (!url) return;
    state.flashUrl = url;
    if (flashTimer) clearTimeout(flashTimer);
    flashTimer = setTimeout(function () { state.flashUrl = null; scheduleRender(); }, 1400);
  }
  function startPolling() {
    if (pollingTimer) clearInterval(pollingTimer);
    var sec = Math.max(5, Number(cfg.POLL_SECONDS || 20));
    pollingTimer = setInterval(function () {
      if (!isConfigured() || !isLoggedIn() || state.paywallBlocked || document.hidden) return;
      fetchTargets({ silent: true });
      // Làm mới hạn sử dụng mỗi ~60 giây để banner cảnh báo sắp hết hạn luôn đúng
      if (!state.paywall && !state.locked && (Date.now() - Number(state.memberSyncAt || 0)) > 60000) loadMemberAndTargets();
    }, sec * 1000);
  }

  /* ------------------------------------------------------------------ đăng nhập Telegram + phiên */
  function getSession() {
    var token = '', uid = '', name = '';
    try {
      var raw = localStorage.getItem(SESSION_KEY);
      if (raw) {
        var obj = JSON.parse(raw);
        if (obj && typeof obj === 'object') {
          token = String(obj.token || '').trim();
          uid = String(obj.uid || '').trim();
          name = String(obj.name || '').trim();
        }
      }
    } catch (e) { token = ''; uid = ''; name = ''; }
    if (!token || !validTelegramUid(uid)) return { token: '', uid: '', name: '' };
    return { token: token, uid: uid, name: name };
  }
  function saveSession(session) {
    try {
      if (session && session.token) localStorage.setItem(SESSION_KEY, JSON.stringify({ token: session.token, uid: session.uid, name: session.name || '' }));
      else localStorage.removeItem(SESSION_KEY);
    } catch (e) { /* ignore */ }
  }
  function stopPayPolling() {
    if (payPollTimer) { clearInterval(payPollTimer); payPollTimer = null; }
    if (payClockTimer) { clearInterval(payClockTimer); payClockTimer = null; }
  }
  function clearSession() {
    stopPayPolling();
    saveSession(null);
    state.token = '';
    state.ownerUid = '';
    state.ownerName = '';
    state.targets = [];
    state.paywall = null;
    state.paywallBlocked = false;
    state.payment = null;
    state.paymentStarting = false;
    state.access = null;
    state.promoBanners = [];
    state.telegramNotify = true;
    state.tgPrefBusy = false;
    state.loaded = false;
    state.lastSync = null;
    state.highlightUrl = null;
    state.error = null;
    lastListSig = '';
    lastTabsSig = '';
  }
  function authExpired() {
    clearSession();
    applyUidUi();
    scheduleRender();
    syncOneSignalUid();
    toast('warn', '🔐', 'Phiên đăng nhập hết hạn', 'Vui lòng đăng nhập lại bằng Telegram.');
  }
  var loginPollTimer = null;
  var loginCode = '';
  var loginExpiresAt = 0;
  var loginStarting = false;
  function stopLoginPolling() {
    if (loginPollTimer) { clearInterval(loginPollTimer); loginPollTimer = null; }
  }
  function setLoginStatus(text, showRefresh) {
    var hint = $('#tg-login-hint');
    if (hint) hint.textContent = text || '';
    // Nút "Tạo mã mới" ngoài cổng đăng nhập đã ẩn: bấm "Mở Telegram để đăng nhập" sẽ tự tạo mã mới khi mã cũ hết hạn.
    var refresh = $('#tg-login-refresh');
    if (refresh) refresh.hidden = true;
  }
  function updateLoginLink() {
    var link = $('#tg-login-link');
    if (!link) return;
    var base = 'https://t.me/' + encodeURIComponent(tgBotUsername());
    link.href = loginCode ? (base + '?start=cl_' + encodeURIComponent(loginCode)) : (base + '?start=cl');
  }
  function completeTelegramLogin(res) {
    stopLoginPolling();
    loginCode = '';
    loginExpiresAt = 0;
    var session = { token: String(res.token), uid: String(res.uid), name: String(res.name || '') };
    saveSession(session);
    state.token = session.token;
    state.ownerUid = session.uid;
    state.ownerName = session.name;
    state.targets = [];
    state.loaded = false;
    state.lastSync = null;
    state.error = null;
    lastListSig = '';
    lastTabsSig = '';
    stopPayPolling();
    state.paywall = null;
    state.paywallBlocked = false;
    state.payment = null;
    state.paymentStarting = false;
    state.access = null;
    state.telegramNotify = true;
    state.tgPrefBusy = false;
    applyUidUi();
    syncOneSignalUid();
    setConn('connecting');
    loadMemberAndTargets();
    toast('live', '✅', 'Đăng nhập thành công', session.name ? ('Xin chào ' + session.name) : 'Bạn đã đăng nhập bằng Telegram.');
  }
  function pollTelegramLogin(code) {
    return webCall({ op: 'login_check', code: code, token: '' }).then(function (res) {
      if (loginCode !== code) return;
      if (res && res.ok === true && res.status === 'confirmed' && res.token && validTelegramUid(res.uid)) {
        completeTelegramLogin(res);
        return;
      }
      if (res && res.error === 'expired') {
        stopLoginPolling();
        loginCode = '';
        setLoginStatus('Mã đăng nhập đã hết hạn. Bấm “Mở Telegram để đăng nhập” để tạo mã mới rồi bấm Start.', false);
      } else if (res && (res.error === 'used' || res.error === 'code')) {
        stopLoginPolling();
        loginCode = '';
        setLoginStatus('Mã đăng nhập không còn hiệu lực. Bấm “Mở Telegram để đăng nhập” để tạo mã mới.', false);
      } else if (res && res.error === 'network') {
        setLoginStatus('Mất kết nối tạm thời — đang thử lại…');
      }
    });
  }
  function startLoginPolling() {
    stopLoginPolling();
    var code = loginCode;
    loginPollTimer = setInterval(function () {
      if (!loginCode || loginCode !== code) return;
      if (Date.now() > loginExpiresAt + 15000) {
        stopLoginPolling();
        loginCode = '';
        setLoginStatus('Mã đăng nhập đã hết hạn. Bấm “Mở Telegram để đăng nhập” để tạo mã mới rồi bấm Start.', false);
        return;
      }
      pollTelegramLogin(code);
    }, 2000);
  }
  function startTelegramLogin(force) {
    if (!isConfigured() || isLoggedIn()) return;
    if (loginStarting) return;
    if (!force && loginCode && loginPollTimer && Date.now() < loginExpiresAt - 5000) return;
    stopLoginPolling();
    loginStarting = true;
    setLoginStatus('Đang tạo mã đăng nhập…', false);
    webCall({ op: 'login_start', token: '' }).then(function (res) {
      loginStarting = false;
      if (!res || res.ok !== true || !res.code) {
        setLoginStatus('Chưa tạo được mã đăng nhập. Kiểm tra kết nối mạng rồi bấm “Mở Telegram để đăng nhập” để thử lại.', false);
        return;
      }
      loginCode = String(res.code);
      loginExpiresAt = (Number(res.expires_at) || 0) * 1000 || (Date.now() + 10 * 60 * 1000);
      updateLoginLink();
      setLoginStatus('1. Bấm “Mở Telegram để đăng nhập”.\n2. Trong Telegram bấm Start (hoặc gửi /start).\nTrang sẽ tự đăng nhập ngay khi nhận xác nhận — không cần nhập UID hay xác minh điện thoại trên trình duyệt.', false);
      startLoginPolling();
      // Nếu người dùng vừa bấm nút trước khi mã tạo xong, mở lại Telegram với mã mới
      if (force === 'open') {
        var link = $('#tg-login-link');
        if (link) { try { window.open(link.href, '_blank', 'noopener'); } catch (e) { /* ignore */ } }
      }
    });
  }
  function logoutSession() {
    var token = state.token;
    if (token) webCall({ op: 'logout', token: token });
    stopLoginPolling();
    loginCode = '';
    loginExpiresAt = 0;
    clearSession();
    state.locked = null;
    closeAllModals();
    applyUidUi();
    scheduleRender();
    syncOneSignalUid();
    toast('live', '🚪', 'Đã đăng xuất', 'Bạn có thể đăng nhập lại bằng Telegram bất cứ lúc nào.');
  }
  function showLocked(info) {
    state.locked = info || { ok: false, error: 'locked' };
    state.paywall = null;
    state.paywallBlocked = false;
    state.payment = null;
    state.targets = [];
    state.loaded = false;
    lastListSig = '';
    lastTabsSig = '';
    stopPayPolling();
    closeAllModals();
    var body = $('#locked-body');
    if (body) body.textContent = (info && info.message) ? String(info.message) : 'Tài khoản CheckLive của bạn đã bị khoá. Vui lòng liên hệ quản trị viên để được hỗ trợ.';
    applyUidUi();
    scheduleRender();
    openModal('#locked-modal');
  }
  function fetchTargets(opts) {
    opts = opts || {};
    if (!isConfigured() || !isLoggedIn() || state.paywallBlocked || state.locked) return Promise.resolve();
    var wantedUid = state.ownerUid;
    return webCall({ op: 'targets' })
      .then(function (res) {
        if (state.ownerUid !== wantedUid) return; // phiên vừa đổi → bỏ kết quả cũ
        if (res && res.error === 'auth') { authExpired(); return; }
        if (res && res.error === 'locked') { showLocked(res); return; }
        if (res && res.error === 'payment_required') { showPaywall(res); return; }
        if (!res || res.ok !== true) throw new Error((res && res.error) || 'network');
        var data = res.targets;
        if (typeof data === 'string') { try { data = JSON.parse(data); } catch (e) { data = []; } }
        var rows = Array.isArray(data) ? data : [];
        var prevByUrl = {};
        state.targets.forEach(function (t) { prevByUrl[t.url] = t; });
        var list = rows.map(normalizeRow).filter(function (t) { return !!t.url; });
        var firstLoad = !state.loaded;
        state.targets = list;
        state.error = null;
        state.loaded = true;
        state.lastSync = Date.now();
        setConn('poll');
        if (!firstLoad) {
          list.forEach(function (t) {
            var prev = prevByUrl[t.url];
            if (!prev) {
              toastForChange(null, t);
              return;
            }
            if (prev.status !== t.status || !!prev.paused !== !!t.paused) {
              flashCard(t.url);
              toastForChange(prev, t);
            }
          });
        }
        applyDeepLink(false);
        if ((state.sharedUrl || state.addPending) && isLoggedIn() && !state.paywallBlocked) {
          var want = state.sharedUrl || '';
          state.sharedUrl = null;
          state.addPending = false;
          setTimeout(function () { openAddModal(want); }, 60);
        }
        scheduleRender();
      })
      .catch(function (err) {
        if (state.ownerUid !== wantedUid) return;
        state.error = err;
        setConn('off');
        scheduleRender();
        console.warn('fetch error', err);
        if (opts.manual) toast('warn', '⚠️', 'Không làm mới được', 'Kiểm tra kết nối mạng và thử lại.');
      });
  }

  /* ------------------------------------------------------------------ dùng thử miễn phí + thanh toán VietQR 30k/tháng */
  function fmtVnd(n) {
    var v = Math.max(0, Math.round(Number(n) || 0));
    try { return v.toLocaleString('vi-VN') + 'đ'; } catch (e) { return String(v) + 'đ'; }
  }
  function updatePayClock() {
    var el = $('#pay-countdown');
    if (!el) return;
    var pay = state.payment || {};
    var exp = Number(pay.expires_at || 0);
    if (!exp) { el.textContent = ''; return; }
    var left = Math.max(0, exp - Math.floor(Date.now() / 1000));
    if (left <= 0) { el.textContent = 'Mã QR đã hết hiệu lực — bấm “Tạo mã mới”.'; return; }
    var m = Math.floor(left / 60), s = left % 60;
    el.textContent = 'Mã QR còn hiệu lực: ' + pad(m) + ':' + pad(s);
  }
  function currentGiftCode() {
    var el = $('#pay-gift-code');
    if (!el) return '';
    var v = String(el.value || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 24);
    if (el.value !== v) el.value = v;
    return v;
  }
  function giftQuoteValid() {
    var q = state.giftQuote;
    if (!q || q.ok !== true) return null;
    if (String(q.code || '').toUpperCase() !== currentGiftCode()) return null;
    if (Number(q.months || 1) !== payMonthsNow()) return null;
    return q;
  }
  function payAmountNow() {
    var months = payMonthsNow();
    var base = packagePrice(months);
    var q = giftQuoteValid();
    if (q && Number(q.final_amount) > 0 && Number(q.final_amount) <= base) return Number(q.final_amount);
    return base;
  }
  function setGiftHint(message, tone) {
    var el = $('#pay-gift-hint');
    if (!el) return;
    el.textContent = message || 'Mã quà tặng giúp giảm số tiền cần chuyển khoản.';
    el.classList.toggle('is-ok', tone === 'ok');
    el.classList.toggle('is-err', tone === 'err');
  }
  function resetGiftInputs() {
    state.giftQuote = null;
    state.giftBusy = false;
    var el = $('#pay-gift-code'); if (el) el.value = '';
    var btn = $('#pay-gift-apply'); if (btn) { btn.disabled = false; btn.textContent = 'Áp dụng'; }
    setGiftHint('');
  }
  function applyGiftCode() {
    if (!isLoggedIn() || state.giftBusy || state.paymentStarting) return;
    var code = currentGiftCode();
    if (!/^[A-Z0-9_-]{3,24}$/.test(code)) {
      state.giftQuote = null;
      setGiftHint('Mã quà tặng không hợp lệ. Vui lòng kiểm tra lại hoặc để trống.', 'err');
      renderPaywallCopy();
      return;
    }
    state.giftBusy = true;
    setGiftHint('Đang kiểm tra mã quà tặng…', '');
    var btn = $('#pay-gift-apply'); if (btn) { btn.disabled = true; btn.textContent = '⏳ Đang kiểm tra…'; }
    webCall({ op: 'gift_check', gift_code: code, months: payMonthsNow() }).then(function (res) {
      state.giftBusy = false;
      if (btn) { btn.disabled = false; btn.textContent = 'Áp dụng'; }
      if (res && res.error === 'auth') { authExpired(); return; }
      if (!res || res.ok !== true) {
        state.giftQuote = null;
        setGiftHint((res && res.message) ? String(res.message) : 'Mã quà tặng không hợp lệ hoặc đã hết hạn.', 'err');
        renderPaywallCopy();
        return;
      }
      state.giftQuote = res;
      setGiftHint('🎁 Đã áp dụng mã ' + String(res.code || code) + ': giảm ' + fmtVnd(res.discount_amount || 0) + ' — còn ' + fmtVnd(res.final_amount || 0) + (res.note ? (' · ' + String(res.note)) : ''), 'ok');
      if (state.payment) {
        // Đã có QR cũ → tạo lại mã QR đúng số tiền đã giảm
        stopPayPolling();
        state.payment = null;
        renderPaywallCopy();
        renderPaymentState();
        startPaywall();
      } else {
        renderPaywallCopy();
      }
    });
  }
  function renderPaywallPayment(pay) {
    if (!pay) return;
    var qr = $('#pay-qr'); if (qr) qr.src = String(pay.qr_url || '');
    var discRow = $('#pay-discount-row');
    var discEl = $('#pay-discount');
    var disc = Number(pay.discount_amount || 0);
    if (discRow) discRow.hidden = !(disc > 0);
    if (discEl) discEl.textContent = disc > 0 ? ('−' + fmtVnd(disc) + (pay.gift_code ? (' (mã ' + String(pay.gift_code) + ')') : '')) : '—';
    var amt = $('#pay-amount'); if (amt) amt.textContent = fmtVnd(pay.amount);
    var code = $('#pay-code'); if (code) code.textContent = String(pay.code || '—');
    var bank = $('#pay-bank'); if (bank) bank.textContent = String(pay.bank_code || 'VietinBank');
    var acc = $('#pay-account'); if (acc) acc.textContent = String(pay.bank_account_no || '');
    var holder = $('#pay-holder'); if (holder) holder.textContent = String(pay.bank_account_name || '');
    var status = $('#pay-status'); if (status) status.textContent = 'Đang chờ xác nhận chuyển khoản… Hệ thống tự kiểm tra mỗi 5 giây.';
    updatePayClock();
  }
  function payMonthsNow() {
    var m = Math.round(Number(state.payMonths || 1));
    return [1, 3, 6, 12].indexOf(m) !== -1 ? m : 1;
  }
  function normalizePackages(p) {
    var defaults = { '1': 30000, '3': 80000, '6': 150000, '12': 300000 };
    var out = {};
    ['1', '3', '6', '12'].forEach(function (k) {
      var v = p && Number(p[k]);
      out[k] = (v > 0 ? v : defaults[k]);
    });
    return out;
  }
  function packagePrice(months) {
    var m = String(months || 1);
    var v = state.payPackages && Number(state.payPackages[m]);
    if (v > 0) return v;
    var defaults = { '1': Number(state.payPrice || 30000), '3': 80000, '6': 150000, '12': 300000 };
    return defaults[m] || Number(state.payPrice || 30000);
  }
  function getSavedRefCode() {
    try {
      var v = String(localStorage.getItem(REF_KEY) || '').trim().toUpperCase();
      return /^CL[0-9A-F]{8}$/.test(v) ? v : '';
    } catch (e) { return ''; }
  }
  function saveRefCode(code) {
    var v = String(code || '').trim().toUpperCase();
    if (!/^CL[0-9A-F]{8}$/.test(v)) return '';
    try { localStorage.setItem(REF_KEY, v); } catch (e) { /* ignore */ }
    return v;
  }
  function captureRefFromUrl() {
    try {
      var params = new URLSearchParams(location.search);
      var ref = String(params.get('ref') || '').trim().toUpperCase();
      if (/^CL[0-9A-F]{8}$/.test(ref)) saveRefCode(ref);
    } catch (e) { /* ignore */ }
  }
  function prefillRefInput() {
    var el = $('#pay-ref-code');
    if (!el) return;
    if (String(el.value || '').trim()) return;
    var saved = getSavedRefCode();
    var own = state.access && state.access.referral_code ? String(state.access.referral_code).toUpperCase() : '';
    if (saved && saved !== own) el.value = saved;
  }
  function renderWalletPay() {
    var btn = $('#pay-wallet');
    var hint = $('#pay-wallet-hint');
    if (!btn) return;
    var a = state.access || {};
    var wallet = Number(a.wallet_balance || 0);
    var total = packagePrice(payMonthsNow());
    var isAdmin = a.reason === 'admin';
    var enough = wallet > 0 && wallet >= total && !isAdmin;
    btn.hidden = !(wallet > 0) || isAdmin;
    btn.disabled = !enough || !!state.paymentStarting;
    if (wallet > 0) {
      btn.textContent = enough
        ? ('💰 Dùng số dư ví thanh toán ' + fmtVnd(total))
        : ('💰 Ví có ' + fmtVnd(wallet) + ' — chưa đủ gói ' + fmtVnd(total));
    }
    if (hint) {
      hint.hidden = !(wallet > 0 && !enough);
      if (wallet > 0 && !enough) hint.textContent = 'Số dư ví chưa đủ cho gói đang chọn. Bạn có thể giới thiệu thêm bạn bè để nhận 10% hoặc thanh toán bằng mã QR bên dưới.';
    }
  }
  function payWithWallet() {
    if (!isLoggedIn() || state.paymentStarting) return;
    var months = payMonthsNow();
    var total = packagePrice(months);
    var a = state.access || {};
    if (Number(a.wallet_balance || 0) < total) return;
    state.paymentStarting = true;
    renderWalletPay();
    var hint = $('#pay-initial-hint');
    if (hint) hint.textContent = 'Đang trừ số dư ví và gia hạn gói…';
    webCall({ op: 'wallet_pay', months: months }).then(function (res) {
      state.paymentStarting = false;
      if (res && res.error === 'auth') { authExpired(); return; }
      if (!res || res.ok !== true) {
        var msg = (res && res.error === 'insufficient_wallet') ? 'Số dư ví không đủ để thanh toán gói này.'
          : ((res && res.message) ? String(res.message) : 'Chưa thanh toán được bằng ví. Vui lòng thử lại.');
        if (hint) hint.textContent = msg;
        renderWalletPay();
        toast('warn', '⚠️', 'Chưa thanh toán bằng ví được', msg);
        return;
      }
      stopPayPolling();
      state.payment = null;
      state.paywall = null;
      state.paywallBlocked = false;
      state.paymentStarting = false;
      if (state.access) state.access.wallet_balance = Number(res.wallet_balance || 0);
      closeAllModals();
      applyUidUi();
      toast('live', '✅', 'Đã gia hạn bằng số dư ví', 'Đã cộng ' + String(res.days || 0) + ' ngày sử dụng. Ví còn ' + fmtVnd(res.wallet_balance || 0) + '.');
      loadMemberAndTargets();
    });
  }
  function renderPaywallTerms() {
    var wrap = $('#pay-terms-wrap');
    if (wrap) wrap.hidden = false;
    var labels = { '1': '1 tháng', '3': '3 tháng', '6': '6 tháng', '12': '12 tháng' };
    var btns = document.querySelectorAll('#pay-terms .pay-term');
    Array.prototype.forEach.call(btns, function (b) {
      var m = String(Number(b.getAttribute('data-months')) || 1);
      var active = m === String(payMonthsNow());
      b.innerHTML = esc(labels[m] || (m + ' tháng')) + '<small>' + esc(fmtVnd(packagePrice(m))) + '</small>';
      b.classList.toggle('is-active', active);
      b.setAttribute('aria-pressed', active ? 'true' : 'false');
      b.disabled = !!state.paymentStarting;
    });
    var hint = $('#pay-terms-hint');
    if (hint) {
      var months = payMonthsNow();
      var total = packagePrice(months);
      var monthlyTotal = Number(state.payPrice || 30000) * months;
      var save = Math.max(0, monthlyTotal - total);
      var totalDays = Number(state.payDays || 30) * months;
      var q = giftQuoteValid();
      var baseHint = months === 1
        ? 'Thanh toán một lần — ngày sử dụng được cộng dồn, không tự động trừ tiền.'
        : ('Gói ' + months + ' tháng · ' + fmtVnd(total) + (save > 0 ? (' (tiết kiệm ' + fmtVnd(save) + ')') : '') + ' = ' + totalDays + ' ngày — thanh toán một lần, không tự động trừ tiền.');
      hint.textContent = baseHint + (q ? (' 🎁 Mã ' + String(q.code) + ' giảm ' + fmtVnd(q.discount_amount || 0) + ' — còn ' + fmtVnd(payAmountNow()) + '.') : '');
    }
    renderWalletPay();
  }
  function renderPaywallCopy() {
    var blocked = !!state.paywallBlocked;
    var price = Number(state.payPrice || 30000);
    var days = Number(state.payDays || 30);
    var months = payMonthsNow();
    var baseTotal = packagePrice(months);
    var q = giftQuoteValid();
    var total = payAmountNow();
    var totalDays = days * months;
    var giftText = q ? (' 🎁 Đã áp dụng mã ' + String(q.code) + ': giảm ' + fmtVnd(q.discount_amount || 0) + ' (giá gốc ' + fmtVnd(baseTotal) + ').') : '';
    var title = $('#pay-title');
    var desc = $('#pay-desc');
    var hint = $('#pay-initial-hint');
    var start = $('#pay-start');
    if (blocked) {
      if (title) title.textContent = 'Dùng thử miễn phí đã kết thúc';
      if (desc) desc.innerHTML = 'Gia hạn chỉ <strong>' + esc(fmtVnd(price)) + '/' + esc(String(days)) + ' ngày</strong> để tiếp tục xem, thêm nick và nhận cảnh báo. Gói đang chọn: <strong>' + esc(fmtVnd(total)) + ' / ' + esc(String(months)) + ' tháng (' + esc(String(totalDays)) + ' ngày)</strong>.' + esc(giftText) + ' Bấm nút bên dưới để tạo mã QR VietQR — hệ thống <strong>tự cộng dồn ngày và kích hoạt ngay</strong> khi nhận đúng số tiền.';
      if (hint) hint.textContent = 'Bấm nút để tạo mã VietQR ' + fmtVnd(total) + ' cho ' + months + ' tháng (' + totalDays + ' ngày). Ngày sử dụng được cộng dồn.' + giftText;
    } else {
      var a = state.access || {};
      var extra = '';
      if (a.reason === 'paid' && a.paid_until) extra = ' Gói hiện tại còn hạn đến ' + fmtAbs(a.paid_until) + '.';
      else if (a.reason === 'trial' && a.trial_ends_at) extra = ' Bạn đang dùng thử đến ' + fmtAbs(a.trial_ends_at) + '.';
      if (title) title.textContent = '💳 Thanh toán / Gia hạn sử dụng';
      if (desc) desc.innerHTML = 'Gói đang chọn: <strong>' + esc(fmtVnd(total)) + ' / ' + esc(String(months)) + ' tháng (' + esc(String(totalDays)) + ' ngày)</strong>.' + esc(giftText) + esc(extra) + ' Mỗi lần thanh toán được <strong>cộng dồn thêm ' + esc(String(totalDays)) + ' ngày</strong> — bấm nút bên dưới để tạo mã QR VietQR, hệ thống tự kích hoạt khi nhận đủ tiền.';
      if (hint) hint.textContent = 'Bấm nút để tạo mã VietQR ' + fmtVnd(total) + ' cho ' + months + ' tháng. Ngày sử dụng được cộng dồn; không tự động trừ tiền.' + giftText;
    }
    if (start && !state.paymentStarting) start.textContent = '💳 Tạo mã QR thanh toán ' + fmtVnd(total);
    renderPaywallTerms();
  }
  function renderPaymentState() {
    var pay = state.payment || null;
    var initial = $('#pay-initial'); if (initial) initial.hidden = !!pay;
    var area = $('#pay-qr-area'); if (area) area.hidden = !pay;
    var check = $('#pay-check'); if (check) check.hidden = !pay;
    var nw = $('#pay-new'); if (nw) nw.hidden = !pay;
    var close = $('#pay-close'); if (close) close.hidden = !!state.paywallBlocked;
    renderPaywallTerms();
    var start = $('#pay-start');
    if (start && !state.paymentStarting) {
      start.disabled = false;
      start.textContent = '💳 Tạo mã QR thanh toán ' + fmtVnd(payAmountNow());
    }
    if (pay) renderPaywallPayment(pay);
  }
  function pollPayStatus(code) {
    if (!code || !state.payment || state.payment.code !== code) return Promise.resolve();
    return webCall({ op: 'payment_status', code: code }).then(function (res) {
      if (!state.payment || state.payment.code !== code) return;
      if (res && res.error === 'auth') { authExpired(); return; }
      if (res && res.ok === true && res.status === 'paid') {
        stopPayPolling();
        state.paywall = null;
        state.paywallBlocked = false;
        state.payment = null;
        state.paymentStarting = false;
        resetGiftInputs();
        applyUidUi();
        toast('live', '✅', 'Thanh toán thành công', 'Đã cộng dồn ngày và kích hoạt gói sử dụng — cảm ơn bạn!');
        loadMemberAndTargets();
        return;
      }
      if (res && res.ok === true && res.status === 'expired') {
        stopPayPolling();
        var el = $('#pay-countdown'); if (el) el.textContent = 'Mã QR đã hết hiệu lực — bấm “Tạo mã mới”.';
        var st = $('#pay-status'); if (st) st.textContent = 'Mã thanh toán đã hết hạn. Bấm “Tạo mã mới” để lấy mã khác.';
        var chk = $('#pay-check'); if (chk) chk.hidden = true;
        var nw = $('#pay-new'); if (nw) nw.hidden = false;
        return;
      }
      if (res && res.ok === true && res.status === 'pending') {
        var st2 = $('#pay-status'); if (st2) st2.textContent = 'Đang chờ xác nhận chuyển khoản… Hệ thống tự kiểm tra mỗi 5 giây.';
      }
    });
  }
  function startPaywall() {
    if (!isLoggedIn() || state.paymentStarting) return;
    state.paymentStarting = true;
    stopPayPolling();
    var start = $('#pay-start');
    if (start) { start.disabled = true; start.textContent = '⏳ Đang tạo mã QR…'; }
    var hint = $('#pay-initial-hint');
    if (hint) hint.textContent = 'Đang tạo mã QR thanh toán…';
    var months = payMonthsNow();
    var total = packagePrice(months);
    var totalDays = Number(state.payDays || 30) * months;
    var refEl = $('#pay-ref-code');
    var refCode = refEl ? String(refEl.value || '').trim().toUpperCase() : '';
    var giftCode = currentGiftCode();
    webCall({ op: 'payment_start', months: months, ref_code: refCode, gift_code: giftCode }).then(function (res) {
      state.paymentStarting = false;
      var startBtn = $('#pay-start');
      if (startBtn) { startBtn.disabled = false; startBtn.textContent = '💳 Tạo mã QR thanh toán ' + fmtVnd(payAmountNow()); }
      if (res && res.error === 'auth') { authExpired(); return; }
      if (!res || res.ok !== true) {
        var msg = (res && res.error === 'admin') ? 'Tài khoản quản trị không cần thanh toán.'
          : ((res && res.error === 'bank') ? 'Chưa cấu hình tài khoản ngân hàng nhận tiền. Vui lòng liên hệ quản trị viên.'
          : (res && res.error === 'ref_code') ? 'Mã giới thiệu không hợp lệ. Vui lòng kiểm tra lại hoặc để trống.'
          : ((res && res.error === 'ref_self') ? 'Không thể dùng mã giới thiệu của chính mình.'
          : ((res && res.error === 'gift_code') ? ((res && res.message) ? String(res.message) : 'Mã quà tặng không hợp lệ hoặc đã hết hạn.')
          : (res && res.message ? String(res.message) : 'Chưa tạo được mã thanh toán. Vui lòng thử lại.'))));
        if (hint) hint.textContent = msg;
        if (res && res.error === 'gift_code') { state.giftQuote = null; setGiftHint(msg, 'err'); }
        renderPaywallTerms();
        return;
      }
      state.payment = res;
      if (res.gift_code && Number(res.discount_amount || 0) > 0) {
        var gEl = $('#pay-gift-code'); if (gEl && !String(gEl.value || '').trim()) gEl.value = String(res.gift_code);
        state.giftQuote = { ok: true, code: String(res.gift_code), months: months, base_amount: Number(res.base_amount || total), discount_amount: Number(res.discount_amount), final_amount: Number(res.amount || total) };
        setGiftHint('🎁 Đã áp dụng mã ' + String(res.gift_code) + ': giảm ' + fmtVnd(res.discount_amount || 0) + ' — còn ' + fmtVnd(res.amount || 0), 'ok');
      }
      var paidAmt = Number(res.amount || total);
      if (hint) hint.textContent = 'Bấm nút để tạo mã VietQR ' + fmtVnd(paidAmt) + (Number(res.discount_amount || 0) > 0 ? (' (đã giảm ' + fmtVnd(res.discount_amount) + ')') : '') + '. Mỗi lần gia hạn cộng thêm ' + totalDays + ' ngày; nếu đang còn hạn hoặc còn dùng thử thì được cộng dồn tiếp.';
      renderPaymentState();
      var code = String(res.code || '');
      payPollTimer = setInterval(function () { if (state.payment && state.payment.code === code) pollPayStatus(code); }, 5000);
      payClockTimer = setInterval(updatePayClock, 1000);
    });
  }
  function showPaywall(info, opts) {
    opts = opts || {};
    state.paywallBlocked = opts.blocked !== false;
    var blocked = state.paywallBlocked;
    state.paywall = info || { ok: false, error: 'payment_required' };
    state.payPrice = Number((info && info.price) || (state.access && state.access.price) || 30000);
    state.payDays = Number((info && info.days) || (state.access && state.access.days) || 30);
    state.payPackages = normalizePackages((info && info.packages) || (state.access && state.access.packages));
    if (info && info.wallet_balance !== undefined) state.access = info;
    state.payMonths = 1;
    var refEl = $('#pay-ref-code'); if (refEl) refEl.value = '';
    resetGiftInputs();
    prefillRefInput();
    stopPayPolling();
    state.payment = null;
    state.paymentStarting = false;
    if (blocked) {
      state.targets = [];
      state.loaded = false;
      state.lastSync = null;
      lastListSig = '';
      lastTabsSig = '';
    }
    renderPaywallCopy();
    renderPaymentState();
    applyUidUi();
    scheduleRender();
  }
  function openPayment(prefillGift) {
    if (!isLoggedIn()) return;
    if (state.access && state.access.reason === 'admin') return;
    if (state.paywall) return;
    var info = {
      ok: true,
      price: Number((state.access && state.access.price) || state.payPrice || 30000),
      days: Number((state.access && state.access.days) || state.payDays || 30),
    };
    showPaywall(info, { blocked: false });
    if (typeof prefillGift === 'string' && prefillGift.trim()) {
      var gEl = $('#pay-gift-code');
      if (gEl) gEl.value = prefillGift.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 24);
      setGiftHint('Đang áp dụng mã ' + currentGiftCode() + '…', '');
    }
    // Khách vừa bấm nút Thanh toán → tạo mã QR ngay; còn màn hình hết hạn tự hiện thì phải bấm nút mới tạo.
    startPaywall();
  }
  function closePayment() {
    if (!state.paywall || state.paywallBlocked) return;
    if (payClockTimer) { clearInterval(payClockTimer); payClockTimer = null; }
    if (!state.payment) stopPayPolling();
    state.paywall = null;
    state.paywallBlocked = false;
    state.paymentStarting = false;
    applyUidUi();
    scheduleRender();
  }
  function loadMemberAndTargets() {
    if (!isConfigured() || !isLoggedIn()) return Promise.resolve();
    return webCall({ op: 'member' }).then(function (res) {
      if (res && res.error === 'auth') { authExpired(); return; }
      if (res && res.error === 'locked') { showLocked(res); return; }
      if (res && res.error === 'payment_required') { showPaywall(res); loadPromoBanner(); return; }
      if (res && res.ok === true) {
        state.locked = null;
        state.access = res;
        state.memberSyncAt = Date.now();
        if (state.paywall && state.paywallBlocked) {
          stopPayPolling();
          state.paywall = null;
          state.paywallBlocked = false;
          state.payment = null;
          state.paymentStarting = false;
        }
        applyUidUi();
        loadPromoBanner();
        fetchTargets();
        return;
      }
      fetchTargets();
    });
  }

  /* ------------------------------------------------------------------ modals */
  function openModal(id) {
    var m = $(id);
    if (!m) return;
    m.hidden = false;
    var first = m.querySelector('input, textarea') || m.querySelector('button.btn-primary') || m.querySelector('button');
    if (first && first.focus) setTimeout(function () { try { first.focus(); } catch (e) { /* ignore */ } }, 60);
  }
  function closeModal(id) {
    var m = $(id);
    if (m) m.hidden = true;
  }
  function closeAllModals() {
    Array.prototype.forEach.call(document.querySelectorAll('.modal'), function (m) {
      if (m.id === 'paywall') return; // paywall có luồng đóng riêng (không đóng khi đang bị chặn)
      m.hidden = true;
    });
  }

  /* ------------------------------------------------------------------ actions (UID sở hữu, không cần PIN) */
  function callAction(action, url, extra) {
    if (!isConfigured()) return Promise.resolve({ ok: false, error: 'network' });
    if (!isLoggedIn()) return Promise.resolve({ ok: false, error: 'auth' });
    extra = extra || {};
    var payload = {
      op: 'action',
      action: action,
      url: url,
      note: extra.note == null ? '' : String(extra.note),
      name: extra.name == null ? '' : String(extra.name),
      alert_mode: extra.alert_mode == null ? '' : String(extra.alert_mode),
    };
    if (extra.label !== undefined) payload.label = extra.label == null ? '' : String(extra.label);
    if (extra.watch_name !== undefined) payload.watch_name = extra.watch_name ? '1' : '0';
    if (extra.watch_avatar !== undefined) payload.watch_avatar = extra.watch_avatar ? '1' : '0';
    if (extra.watch_verified !== undefined) payload.watch_verified = extra.watch_verified ? '1' : '0';
    return webCall(payload).then(function (res) {
      if (!res) return { ok: false, error: 'network' };
      if (res.error === 'auth') { authExpired(); return { ok: false, error: 'auth' }; }
      if (res.error === 'payment_required') { showPaywall(res); return { ok: false, error: 'payment_required' }; }
      if (res.error === 'uid' || res.error === 'network') return { ok: false, error: res.error };
      if (res.ok === true || res.error) return res;
      return { ok: false, error: 'network' };
    });
  }
  function actionErrorText(res) {
    var e = res && res.error;
    var m = res && res.message ? String(res.message) : '';
    if (e === 'auth') return ['🔐', 'Phiên đăng nhập hết hạn', 'Vui lòng đăng nhập lại bằng Telegram.'];
    if (e === 'payment_required') return ['💳', 'Cần gia hạn sử dụng', 'Dùng thử miễn phí đã kết thúc — quét mã QR để gia hạn 30.000đ/tháng.'];
    if (e === 'uid') return ['🆔', 'Cần UID Telegram', 'Nhập UID Telegram của bạn để xem và thao tác trên danh sách của bạn.'];
    if (e === 'not_found') return ['🔎', 'Nick không còn trong danh sách', 'Có thể nick vừa được xóa ở nơi khác.'];
    if (e === 'rate') return ['⏳', 'Vừa kiểm tra xong', m || 'Nick vừa được kiểm tra ít giây trước — thử lại sau 15 giây.'];
    if (e === 'exists') return ['📋', 'Nick đã có trong danh sách', m || 'Nick này đã được theo dõi rồi.'];
    if (e === 'share') return ['🔗', 'Không mở được link chia sẻ', m || 'Hãy mở link trên Facebook, bấm vào trang cá nhân rồi sao chép link dạng facebook.com/ten.nick hoặc facebook.com/profile.php?id=... rồi dán lại.'];
    if (e === 'url' || e === 'reserved' || e === 'empty') return ['⚠️', 'Link chưa hợp lệ', m || 'Hãy kiểm tra lại link Facebook.'];
    if (e === 'action') return ['⚠️', 'Thao tác chưa được hỗ trợ', 'Hãy tải lại trang rồi thử lại.'];
    return ['⚠️', 'Không thực hiện được', m || 'Kiểm tra kết nối mạng và thử lại.'];
  }
  function showActionError(res) {
    var t = actionErrorText(res);
    toast('warn', t[0], t[1], t[2]);
  }
  function afterSuccess(msg) {
    fetchTargets({ silent: true });
    if (msg) toast(msg.tone || 'live', msg.ico || '✅', msg.title || 'Đã thực hiện', msg.text || '');
  }
  function tryAction(action, url, extra, msg, onDone) {
    return callAction(action, url, extra).then(function (res) {
      if (res && res.ok) {
        afterSuccess(msg);
        if (typeof onDone === 'function') onDone(res);
        return true;
      }
      showActionError(res);
      if (typeof onDone === 'function') onDone(res);
      return false;
    });
  }

  /* ------------------------------------------------------------------ edit / delete / share */
  function openEdit(url) {
    var t = findTarget(url);
    if (!t) return;
    editingUrl = url;
    var nameEl = $('#edit-name');
    var noteEl = $('#edit-note');
    var modeEl = $('#edit-alert-mode');
    if (nameEl) nameEl.value = String(t.display_name || '');
    if (noteEl) noteEl.value = String(t.note || '');
    if (modeEl) modeEl.value = ['all', 'live', 'die', 'off'].indexOf(String(t.alert_mode || 'all')) !== -1 ? String(t.alert_mode || 'all') : 'all';
    var labelEl = $('#edit-label'); if (labelEl) labelEl.value = String(t.label || '');
    var wnEl = $('#edit-watch-name'); if (wnEl) wnEl.checked = t.watch_name !== false;
    var waEl = $('#edit-watch-avatar'); if (waEl) waEl.checked = t.watch_avatar !== false;
    var wvEl = $('#edit-watch-verified'); if (wvEl) wvEl.checked = t.watch_verified !== false;
    openModal('#edit-modal');
  }
  function submitEdit(e) {
    if (e) e.preventDefault();
    if (!editingUrl) return;
    var url = editingUrl;
    var nameEl = $('#edit-name');
    var noteEl = $('#edit-note');
    var modeEl = $('#edit-alert-mode');
    var name = nameEl ? String(nameEl.value || '').trim() : '';
    var note = noteEl ? String(noteEl.value || '').trim() : '';
    var labelEl = $('#edit-label');
    var wnEl = $('#edit-watch-name');
    var waEl = $('#edit-watch-avatar');
    var wvEl = $('#edit-watch-verified');
    var label = labelEl ? String(labelEl.value || '').trim().slice(0, 120) : '';
    var alertMode = modeEl ? String(modeEl.value || 'all').trim() : 'all';
    editingUrl = null;
    closeModal('#edit-modal');
    tryAction('edit', url, {
      name: name, note: note, alert_mode: alertMode, label: label,
      watch_name: !(wnEl && !wnEl.checked),
      watch_avatar: !(waEl && !waEl.checked),
      watch_verified: !(wvEl && !wvEl.checked)
    }, { tone: 'live', ico: '✏️', title: 'Đã lưu thay đổi', text: 'Tên hiển thị, nhãn, ghi chú và cài đặt cảnh báo đã được cập nhật.' });
  }
  function openHistory(url) {
    var t = findTarget(url);
    if (!t) return;
    state.historyUrl = url;
    var title = $('#history-title');
    if (title) title.textContent = '📜 Lịch sử LIVE / DIE — ' + displayName(t);
    var body = $('#history-body');
    if (body) body.innerHTML = '<p class="form-hint">Đang tải lịch sử…</p>';
    openModal('#history-modal');
    webCall({ op: 'history', url: url }).then(function (res) {
      if (state.historyUrl !== url) return;
      if (res && res.error === 'auth') { closeModal('#history-modal'); authExpired(); return; }
      if (res && res.error === 'payment_required') { closeModal('#history-modal'); showPaywall(res); return; }
      if (!res || res.ok !== true) {
        if (body) body.innerHTML = '<p class="form-hint">Chưa tải được lịch sử. Vui lòng thử lại.</p>';
        return;
      }
      var events = Array.isArray(res.events) ? res.events : [];
      var totalSec = Number(res.live_seconds_total || 0);
      var start = Number(res.live_started_at || 0);
      var nowSec = Math.floor(Date.now() / 1000);
      var nowLive = String(res.status || t.status || '').toLowerCase() === 'live' && start > 0 && !t.paused
        ? Math.max(0, nowSec - start) : 0;
      var base = (state.targets.filter(function (x) { return x.url === url; })[0] || {});
      var html = '<div class="hist-summary">' +
        '<span class="meta-chip">⏱ Tổng LIVE: <b>' + esc(fmtDur((totalSec + nowLive) * 1000)) + '</b></span>' +
        (nowLive > 0 ? '<span class="meta-chip">🟢 Đang LIVE: <b>' + esc(fmtDur(nowLive * 1000)) + '</b></span>' : '') +
        '<span class="meta-chip">🔄 Số lần đổi trạng thái: <b>' + esc(String(Number(res.event_count || events.length) || events.length)) + '</b></span>' +
        '</div>';
      if (!events.length) {
        html += '<p class="form-hint">Chưa có lần chuyển LIVE / DIE nào được ghi nhận. Lịch sử sẽ bắt đầu từ lần đổi trạng thái tiếp theo.</p>';
      } else {
        html += '<ul class="hist-list">' + events.map(function (ev) {
          var st = String(ev.status || '').toLowerCase();
          var prev = String(ev.prev_status || '').trim();
          var toLabel = st === 'live' ? '🟢 LIVE' : (st === 'die' ? '🔴 DIE' : esc(st.toUpperCase()));
          var trans = prev ? (prev.toUpperCase() + ' → ') : '';
          var dur = ev.duration_sec == null ? '' : (' · LIVE ' + fmtDur(Number(ev.duration_sec) * 1000));
          return '<li class="hist-item"><span><strong>' + esc(trans) + toLabel + '</strong>' + esc(dur) + '</span>' +
            '<small>' + esc(fmtAbs(ev.changed_at)) + '</small></li>';
        }).join('') + '</ul>';
      }
      if (body) body.innerHTML = html;
    });
  }
  function openDelete(url) {
    var t = findTarget(url);
    if (!t) return;
    deletingUrl = url;
    var body = $('#confirm-body');
    if (body) body.innerHTML = 'Nick <strong>' + esc(displayName(t)) + '</strong> sẽ bị xóa khỏi danh sách theo dõi. Bạn có chắc không?';
    openModal('#confirm-modal');
  }
  function confirmDelete() {
    if (!deletingUrl) return;
    var url = deletingUrl;
    var t = findTarget(url);
    deletingUrl = null;
    closeModal('#confirm-modal');
    tryAction('delete', url, {}, { tone: 'warn', ico: '🗑', title: 'Đã xóa khỏi danh sách theo dõi', text: t ? displayName(t) : '' });
  }
  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text).then(function () { return true; }).catch(function () { return fallbackCopy(text); });
    }
    return Promise.resolve(fallbackCopy(text));
  }
  function fallbackCopy(text) {
    try {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      var ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return !!ok;
    } catch (e) { return false; }
  }
  function shareTarget(url) {
    var t = findTarget(url);
    var link = safeUrl(url);
    if (link === '#') return;
    var name = t ? displayName(t) : 'CheckLive';
    if (navigator.share) {
      navigator.share({ title: name + ' — CheckLive', text: name + ' · CheckLive', url: link }).then(function () {
        toast('live', '📤', 'Đã mở chia sẻ', 'Chọn ứng dụng để gửi link.');
      }).catch(function (err) {
        if (err && err.name === 'AbortError') return;
        copyText(link).then(function (ok) {
          if (ok) toast('live', '📋', 'Đã sao chép link', link);
          else toast('warn', '📤', 'Không chia sẻ được', 'Hãy mở Facebook rồi sao chép link thủ công.');
        });
      });
      return;
    }
    copyText(link).then(function (ok) {
      if (ok) toast('live', '📋', 'Đã sao chép link', link);
      else toast('warn', '📤', 'Không sao chép được', 'Hãy mở Facebook rồi sao chép link thủ công.');
    });
  }
  function handleCardAction(act, url, field) {
    var t = findTarget(url);
    if (act === 'watch') {
      if (!t) return;
      var fld = String(field || '').toLowerCase();
      if (['name', 'avatar', 'verified'].indexOf(fld) === -1) return;
      var nextName = t.watch_name !== false;
      var nextAvatar = t.watch_avatar !== false;
      var nextVerified = t.watch_verified !== false;
      var wasOn = fld === 'name' ? nextName : (fld === 'avatar' ? nextAvatar : nextVerified);
      if (fld === 'name') nextName = !nextName;
      else if (fld === 'avatar') nextAvatar = !nextAvatar;
      else nextVerified = !nextVerified;
      var fieldTitle = fld === 'name' ? 'tên hiển thị' : (fld === 'avatar' ? 'ảnh đại diện' : 'tích xanh');
      tryAction('edit', url, {
        name: t.display_name || '',
        note: t.note == null ? '' : String(t.note),
        alert_mode: t.alert_mode || 'all',
        label: t.label == null ? '' : String(t.label),
        watch_name: nextName,
        watch_avatar: nextAvatar,
        watch_verified: nextVerified
      }, { tone: wasOn ? 'warn' : 'live', ico: wasOn ? '🔕' : '🔔', title: (wasOn ? 'Đã tắt theo dõi ' : 'Đã bật theo dõi ') + fieldTitle, text: displayName(t) + ' — thay đổi được lưu ngay.' });
      return;
    }
    if (act === 'share') { shareTarget(url); return; }
    if (act === 'edit') { openEdit(url); return; }
    if (act === 'history') { openHistory(url); return; }
    if (act === 'delete') { openDelete(url); return; }
    if (act === 'report') { openSupportModal({ kind: 'error', url: url }); return; }
    if (act === 'check') {
      if (!t) return;
      tryAction('check', url, {}, { tone: 'live', ico: '⚡', title: 'Đã kiểm tra ngay', text: displayName(t) + ' vừa được kiểm tra trạng thái.' });
      return;
    }
    if (act === 'toggle') {
      if (!t) return;
      if (t.paused) tryAction('resume', url, {}, { tone: 'live', ico: '▶️', title: 'Đã theo dõi tiếp', text: displayName(t) });
      else tryAction('pause', url, {}, { tone: 'warn', ico: '⏸', title: 'Đã tạm dừng theo dõi', text: displayName(t) });
    }
  }

  /* ------------------------------------------------------------------ add link */
  function setAddError(message) {
    var el = $('#add-error');
    if (!el) return;
    el.hidden = !message;
    el.textContent = message || '';
  }
  function setAddBusy(busy) {
    addingBusy = !!busy;
    var btn = $('#add-submit');
    if (!btn) return;
    btn.disabled = !!busy;
    btn.textContent = busy ? '⏳ Đang thêm…' : '➕ Thêm vào theo dõi';
  }
  function openAddModal(prefill) {
    if (!isLoggedIn()) { authExpired(); return; }
    setAddError('');
    setAddBusy(false);
    var pre = (typeof prefill === 'string' && prefill.trim()) ? prefill.trim() : '';
    if (!pre && state.sharedUrl) { pre = String(state.sharedUrl || '').trim(); state.sharedUrl = null; }
    var url = $('#add-url');
    if (url) url.value = pre;
    var note = $('#add-note'); if (note) note.value = '';
    var addLabel = $('#add-label'); if (addLabel) addLabel.value = '';
    ['#add-watch-name', '#add-watch-avatar', '#add-watch-verified'].forEach(function (sel) { var cb = $(sel); if (cb) cb.checked = true; });
    openModal('#add-modal');
    if (pre) toast('live', '📲', 'Đã điền sẵn link vừa chia sẻ', 'Kiểm tra link rồi bấm Thêm vào theo dõi.');
  }
  function submitAdd(e) {
    if (e) e.preventDefault();
    if (addingBusy) return;
    var urlEl = $('#add-url');
    var noteEl = $('#add-note');
    var raw = urlEl ? String(urlEl.value || '') : '';
    var note = noteEl ? String(noteEl.value || '').trim() : '';
    var rawLines = raw.split(/\r?\n/).map(function (x) { return x.trim(); }).filter(function (x) { return !!x; });
    if (!rawLines.length) { setAddError('Hãy dán ít nhất một link Facebook, Instagram hoặc TikTok.'); if (urlEl) urlEl.focus(); return; }
    if (rawLines.length > 20) { setAddError('Mỗi lần chỉ thêm tối đa 20 link. Hãy chia thành nhiều lần.'); if (urlEl) urlEl.focus(); return; }
    for (var i = 0; i < rawLines.length; i++) {
      if (/\s/.test(rawLines[i])) {
        setAddError('Dòng ' + (i + 1) + ': Link không được chứa khoảng trắng.');
        if (urlEl) urlEl.focus();
        return;
      }
    }
    // Bỏ các dòng trùng nhau trong cùng lần dán để tránh gửi trùng link làm phình dữ liệu
    var seenLines = {};
    var lines = [];
    var duplicateLines = 0;
    rawLines.forEach(function (ln) {
      var key = ln.toLowerCase().replace(/\/+$/, '');
      if (seenLines[key]) { duplicateLines += 1; return; }
      seenLines[key] = 1;
      lines.push(ln);
    });
    if (note.length > 300) note = note.slice(0, 300);
    var addLabelEl = $('#add-label');
    var addLabel = addLabelEl ? String(addLabelEl.value || '').trim().slice(0, 120) : '';
    var addWnEl = $('#add-watch-name');
    var addWaEl = $('#add-watch-avatar');
    var addWvEl = $('#add-watch-verified');
    var addExtra = {
      note: note, label: addLabel,
      watch_name: !(addWnEl && !addWnEl.checked),
      watch_avatar: !(addWaEl && !addWaEl.checked),
      watch_verified: !(addWvEl && !addWvEl.checked)
    };
    setAddError('');
    setAddBusy(true);
    var okCount = 0;
    var errors = [];
    var failLines = [];
    var chain = Promise.resolve();
    lines.forEach(function (rawUrl) {
      chain = chain.then(function () {
        return callAction('add', rawUrl, addExtra).then(function (res) {
          if (res && res.ok) {
            okCount += 1;
          } else {
            failLines.push(rawUrl);
            errors.push(rawUrl + ' — ' + ((res && res.message) ? String(res.message) : actionErrorText(res)[2]));
          }
        });
      });
    });
    return chain.then(function () {
      setAddBusy(false);
      if (okCount > 0) {
        afterSuccess({
          tone: 'live', ico: '➕',
          title: okCount === 1 ? 'Đã thêm vào danh sách theo dõi' : ('Đã thêm ' + okCount + ' nick'),
          text: (okCount === 1 ? 'Nick sẽ được kiểm tra ngay và tự cập nhật ở lượt quét tới.' : 'Các nick sẽ được kiểm tra ngay và tự cập nhật ở lượt quét tới.') + (duplicateLines ? (' · Đã bỏ qua ' + duplicateLines + ' link trùng trong lần dán.') : '')
        });
      }
      if (!errors.length) {
        if (urlEl) urlEl.value = '';
        if (noteEl) noteEl.value = '';
        if (addLabelEl) addLabelEl.value = '';
        setAddError('');
        closeModal('#add-modal');
      } else {
        if (urlEl) urlEl.value = failLines.join('\n');
        var shown = errors.slice(0, 4).join(' · ') + (errors.length > 4 ? (' · … và ' + (errors.length - 4) + ' lỗi khác') : '');
        setAddError((okCount ? ('Đã thêm ' + okCount + ' link. Còn lỗi: ') : '') + shown);
      }
    });
  }

  /* ------------------------------------------------------------------ Telegram alerts */
  function tgBotUsername() {
    var u = String(cfg.TELEGRAM_BOT_USERNAME || '').trim().replace(/^@+/, '');
    return u || 'Dvfb_live_bot';
  }
  function applyTelegramConfig() {
    var user = tgBotUsername();
    var botUrl = 'https://t.me/' + encodeURIComponent(user) + '?start=checklive';
    var open = $('#tg-open-bot');
    if (open) open.href = botUrl;
    var gateOpen = $('#gate-open-bot');
    if (gateOpen) gateOpen.href = botUrl;
    var hint = $('#tg-bot-hint');
    if (hint) hint.textContent = 'Bot: @' + user;
  }
  function setTgError(message) {
    var el = $('#tg-error');
    if (!el) return;
    el.hidden = !message;
    el.textContent = message || '';
  }
  function setTgBusy(busy, mode) {
    tgBusy = !!busy;
    var submit = $('#tg-submit');
    var retest = $('#tg-retest');
    var change = $('#tg-change');
    if (submit) submit.disabled = !!busy;
    if (retest) {
      retest.disabled = !!busy;
      retest.textContent = (busy && mode === 'retest') ? '⏳ Đang gửi thử…' : '📨 Gửi thử lại';
    }
    if (change) change.disabled = !!busy;
  }
  function syncTelegramModal() {
    applyTelegramConfig();
    var session = getSession();
    var stepBot = $('#tg-step-bot');
    var stepForm = $('#tg-step-form');
    var savedBox = $('#tg-saved');
    var showSaved = !!session.uid;
    if (savedBox) savedBox.hidden = !showSaved;
    // UID lấy từ phiên đăng nhập Telegram — không còn nhập tay
    if (stepBot) stepBot.hidden = true;
    if (stepForm) stepForm.hidden = true;
    if (session.uid) {
      var su = $('#tg-saved-uid'); if (su) su.textContent = session.uid;
      var sn = $('#tg-saved-name'); if (sn) sn.textContent = session.name ? ' · ' + session.name : '';
    }
    setTgError('');
  }
  function renderTelegramPref() {
    var enabled = state.telegramNotify !== false;
    var busy = !!state.tgPrefBusy;
    var dot = $('#tg-pref-dot');
    if (dot) dot.className = 'notify-dot ' + (enabled ? 'is-on' : 'is-off');
    var st = $('#tg-pref-status');
    if (st) st.textContent = busy ? 'Đang kiểm tra cài đặt…' : (enabled ? 'Đang bật thông báo Telegram' : 'Đã tắt thông báo Telegram');
    var hint = $('#tg-pref-hint');
    if (hint) hint.textContent = enabled
      ? 'Bạn sẽ nhận cảnh báo LIVE/DIE qua Telegram. Có thể tắt bất cứ lúc nào; thông báo trên ứng dụng không bị ảnh hưởng.'
      : 'Bạn đang tắt cảnh báo Telegram. Thông báo trên ứng dụng (nếu đã bật) vẫn hoạt động bình thường.';
    var btn = $('#tg-pref-toggle');
    if (btn) {
      btn.disabled = busy;
      btn.textContent = busy ? '⏳ Đang lưu…' : (enabled ? '🔕 Tắt thông báo Telegram' : '🔔 Bật thông báo Telegram');
      btn.className = 'btn' + (enabled ? '' : ' btn-primary');
      btn.setAttribute('aria-pressed', enabled ? 'true' : 'false');
    }
  }
  function loadTelegramPref() {
    if (!isConfigured() || !isLoggedIn()) return;
    state.tgPrefBusy = true;
    renderTelegramPref();
    webCall({ op: 'notify_pref' }).then(function (res) {
      state.tgPrefBusy = false;
      if (res && res.error === 'auth') { authExpired(); return; }
      if (res && res.ok === true) state.telegramNotify = res.enabled !== false;
      renderTelegramPref();
    });
  }
  function toggleTelegramPref() {
    if (!isLoggedIn() || state.tgPrefBusy) return;
    var next = state.telegramNotify === false;
    state.tgPrefBusy = true;
    state.telegramNotify = next;
    renderTelegramPref();
    webCall({ op: 'notify_pref', enabled: next ? '1' : '0' }).then(function (res) {
      state.tgPrefBusy = false;
      if (res && res.error === 'auth') { authExpired(); return; }
      if (!res || res.ok !== true) {
        state.telegramNotify = !next;
        renderTelegramPref();
        toast('warn', '⚠️', 'Chưa lưu được cài đặt', 'Kiểm tra kết nối mạng và thử lại.');
        return;
      }
      state.telegramNotify = res.enabled !== false;
      renderTelegramPref();
      if (state.telegramNotify) toast('live', '🔔', 'Đã bật thông báo Telegram', 'Bạn sẽ nhận cảnh báo LIVE/DIE qua Telegram.');
      else toast('warn', '🔕', 'Đã tắt thông báo Telegram', 'Bạn sẽ không nhận cảnh báo qua Telegram nữa; thông báo trên ứng dụng vẫn giữ nguyên.');
    });
  }
  function initQuietSelects() {
    var s = $('#quiet-start'), e = $('#quiet-end');
    if (!s || !e || s.options.length) return;
    for (var h = 0; h < 24; h++) {
      var label = pad(h) + ':00';
      var o1 = document.createElement('option'); o1.value = String(h); o1.textContent = label; s.appendChild(o1);
      var o2 = document.createElement('option'); o2.value = String(h); o2.textContent = label; e.appendChild(o2);
    }
  }
  function renderQuietPref() {
    initQuietSelects();
    var a = state.access || {};
    var en = !!a.quiet_enabled;
    var start = Number(a.quiet_start == null ? 22 : a.quiet_start);
    var end = Number(a.quiet_end == null ? 6 : a.quiet_end);
    var cb = $('#quiet-toggle'); if (cb) cb.checked = en;
    var s = $('#quiet-start'); if (s) s.value = String(start >= 0 && start <= 23 ? start : 22);
    var e = $('#quiet-end'); if (e) e.value = String(end >= 0 && end <= 23 ? end : 6);
    var btn = $('#quiet-save');
    if (btn) {
      btn.disabled = !!state.quietBusy;
      btn.textContent = state.quietBusy ? '⏳ Đang lưu…' : '💾 Lưu giờ yên tĩnh';
    }
    var hint = $('#quiet-hint');
    if (hint) {
      hint.textContent = en
        ? ('Đang bật: không gửi Telegram từ ' + pad(start) + ':00 đến ' + pad(end) + ':00 (giờ Việt Nam). Thông báo ứng dụng vẫn gửi bình thường.')
        : 'Đang tắt. Bật để tạm ngừng cảnh báo Telegram trong khoảng giờ bạn chọn (ví dụ 23:00 – 06:00).';
    }
  }
  function saveQuietPref() {
    if (!isLoggedIn() || state.quietBusy) return;
    var cb = $('#quiet-toggle');
    var s = $('#quiet-start');
    var e = $('#quiet-end');
    var enabled = !!(cb && cb.checked);
    var start = Number(s ? s.value : 22);
    var end = Number(e ? e.value : 6);
    if (enabled && start === end) {
      toast('warn', '🌙', 'Giờ yên tĩnh chưa hợp lệ', 'Giờ bắt đầu và kết thúc phải khác nhau.');
      return;
    }
    state.quietBusy = true;
    renderQuietPref();
    webCall({
      op: 'quiet_pref',
      quiet_enabled: enabled ? '1' : '0',
      quiet_start: String(start),
      quiet_end: String(end),
    }).then(function (res) {
      state.quietBusy = false;
      if (res && res.error === 'auth') { authExpired(); return; }
      if (!res || res.ok !== true) {
        renderQuietPref();
        toast('warn', '⚠️', 'Chưa lưu được giờ yên tĩnh', 'Kiểm tra kết nối mạng và thử lại.');
        return;
      }
      if (state.access) {
        state.access.quiet_enabled = !!res.enabled;
        state.access.quiet_start = Number(res.start);
        state.access.quiet_end = Number(res.end);
      }
      renderQuietPref();
      toast('live', '🌙', 'Đã lưu giờ yên tĩnh', res.enabled
        ? ('Không gửi Telegram từ ' + pad(Number(res.start)) + ':00 đến ' + pad(Number(res.end)) + ':00 (giờ VN). Thông báo ứng dụng vẫn gửi.')
        : 'Đã tắt giờ yên tĩnh — cảnh báo Telegram hoạt động bình thường.');
    });
  }
  function openTelegramModal() {
    if (!isLoggedIn()) { applyUidUi(); scheduleRender(); return; }
    setTgBusy(false);
    syncTelegramModal();
    renderQuietPref();
    openModal('#telegram-modal');
    loadTelegramPref();
  }
  function callTelegramJoin(name, test) {
    if (!isConfigured() || !isLoggedIn()) return Promise.resolve({ ok: false, error: 'auth' });
    return webCall({ op: 'join', name: name || '', test: test !== false ? '1' : '0' }).then(function (res) {
      if (res && typeof res === 'object' && res.ok === true) return res;
      if (res && res.error === 'auth') { authExpired(); return { ok: false, error: 'auth', message: 'Phiên đăng nhập hết hạn.' }; }
      if (res && res.error === 'payment_required') { showPaywall(res); return { ok: false, error: 'payment_required', message: 'Dùng thử miễn phí đã kết thúc — hãy gia hạn để tiếp tục.' }; }
      if (res && res.error) return { ok: false, error: res.error, message: res.message };
      return { ok: false, error: 'network' };
    });
  }
  function tgResultToast(res) {
    var test = res && res.test;
    if (test === 'sent') toast('live', '📨', 'Đã lưu UID & gửi tin thử', 'Kiểm tra Telegram của bạn để xem tin nhắn thử.');
    else if (test === 'rate_limited') toast('warn', '⏳', 'Đã lưu UID', 'Tin thử vừa được gửi ít phút trước — hãy kiểm tra Telegram của bạn.');
    else if (test === 'no_bot') toast('warn', '💾', 'Đã lưu UID', 'Chưa gửi được tin thử vì bot chưa được kết nối. Liên hệ quản trị viên.');
    else if (test === 'failed') toast('warn', '⚠️', 'Đã lưu UID nhưng chưa gửi được tin thử', 'Hãy bấm Start trong bot Telegram rồi bấm Gửi thử lại.');
    else toast('live', '💾', 'Đã lưu UID Telegram', 'Bạn sẽ nhận cảnh báo khi nick đổi trạng thái.');
  }
  function registerTelegram(name, mode) {
    if (tgBusy) return;
    var session = getSession();
    if (!session.uid || !session.token) {
      setTgError('Vui lòng đăng nhập bằng Telegram trước.');
      applyUidUi();
      return;
    }
    var cleanName = String(name || session.name || '').replace(/\s+/g, ' ').trim().slice(0, 60);
    setTgError('');
    setTgBusy(true, mode);
    callTelegramJoin(cleanName, true).then(function (res) {
      setTgBusy(false);
      if (!res || res.ok !== true) {
        setTgError((res && res.message) ? String(res.message) : 'Không gửi được tin thử. Kiểm tra kết nối mạng và thử lại.');
        return;
      }
      var savedUid = String(res.uid || session.uid);
      var savedName = cleanName || session.name;
      saveSession({ token: session.token, uid: savedUid, name: savedName });
      state.ownerUid = savedUid;
      state.ownerName = savedName;
      state.token = session.token;
      syncTelegramModal();
      tgResultToast(res);
    });
  }
  function submitTelegram(e) {
    if (e) e.preventDefault();
    retestTelegram();
  }
  function changeTelegramUid() {
    logoutSession();
  }
  function retestTelegram() {
    if (tgBusy) return;
    var session = getSession();
    if (!session.uid) { applyUidUi(); scheduleRender(); return; }
    registerTelegram(session.name, 'retest');
  }

  /* ------------------------------------------------------------------ PWA install */
  function isStandalone() {
    return (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || window.navigator.standalone === true;
  }
  function isIOS() {
    return /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  }
  function initInstall() {
    var btn = $('#btn-install');
    if (!btn) return;
    if (isStandalone()) { btn.hidden = true; return; }
    window.addEventListener('beforeinstallprompt', function (e) {
      e.preventDefault();
      deferredPrompt = e;
      btn.hidden = false;
    });
    window.addEventListener('appinstalled', function () {
      deferredPrompt = null;
      btn.hidden = true;
      toast('live', '📲', 'Đã cài ứng dụng', 'CheckLive đã được thêm vào thiết bị của bạn.');
    });
    if (isIOS()) btn.hidden = false;
  }
  function onInstallClick() {
    var btn = $('#btn-install');
    if (deferredPrompt) {
      deferredPrompt.prompt();
      var p = deferredPrompt.userChoice;
      if (p && p.then) p.then(function () { deferredPrompt = null; if (btn) btn.hidden = true; });
      else { deferredPrompt = null; if (btn) btn.hidden = true; }
      return;
    }
    if (isIOS()) {
      openTip('📲 Cài CheckLive trên iPhone / iPad', '<ol><li>Mở trang này bằng <strong>Safari</strong>.</li><li>Bấm nút <strong>Chia sẻ</strong> (khung vuông có mũi tên lên).</li><li>Chọn <strong>Thêm vào Màn hình chính</strong> → <strong>Thêm</strong>.</li><li>Mở ứng dụng <strong>CheckLive</strong> từ màn hình chính, vào <strong>Cài đặt thông báo</strong> (nút 🔔) rồi bấm <strong>Bật thông báo</strong>.</li></ol>');
      return;
    }
    openTip('📲 Cài ứng dụng', '<p>Mở menu trình duyệt (⋮ hoặc ⋯) → chọn <strong>Cài ứng dụng</strong> / <strong>Thêm vào màn hình chính</strong>.</p><p>Nếu chưa thấy mục này, hãy dùng Chrome/Edge trên Android hoặc Safari trên iPhone (iOS 16.4+).</p>');
  }

  /* ------------------------------------------------------------------ OneSignal push */
  function notifySupported() {
    return oneSignalConfigured() && ('Notification' in window) && !!window.isSecureContext;
  }
  function syncOneSignalUid() {
    if (!oneSignal) return Promise.resolve();
    try {
      if (isLoggedIn() && typeof oneSignal.login === 'function') {
        var p = oneSignal.login(String(state.ownerUid));
        if (p && typeof p.catch === 'function') return p.catch(function (err) { console.warn('push login error', err); });
        return Promise.resolve(p);
      } else if (typeof oneSignal.logout === 'function') {
        var q = oneSignal.logout();
        if (q && typeof q.catch === 'function') return q.catch(function (err) { console.warn('push logout error', err); });
        return Promise.resolve(q);
      }
    } catch (e) { console.warn('push login exception', e); }
    return Promise.resolve();
  }
  // Gửi 1 thông báo thử ngay trên thiết bị sau khi bật để người dùng biết thông báo đã hoạt động.
  function showEnableTestNotification() {
    if (!('Notification' in window) || Notification.permission !== 'granted') return;
    var iconUrl = new URL('./icons/notification-icon-256.png', document.baseURI).href;
    var title = '🔔 CheckLive — Đã bật thông báo';
    var body = 'Thiết bị này đã sẵn sàng nhận thông báo khi nick theo dõi đổi LIVE / DIE.';
    var fallback = function () {
      try {
        var n = new Notification(title, { body: body, icon: iconUrl, tag: 'checklive-enabled-' + Date.now() });
        n.onclick = function () { try { window.focus(); n.close(); } catch (e) { /* ignore */ } };
      } catch (e) { /* ignore */ }
    };
    try {
      if (navigator.serviceWorker && navigator.serviceWorker.ready) {
        navigator.serviceWorker.ready.then(function (reg) {
          return reg.showNotification(title, {
            body: body,
            icon: iconUrl,
            badge: iconUrl,
            tag: 'checklive-enabled-' + Date.now(),
            data: { url: './' },
          });
        }).catch(fallback);
      } else fallback();
    } catch (e) { fallback(); }
  }
  function notifyIosNeedsInstall() {
    return isIOS() && !isStandalone();
  }
  function notifyState() {
    var perm = 'default';
    try { if (window.Notification && Notification.permission) perm = Notification.permission; } catch (e) { /* ignore */ }
    var granted = false;
    var optedIn = null;
    try { granted = !!(oneSignal && oneSignal.Notifications && oneSignal.Notifications.permission); } catch (e) { granted = false; }
    try {
      var ps = oneSignal && oneSignal.User && oneSignal.User.PushSubscription;
      if (ps && typeof ps.optedIn === 'boolean') optedIn = ps.optedIn;
    } catch (e) { /* ignore */ }
    if (granted) perm = 'granted';
    return { perm: perm, granted: granted, optedIn: optedIn, enabled: !!(granted && optedIn !== false) };
  }
  function notifyInitFailed() {
    oneSignal = null;
    notifyFailed = true;
    syncNotifyUi();
  }
  function syncNotifyUi() {
    var bell = $('#btn-bell');
    var btn = $('#btn-notify');
    var supported = notifySupported();
    // Luôn giữ nút nhận thông báo ứng dụng cạnh nút Telegram, kể cả khi dịch vụ thông báo lỗi/chưa hỗ trợ,
    // để người dùng bấm vào vẫn thấy hộp thoại giải thích thay vì nút biến mất.
    if (bell) bell.hidden = false;
    if (btn) btn.hidden = false;
    var st = notifyState();
    var iosBlocked = notifyIosNeedsInstall();
    if (bell) {
      bell.classList.toggle('is-on', st.enabled);
      bell.title = st.enabled ? 'Thông báo đang bật — bấm để cài đặt' : 'Cài đặt thông báo trên ứng dụng';
      bell.setAttribute('aria-pressed', st.enabled ? 'true' : 'false');
    }
    if (btn) {
      btn.classList.toggle('is-on', st.enabled);
      btn.textContent = st.enabled ? '🔔 Thông báo ứng dụng: Đang bật' : '🔔 Nhận thông báo trên ứng dụng';
    }
    var iphoneEl = $('#notify-iphone');
    if (iphoneEl) iphoneEl.hidden = !iosBlocked;
    var dotEl = $('#notify-dot');
    var statusEl = $('#notify-status');
    var hintEl = $('#notify-hint');
    var toggle = $('#notify-toggle');
    var mode = 'idle';
    var title = 'Chưa bật thông báo';
    var hint = 'Bấm “Bật thông báo” để nhận tin ngay trên thiết bị này khi nick đổi trạng thái. Khi được hỏi, hãy chọn “Cho phép”.';
    var btnText = '🔔 Bật thông báo';
    var disabled = false;
    if (!supported) {
      mode = 'warn';
      title = 'Thiết bị chưa hỗ trợ thông báo ứng dụng';
      hint = 'Trình duyệt này không hỗ trợ thông báo đẩy hoặc trang chưa dùng HTTPS. Hãy dùng Telegram để nhận cảnh báo khi nick đổi trạng thái.';
      btnText = '🔕 Không hỗ trợ';
      disabled = true;
    } else if (notifyFailed) {
      mode = 'blocked';
      title = 'Chưa bật được thông báo';
      hint = 'Không kết nối được dịch vụ thông báo hoặc tên miền này chưa được cấu hình. Vui lòng tải lại trang hoặc liên hệ quản trị viên.';
      btnText = '🔕 Chưa kết nối được';
      disabled = true;
    } else if (!oneSignal) {
      mode = 'idle';
      title = 'Đang chuẩn bị thông báo…';
      hint = 'Vui lòng đợi trong giây lát rồi thử lại.';
      btnText = '⏳ Đang chuẩn bị…';
      disabled = true;
    } else if (iosBlocked) {
      mode = 'warn';
      title = 'Cần cài ứng dụng vào Màn hình chính';
      hint = 'Trên iPhone / iPad, hãy cài ứng dụng vào Màn hình chính rồi mở từ biểu tượng CheckLive để bật thông báo.';
      btnText = '📲 Cài ứng dụng trước';
      disabled = true;
    } else if (st.perm === 'denied') {
      mode = 'blocked';
      title = 'Thông báo đang bị chặn';
      hint = 'Mở phần cài đặt của trình duyệt cho trang này, chọn cho phép Thông báo rồi quay lại đây.';
      btnText = '🔕 Đang bị chặn';
      disabled = true;
    } else if (st.enabled) {
      mode = 'on';
      title = 'Đã bật thông báo trên thiết bị này';
      hint = 'Bạn sẽ nhận thông báo mỗi khi nick theo dõi đổi LIVE / DIE — kể cả khi không mở ứng dụng. Thông báo thật sẽ đến khi nick đổi trạng thái (hoặc quản trị viên gửi thử).';
      btnText = '🔕 Tắt thông báo';
    } else if (st.granted) {
      mode = 'off';
      title = 'Thông báo đang tắt trên thiết bị này';
      hint = 'Thiết bị đã cho phép thông báo nhưng bạn đang tắt nhận tin. Bấm “Bật thông báo” để nhận lại.';
    }
    if (notifyBusy) {
      btnText = '⏳ Đang xử lý…';
      disabled = true;
    }
    if (statusEl) statusEl.textContent = title;
    if (hintEl) hintEl.textContent = hint;
    if (dotEl) dotEl.className = 'notify-dot' + (mode === 'on' ? ' is-on' : mode === 'warn' ? ' is-warn' : mode === 'blocked' ? ' is-off' : '');
    if (toggle) {
      toggle.textContent = btnText;
      toggle.disabled = disabled;
      toggle.className = 'btn ' + (mode === 'on' ? 'btn-danger' : 'btn-primary');
    }
  }
  function setNotifyBusy(busy) {
    notifyBusy = !!busy;
    syncNotifyUi();
  }
  function openNotifyModal() {
    syncNotifyUi();
    openModal('#notify-modal');
  }
  function initOneSignal() {
    var bell = $('#btn-bell');
    if (!bell) return;
    if (!notifySupported()) {
      syncNotifyUi();
      return;
    }
    // Không để nút bị kẹt ở "Đang chuẩn bị thông báo…" nếu SDK không tải/khởi tạo được
    var watchdog = setTimeout(function () {
      if (!oneSignal) {
        console.warn('push init timeout');
        notifyInitFailed();
      }
    }, 12000);
    window.OneSignalDeferred = window.OneSignalDeferred || [];
    window.OneSignalDeferred.push(function (OneSignal) {
      try {
        var swDir = new URL('./push/onesignal/', document.baseURI).pathname;
        var initPromise = OneSignal.init({
          appId: String(cfg.ONESIGNAL_APP_ID).trim(),
          // OneSignal dashboard còn cấu hình path cũ /checklive/push/onesignal/ (404 trên tên miền gốc).
          // serviceWorkerOverrideForTypical bắt buộc SDK dùng đúng path/scope /push/onesignal/ của web này.
          serviceWorkerOverrideForTypical: true,
          path: swDir,
          serviceWorkerPath: 'OneSignalSDKWorker.js',
          serviceWorkerParam: { scope: swDir },
          allowLocalhostAsSecureOrigin: true,
          welcomeNotification: {
            disable: false,
            title: 'CheckLive — đã bật thông báo',
            message: 'Bạn sẽ nhận thông báo khi nick theo dõi đổi LIVE / DIE.',
          },
        });
        Promise.resolve(initPromise).then(function () {
          clearTimeout(watchdog);
          notifyFailed = false;
          oneSignal = OneSignal;
          syncOneSignalUid();
          try {
            if (OneSignal.Notifications && OneSignal.Notifications.addEventListener) OneSignal.Notifications.addEventListener('permissionChange', syncNotifyUi);
            if (OneSignal.User && OneSignal.User.PushSubscription && OneSignal.User.PushSubscription.addEventListener) OneSignal.User.PushSubscription.addEventListener('change', syncNotifyUi);
          } catch (e) { /* ignore */ }
          syncNotifyUi();
        }).catch(function (err) {
          clearTimeout(watchdog);
          console.warn('push init error', err);
          notifyInitFailed();
        });
      } catch (err) {
        clearTimeout(watchdog);
        console.warn('push init exception', err);
        notifyInitFailed();
      }
    });
    syncNotifyUi();
  }
  function toggleNotify() {
    if (notifyBusy) return;
    if (!notifySupported()) {
      toast('warn', '🔕', 'Thiết bị chưa hỗ trợ thông báo ứng dụng', 'Hãy dùng Telegram để nhận cảnh báo khi nick đổi trạng thái.');
      syncNotifyUi();
      return;
    }
    if (notifyFailed) {
      toast('warn', '🔔', 'Chưa kết nối được dịch vụ thông báo', 'Hãy tải lại trang hoặc dùng Telegram để nhận cảnh báo.');
      syncNotifyUi();
      return;
    }
    if (!oneSignal) {
      toast('warn', '🔔', 'Đang chuẩn bị thông báo…', 'Thử bấm lại sau 1–2 giây.');
      syncNotifyUi();
      return;
    }
    var st = notifyState();
    if (notifyIosNeedsInstall()) {
      toast('warn', '📲', 'Hãy cài ứng dụng trước', 'Trên iPhone / iPad, cài ứng dụng vào Màn hình chính rồi mở từ biểu tượng CheckLive để bật thông báo.');
      syncNotifyUi();
      return;
    }
    var ps = null;
    try { ps = oneSignal.User && oneSignal.User.PushSubscription ? oneSignal.User.PushSubscription : null; } catch (e) { ps = null; }
    if (st.enabled) {
      setNotifyBusy(true);
      Promise.resolve().then(function () {
        if (ps && typeof ps.optOut === 'function') return ps.optOut();
        return null;
      }).then(function () {
        notifyBusy = false;
        toast('warn', '🔕', 'Đã tắt thông báo trên thiết bị này', 'Bạn có thể bật lại bất cứ lúc nào trong Cài đặt thông báo.');
        syncNotifyUi();
      }).catch(function () {
        notifyBusy = false;
        toast('warn', '🔔', 'Chưa tắt được thông báo', 'Vui lòng thử lại.');
        syncNotifyUi();
      });
      return;
    }
    if (st.perm === 'denied') {
      syncNotifyUi();
      toast('warn', '🔕', 'Thông báo đang bị chặn', 'Mở phần cài đặt của trình duyệt cho trang này, cho phép Thông báo rồi thử lại.');
      return;
    }
    setNotifyBusy(true);
    var ask = st.granted ? Promise.resolve(true) : Promise.resolve(oneSignal.Notifications.requestPermission());
    ask.then(function (ok) {
      var st2 = notifyState();
      if (!(ok || st2.granted)) return { granted: false };
      // Gắn thiết bị với đúng UID Telegram trước khi bật nhận thông báo
      return Promise.resolve(syncOneSignalUid()).then(function () {
        var psNow = null;
        try { psNow = oneSignal && oneSignal.User && oneSignal.User.PushSubscription ? oneSignal.User.PushSubscription : null; } catch (e) { psNow = null; }
        if (psNow && typeof psNow.optIn === 'function') return Promise.resolve(psNow.optIn()).then(function () { return { granted: true }; });
        if (ps && typeof ps.optIn === 'function') return Promise.resolve(ps.optIn()).then(function () { return { granted: true }; });
        return { granted: true };
      });
    }).then(function (res) {
      notifyBusy = false;
      if (res && res.granted) {
        syncOneSignalUid();
        showEnableTestNotification();
        toast('live', '🔔', 'Đã bật thông báo trên ứng dụng', 'Đã gửi 1 thông báo thử trên thiết bị để bạn kiểm tra.');
      } else {
        var st3 = notifyState();
        var denied = st3.perm === 'denied';
        toast('warn', '🔕', denied ? 'Thông báo đang bị chặn' : 'Chưa bật thông báo', denied
          ? 'Mở phần cài đặt của trình duyệt cho trang này, cho phép Thông báo rồi bật lại.'
          : 'Bạn có thể bật lại bất cứ lúc nào trong Cài đặt thông báo.');
      }
      syncNotifyUi();
    }).catch(function () {
      notifyBusy = false;
      toast('warn', '🔔', 'Không bật được thông báo', 'Vui lòng thử lại.');
      syncNotifyUi();
    });
  }

  /* ------------------------------------------------------------------ tip modal */
  function openTip(title, html) {
    var m = $('#tip-modal');
    if (!m) return;
    $('#tip-title').textContent = title;
    $('#tip-body').innerHTML = html;
    openModal('#tip-modal');
  }

  /* ------------------------------------------------------------------ deep link (?nick= / ?uid= / ?filter=) */
  function targetMatchesKey(t, key, isUid) {
    var k = String(key || '').trim();
    if (!k) return false;
    var kl = k.toLowerCase();
    if (isUid) return String(t.fb_uid || '') === k || String(t.handle || '').toLowerCase() === kl || (t.url || '').indexOf(k) !== -1;
    return t.url === k || String(t.handle || '').toLowerCase() === kl.replace(/^@/, '') ||
      String(t.fb_uid || '') === k || String(t.display_name || '').toLowerCase() === kl ||
      (t.url || '').toLowerCase() === kl || (t.url || '').toLowerCase().indexOf(kl) !== -1;
  }
  function applyDeepLink(scroll) {
    var params;
    try { params = new URLSearchParams(location.search); } catch (e) { return; }
    var f = params.get('filter');
    if (f && ['all', 'live', 'die', 'wait', 'paused'].indexOf(f) !== -1 && state.filter !== f) state.filter = f;
    var pf = String(params.get('platform') || '').toLowerCase();
    if (PLATFORMS[pf] && state.platformFilter !== pf) state.platformFilter = pf;
    var nick = params.get('nick') || params.get('url');
    var uid = params.get('uid');
    if (!nick && !uid) return;
    var key = nick || uid;
    var found = null;
    for (var i = 0; i < state.targets.length; i++) {
      if (targetMatchesKey(state.targets[i], key, !nick && !!uid)) { found = state.targets[i]; break; }
    }
    if (found) {
      var was = state.highlightUrl;
      state.highlightUrl = found.url;
      if (scroll !== false && was !== found.url) {
        setTimeout(function () {
          var el = document.querySelector('.card.is-highlight');
          if (el && el.scrollIntoView) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }, 140);
      }
      if (state.filter !== 'all' && !matchesFilter(found, state.filter)) state.filter = 'all';
    } else if (state.loaded && scroll !== false && state.deepLinkWanted !== key + '|' + state.targets.length) {
      state.deepLinkWanted = key + '|' + state.targets.length;
      toast('warn', '🔎', 'Không tìm thấy nick trong danh sách', 'Có thể nick đã bị xoá khỏi danh sách theo dõi.');
    }
  }

  function logoutOtherDevices() {
    if (!isLoggedIn()) return;
    webCall({ op: 'logout_all' }).then(function (res) {
      if (res && res.error === 'auth') { authExpired(); return; }
      if (!res || res.ok !== true) {
        toast('warn', '⚠️', 'Chưa đăng xuất được thiết bị khác', 'Kiểm tra kết nối mạng và thử lại.');
        return;
      }
      var n = Number(res.revoked) || 0;
      toast('live', '🛡️', 'Đã đăng xuất thiết bị khác', n > 0 ? (n + ' phiên khác đã bị đăng xuất. Thiết bị này vẫn đăng nhập.') : 'Không có phiên nào khác đang đăng nhập.');
    });
  }
  function bulkPause(resume) {
    if (!isLoggedIn()) return;
    if (!state.targets.length) { toast('warn', '📭', 'Chưa có nick nào', 'Hãy thêm link theo dõi trước.'); return; }
    var action = resume ? 'resume_all' : 'pause_all';
    if (resume) {
      tryAction(action, '', {}, { tone: 'live', ico: '▶️', title: 'Đã theo dõi tiếp tất cả', text: 'Tất cả nick trong danh sách đã được theo dõi tiếp.' });
    } else {
      tryAction(action, '', {}, { tone: 'warn', ico: '⏸', title: 'Đã tạm dừng tất cả', text: 'Tất cả nick trong danh sách đang tạm dừng theo dõi.' });
    }
  }
  function exportCsv() {
    var rows = state.targets || [];
    if (!rows.length) { toast('warn', '📭', 'Chưa có nick để xuất', 'Danh sách đang trống.'); return; }
    var cell = function (v) { return '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"'; };
    var header = ['Tên hiển thị', 'Nền tảng', 'UID', 'Link', 'Trạng thái', 'Tạm dừng', 'Ghi chú', 'Kiểm tra gần nhất', 'Đổi trạng thái gần nhất'];
    var lines = [header.map(cell).join(',')];
    rows.forEach(function (t) {
      var pf = (t.platform && PLATFORMS[t.platform]) ? PLATFORMS[t.platform].label : 'Facebook';
      lines.push([
        displayName(t), pf, uidOf(t), t.url, viewOf(t).label, t.paused ? 'Có' : 'Không', t.note || '',
        t.last_checked_at ? fmtAbs(t.last_checked_at) : '', t.last_changed_at ? fmtAbs(t.last_changed_at) : ''
      ].map(cell).join(','));
    });
    try {
      var blob = new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url;
      a.download = 'checklive-nick-' + new Date().toISOString().slice(0, 10) + '.csv';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(function () { URL.revokeObjectURL(url); }, 1200);
      toast('live', '⬇️', 'Đã xuất CSV', rows.length + ' nick đã được xuất ra tệp.');
    } catch (e) {
      toast('warn', '⚠️', 'Không xuất được CSV', 'Trình duyệt không hỗ trợ tải tệp.');
    }
  }

  /* ------------------------------------------------------------------ góp ý / báo lỗi trạng thái */
  function setSupportHint(id, message) {
    var el = $(id);
    if (!el) return;
    el.hidden = !message;
    el.textContent = message || '';
  }
  function supportPlatformLabel(t) {
    var pf = String((t && t.platform) || 'facebook').toLowerCase();
    return pf === 'instagram' ? 'Instagram' : (pf === 'tiktok' ? 'TikTok' : 'Facebook');
  }
  function supportTargetUid(t) {
    if (!t) return '';
    var u = uidOf(t);
    if (u) return u;
    return t.handle ? ('@' + String(t.handle)) : '';
  }
  function updateSupportTargetPreview() {
    var sel = $('#error-target');
    var info = $('#error-target-info');
    if (!info) return;
    var t = sel ? findTarget(String(sel.value || '')) : null;
    if (!t) { info.hidden = true; info.textContent = ''; return; }
    info.hidden = false;
    info.textContent = 'Đang chọn: ' + displayName(t) + (t.label ? (' 🏷 ' + t.label) : '') + ' · ' + supportPlatformLabel(t) + ' · 🆔 ' + (supportTargetUid(t) || 'chưa có UID') + ' · 🔗 ' + t.url;
  }
  function populateSupportTargets(selectedUrl) {
    var sel = $('#error-target');
    if (!sel) return;
    var rows = state.targets || [];
    var html = '<option value="">— Không chọn nick cụ thể —</option>' + rows.map(function (t) {
      var uidTxt = supportTargetUid(t) || 'chưa có UID';
      return '<option value="' + esc(t.url) + '">' + esc('[' + supportPlatformLabel(t) + '] ' + displayName(t) + (t.label ? (' 🏷 ' + t.label) : '') + ' · 🆔 ' + uidTxt) + '</option>';
    }).join('');
    sel.innerHTML = html;
    if (selectedUrl && rows.some(function (t) { return t.url === selectedUrl; })) sel.value = selectedUrl;
    updateSupportTargetPreview();
  }
  function openSupportModal(opts) {
    opts = opts || {};
    populateSupportTargets(opts.url || '');
    updateSupportTargetPreview();
    setSupportHint('#feedback-hint', '');
    setSupportHint('#error-hint', '');
    if (opts.kind === 'error') {
      var em = $('#error-message');
      if (em) setTimeout(function () { try { em.focus(); } catch (e) { /* ignore */ } }, 90);
    }
    openModal('#support-modal');
  }
  function submitUserFeedback(kind) {
    if (!isLoggedIn()) { authExpired(); return; }
    var msgEl = kind === 'error' ? $('#error-message') : $('#feedback-message');
    var hintId = kind === 'error' ? '#error-hint' : '#feedback-hint';
    var btnId = kind === 'error' ? '#error-submit' : '#feedback-submit';
    var message = msgEl ? String(msgEl.value || '').trim() : '';
    var targetEl = kind === 'error' ? $('#error-target') : null;
    var targetUrl = targetEl ? String(targetEl.value || '') : '';
    if (message.length < 3) {
      setSupportHint(hintId, kind === 'error' ? 'Hãy mô tả lỗi ít nhất 3 ký tự.' : 'Hãy nhập nội dung góp ý ít nhất 3 ký tự.');
      if (msgEl) msgEl.focus();
      return;
    }
    if (message.length > 1500) message = message.slice(0, 1500);
    var btn = $(btnId);
    if (btn) { btn.disabled = true; btn.textContent = '⏳ Đang gửi…'; }
    setSupportHint(hintId, '');
    webCall({ op: 'feedback_submit', feedback_kind: kind, feedback_url: targetUrl, feedback_message: message }).then(function (res) {
      if (btn) { btn.disabled = false; btn.textContent = kind === 'error' ? '⚠️ Gửi báo lỗi' : '📨 Gửi góp ý'; }
      if (res && res.error === 'auth') { authExpired(); return; }
      if (res && res.error === 'locked') { closeModal('#support-modal'); showLocked(res); return; }
      if (res && res.error === 'payment_required') { closeModal('#support-modal'); showPaywall(res); return; }
      if (!res || res.ok !== true) {
        var emsg = (res && res.message) ? String(res.message) : 'Chưa gửi được — vui lòng kiểm tra kết nối mạng và thử lại.';
        setSupportHint(hintId, emsg);
        toast('warn', '⚠️', kind === 'error' ? 'Chưa gửi được báo lỗi' : 'Chưa gửi được góp ý', emsg);
        return;
      }
      if (msgEl) msgEl.value = '';
      if (kind === 'error' && targetEl) { targetEl.value = ''; updateSupportTargetPreview(); }
      setSupportHint(hintId, '✅ ' + (kind === 'error' ? 'Đã gửi báo lỗi trạng thái tới quản trị viên. Cảm ơn bạn!' : 'Đã gửi góp ý tới quản trị viên. Cảm ơn bạn!'));
      toast('live', kind === 'error' ? '⚠️' : '📨', kind === 'error' ? 'Đã gửi báo lỗi trạng thái' : 'Đã gửi góp ý', 'Quản trị viên sẽ kiểm tra và phản hồi sớm.');
      setTimeout(function () { closeModal('#support-modal'); }, 900);
    });
  }

  /* ------------------------------------------------------------------ báo cáo chuyển trạng thái LIVE ↔ DIE */
  function openReport() {
    if (!isLoggedIn()) { authExpired(); return; }
    var body = $('#report-body');
    if (body) body.innerHTML = '<p class="form-hint">Đang tải báo cáo…</p>';
    openModal('#report-modal');
    webCall({ op: 'report' }).then(function (res) {
      if (res && res.error === 'auth') { closeModal('#report-modal'); authExpired(); return; }
      if (res && res.error === 'locked') { closeModal('#report-modal'); showLocked(res); return; }
      if (res && res.error === 'payment_required') { closeModal('#report-modal'); showPaywall(res); return; }
      if (!res || res.ok !== true) {
        if (body) body.innerHTML = '<p class="form-hint">Chưa tải được báo cáo. Vui lòng thử lại.</p>';
        return;
      }
      renderReport(res);
    });
  }
  function renderReport(rep) {
    var body = $('#report-body');
    if (!body) return;
    var events = Array.isArray(rep.events) ? rep.events.filter(function (e) {
      var s = String(e.status || '').toLowerCase(), p = String(e.prev_status || '').toLowerCase();
      return (s === 'live' || s === 'die') && (p === 'live' || p === 'die') && s !== p;
    }) : [];
    var targets = Array.isArray(rep.targets) ? rep.targets : [];
    var total = Number(rep.total != null ? rep.total : events.length) || 0;
    var l2d = Number(rep.live_to_die || 0) || 0;
    var d2l = Number(rep.die_to_live || 0) || 0;
    var html = '<div class="report-summary">' +
      '<div class="admin-stat"><small>Tổng lần chuyển trạng thái</small><strong>' + esc(String(total)) + '</strong></div>' +
      '<div class="admin-stat"><small>🔴 LIVE → DIE</small><strong>' + esc(String(l2d)) + '</strong></div>' +
      '<div class="admin-stat"><small>🟢 DIE → LIVE</small><strong>' + esc(String(d2l)) + '</strong></div>' +
      '<div class="admin-stat"><small>Nick có chuyển trạng thái</small><strong>' + esc(String(Number(rep.target_count || 0))) + '</strong></div>' +
      '</div>' +
      '<p class="form-hint">Chỉ tính các lần trạng thái thực sự đổi giữa LIVE và DIE — không tính nick đang chờ, chưa rõ hay lỗi kiểm tra.</p>';
    if (!events.length && !targets.length) {
      html += '<p class="form-hint">Chưa có lần chuyển LIVE ↔ DIE nào được ghi nhận. Báo cáo sẽ bắt đầu từ lần đổi trạng thái tiếp theo.</p>';
      body.innerHTML = html;
      return;
    }
    if (targets.length) {
      html += '<h4 class="report-h">📍 Theo từng nick</h4><div class="admin-table-wrap"><table class="admin-table"><thead><tr><th>Nick</th><th>Nhãn</th><th>Nền tảng</th><th>LIVE → DIE</th><th>DIE → LIVE</th><th>Tổng</th><th>Gần nhất</th></tr></thead><tbody>' +
        targets.map(function (x) {
          var pf = String(x.platform || 'facebook').toLowerCase();
          var pfLabel = pf === 'instagram' ? 'Instagram' : (pf === 'tiktok' ? 'TikTok' : 'Facebook');
          return '<tr><td>' + esc(String(x.name || x.handle || x.url || '')) + '</td><td>' + esc(String(x.label || '—')) + '</td><td>' + esc(pfLabel) + '</td><td>' + esc(String(Number(x.live_to_die || 0))) + '</td><td>' + esc(String(Number(x.die_to_live || 0))) + '</td><td>' + esc(String(Number(x.total || 0))) + '</td><td>' + esc(x.last_changed_at ? fmtAbs(x.last_changed_at) : '—') + '</td></tr>';
        }).join('') + '</tbody></table></div>';
    }
    if (events.length) {
      html += '<h4 class="report-h">🕒 Các lần chuyển trạng thái gần đây</h4><ul class="report-list">' +
        events.slice(0, 60).map(function (e) {
          var st = String(e.status || '').toLowerCase();
          var prev = String(e.prev_status || '').toLowerCase();
          var nm = String(e.name || e.url || '').trim() + (e.label ? (' · 🏷 ' + e.label) : '');
          return '<li class="report-item"><span><strong>' + esc(nm) + '</strong> — ' + (prev === 'live' ? '🟢 LIVE' : '🔴 DIE') + ' → ' + (st === 'live' ? '🟢 LIVE' : '🔴 DIE') + '</span><small>' + esc(fmtAbs(e.changed_at)) + '</small></li>';
        }).join('') + '</ul>';
    }
    body.innerHTML = html;
  }

  /* ------------------------------------------------------------------ quản trị: doanh thu + trạng thái dịch vụ */
  function renderAdminStats(d) {
    var body = $('#admin-body');
    if (!body) return;
    var rev = (d && d.revenue) || {};
    var st = (d && d.status) || {};
    var html = '<div class="admin-grid">' +
      '<div class="admin-stat"><small>Doanh thu hôm nay</small><strong>' + esc(fmtVnd(rev.today || 0)) + '</strong></div>' +
      '<div class="admin-stat"><small>Doanh thu tháng này</small><strong>' + esc(fmtVnd(rev.month || 0)) + '</strong></div>' +
      '<div class="admin-stat"><small>Tổng doanh thu</small><strong>' + esc(fmtVnd(rev.total || 0)) + '</strong></div>' +
      '<div class="admin-stat"><small>Đơn đã thanh toán</small><strong>' + esc(String(rev.orders_total || 0)) + '</strong><small>Hôm nay: ' + esc(String(rev.orders_today || 0)) + ' · Tháng: ' + esc(String(rev.orders_month || 0)) + '</small></div>' +
      '</div>';
    html += '<div class="admin-section"><h4>📡 Trạng thái dịch vụ</h4><div class="admin-grid">' +
      '<div class="admin-stat"><small>Nick đang theo dõi</small><strong>' + esc(String(st.targets_total || 0)) + '</strong><small>Live ' + esc(String(st.targets_live || 0)) + ' · Die ' + esc(String(st.targets_die || 0)) + ' · Chờ ' + esc(String(st.targets_pending || 0)) + ' · Tạm dừng ' + esc(String(st.targets_paused || 0)) + '</small></div>' +
      '<div class="admin-stat"><small>Nick lỗi quét</small><strong>' + esc(String(st.targets_error || 0)) + '</strong><small>Kiểm tra lại nick lỗi / cookie Facebook</small></div>' +
      '<div class="admin-stat"><small>Thành viên</small><strong>' + esc(String(st.members_total || 0)) + '</strong><small>Gói còn hạn ' + esc(String(st.members_paid || 0)) + ' · Dùng thử ' + esc(String(st.members_trial || 0)) + '</small></div>' +
      (st.online_now !== undefined ? '<div class="admin-stat"><small>Khách đang dùng web</small><strong>' + esc(String(st.online_now || 0)) + '</strong><small>Hoạt động trong 2 phút gần nhất</small></div>' : '') +
      '<div class="admin-stat"><small>Tổng số dư ví</small><strong>' + esc(fmtVnd(st.wallet_total || 0)) + '</strong></div>' +
      '<div class="admin-stat"><small>Góp ý / báo lỗi mới</small><strong>' + esc(String(st.feedback_new || 0)) + '</strong><small>Tổng: ' + esc(String(st.feedback_total || 0)) + ' · Mã quà tặng đang bật: ' + esc(String(st.gift_codes_active || 0)) + '</small></div>' +
      '</div></div>';
    var users = Array.isArray(d && d.users) ? d.users : [];
    html += '<div class="admin-section"><h4>👥 Người dùng Telegram — tên, số UID, trạng thái dùng web và danh sách UID đang theo dõi</h4>';
    if (!users.length) {
      html += '<p class="form-hint">Chưa có tài khoản Telegram nào.</p>';
    } else {
      var accessText = { admin: '♾ Admin vĩnh viễn · miễn phí', paid: '✅ Gói còn hạn', trial: '🎁 Đang dùng thử', expired: '⏳ Hết hạn', locked: '🔒 Đã khoá' };
      html += users.map(function (u) {
        var list = Array.isArray(u.targets) ? u.targets : [];
        var tuid = String(u.telegram_uid || '').trim();
        var locked = !!u.locked;
        var head = '<div class="admin-user-head"><strong>' + esc(u.name || '(chưa có tên)') + '</strong>' +
          '<span class="meta-chip">🆔 Telegram: <b>' + esc(tuid) + '</b></span>' +
          (u.is_admin ? '<span class="meta-chip">👑 Admin</span>' : '') +
          (typeof u.online === 'boolean' ? (u.online ? '<span class="meta-chip">🟢 Đang dùng web</span>' : (u.last_seen_at ? '<span class="meta-chip">🕒 Vào web gần nhất: ' + esc(fmtAbs(u.last_seen_at)) + '</span>' : '<span class="meta-chip">⚪ Chưa vào web</span>')) : '') +
          '<span class="meta-chip">' + esc(accessText[u.is_admin ? 'admin' : u.access] || 'Chưa rõ') + '</span>' +
          ((!u.is_admin && u.paid_until) ? '<span class="meta-chip">📅 Hạn: ' + esc(fmtAbs(u.paid_until)) + '</span>' : '') +
          '<span class="meta-chip">📋 <b>' + esc(String(Number(u.target_count || 0))) + '</b> nick · <b>' + esc(String(Number(u.uid_count || 0))) + '</b> UID</span></div>';
        var controls = '';
        if (!u.is_admin && tuid) {
          controls = '<div class="admin-user-actions">' +
            '<input type="number" min="1" max="3650" value="30" class="admin-days-input" id="admin-days-' + esc(tuid) + '" aria-label="Số ngày gia hạn">' +
            '<button class="btn btn-primary" type="button" data-admin-action="extend" data-uid="' + esc(tuid) + '">➕ Gia hạn thêm ngày</button>' +
            (locked
              ? '<button class="btn" type="button" data-admin-action="unlock" data-uid="' + esc(tuid) + '">🔓 Mở khoá tài khoản</button>'
              : '<button class="btn btn-danger" type="button" data-admin-action="lock" data-uid="' + esc(tuid) + '">🔒 Khoá tài khoản</button>') +
            '</div>';
        }
        var body = '';
        if (list.length) {
          body = '<ul class="admin-user-targets">' + list.map(function (t) {
            var st = String(t.status || '').toLowerCase();
            var stLabel = st === 'live' ? '🟢 LIVE' : (st === 'die' ? '🔴 DIE' : '⏳ Đang chờ');
            if (t.paused) stLabel = '⏸ Tạm dừng';
            var uid = String(t.uid || '').trim();
            var handle = String(t.handle || '').trim();
            var pf = String(t.platform || 'facebook').toLowerCase();
            var pfLabel = pf === 'instagram' ? 'Instagram' : (pf === 'tiktok' ? 'TikTok' : 'Facebook');
            var nm = String(t.name || '').trim() || (handle ? ('@' + handle) : ('UID ' + uid));
            return '<li><span>' + esc(stLabel) + ' <strong>' + esc(nm) + '</strong>' +
              (uid ? ' · <span class="admin-uid">UID: ' + esc(uid) + '</span>' : '') +
              (handle && handle !== uid ? ' · @' + esc(handle) : '') +
              ' · ' + esc(pfLabel) + (t.label ? ' · 🏷 ' + esc(t.label) : '') + (t.is_verified ? ' ☑️' : '') + (t.note ? ' · 📝 ' + esc(t.note) : '') +
              ' <button class="link-btn admin-del-link" type="button" data-admin-action="delete_target" data-uid="' + esc(tuid) + '" data-url="' + esc(t.url || '') + '">🗑 Xóa link</button>' +
              '</span></li>';
          }).join('') + '</ul>';
        } else {
          body = '<p class="form-hint">Chưa theo dõi nick nào.</p>';
        }
        return '<div class="admin-user">' + head + controls + body + '</div>';
      }).join('');
      // Chọn nhiều UID khách đã từng sử dụng để gửi thông báo (không gồm admin — tránh gửi kèm ngoài ý muốn)
      var selectUsers = users.filter(function (u) { return !!String(u.telegram_uid || '').trim() && !u.is_admin; });
      html += '<div class="admin-broadcast-pick"><span class="form-hint">Chọn nhanh UID khách đã từng sử dụng (không gồm UID admin):</span>' +
        '<div class="admin-broadcast-list">' + selectUsers.map(function (u) {
          var tu = String(u.telegram_uid || '').trim();
          return '<label class="check-row"><input type="checkbox" class="admin-broadcast-uid" value="' + esc(tu) + '" autocomplete="off"><span>' + esc(u.name || '(chưa có tên)') + ' · <b>' + esc(tu) + '</b></span></label>';
        }).join('') + '</div>' +
        '<div class="form-actions"><button class="btn" type="button" id="admin-broadcast-all">✅ Chọn tất cả UID</button>' +
        '<button class="btn" type="button" id="admin-broadcast-none">⬜ Bỏ chọn</button></div></div>';
    }
    html += '</div>';
    // Gửi thông báo Telegram hàng loạt
    html += '<div class="admin-section admin-broadcast"><h4>📣 Gửi thông báo Telegram cho nhiều UID</h4>' +
      '<label class="field"><span>UID Telegram (dán nhiều UID cách nhau dấu phẩy, khoảng trắng hoặc xuống dòng — tối đa 500 UID)</span>' +
      '<textarea id="admin-broadcast-uids" rows="2" maxlength="12000" spellcheck="false" autocomplete="off" placeholder="Ví dụ: 5605127948, 1234567890"></textarea></label>' +
      '<label class="field"><span>Nội dung thông báo (hỗ trợ Markdown: **đậm**, `mã`, [chữ](link), ~~gạch~~ — chữ dài tự chia thành nhiều tin)</span>' +
      '<textarea id="admin-broadcast-msg" rows="6" maxlength="12000" placeholder="Nhập nội dung cần gửi tới Telegram của khách…"></textarea></label>' +
      '<label class="field"><span>Chọn ảnh từ máy / điện thoại (không bắt buộc — tối đa 10 ảnh, mỗi ảnh ≤ 5MB; ảnh chỉ được gửi khi bấm Gửi thông báo)</span>' +
      '<input id="admin-broadcast-photo-file" type="file" accept="image/png,image/jpeg,image/webp,image/gif" multiple></label>' +
      '<div id="admin-broadcast-photo-preview" class="broadcast-photo-preview" hidden></div>' +
      '<label class="field"><span>Hoặc dán link ảnh công khai (nếu không chọn ảnh từ máy)</span>' +
      '<input id="admin-broadcast-photo" type="url" maxlength="500" placeholder="Ví dụ: https://checklive.online/og-pr.png" autocomplete="off" spellcheck="false"></label>' +
      '<p class="form-hint">Tin chỉ được gửi qua bot Telegram tới đúng các UID đã chọn/dán (không tự gửi kèm admin) — mục này chỉ gửi Telegram, không gửi thông báo ứng dụng. Nội dung hỗ trợ Markdown (**đậm**, `mã`, [chữ](https://...), ~~gạch~~). Chữ dài được tự chia thành nhiều tin (khoảng 2.800 ký tự mỗi tin). Tin nhắn chữ luôn được gửi trước, sau đó mới gửi ảnh (hoặc album tối đa 10 ảnh) để tin nhắn nằm phía trên ảnh. UID sai định dạng sẽ được báo lại; UID chưa từng bấm Start bot sẽ không nhận được.</p>' +
      '<div class="form-actions"><button class="btn btn-primary" type="button" data-admin-action="broadcast">📨 Gửi thông báo Telegram</button></div>' +
      '<p class="form-hint" id="admin-broadcast-result" hidden></p></div>';
    // Gửi thông báo ứng dụng (OneSignal) — tách riêng khỏi Telegram; không gồm UID admin trong danh sách chọn nhanh
    var appPick = users.filter(function (u) { return !!String(u.telegram_uid || '').trim() && !u.is_admin; });
    html += '<div class="admin-section admin-app-push"><h4>🔔 Gửi thông báo ứng dụng (OneSignal)</h4>' +
      '<p class="form-hint">Mục này chỉ gửi thông báo ứng dụng tới thiết bị đã bật thông báo trên CheckLive — không gửi qua Telegram. Thiết bị phải đăng nhập đúng UID Telegram và đã bấm “🔔 Nhận thông báo trên ứng dụng”.</p>' +
      '<div class="admin-broadcast-pick"><span class="form-hint"><b>UID đã đăng ký nhận thông báo trên OneSignal</b> (theo external_id — chỉ các UID này mới có thiết bị nhận):</span>' +
      '<div class="form-actions"><button class="btn" type="button" data-admin-action="app-subs-refresh">🔄 Tải lại danh sách</button></div>' +
      '<div id="admin-app-subs"><p class="form-hint">Đang tải danh sách UID đã đăng ký thông báo…</p></div></div>' +
      '<label class="field"><span>UID Telegram nhận thông báo ứng dụng (dán nhiều UID cách nhau dấu phẩy, khoảng trắng hoặc xuống dòng — tối đa 500 UID)</span>' +
      '<textarea id="admin-app-uids" rows="2" maxlength="12000" spellcheck="false" autocomplete="off" placeholder="Ví dụ: 5605127948, 1234567890"></textarea></label>' +
      (appPick.length ? '<div class="admin-broadcast-pick"><span class="form-hint">Chọn nhanh UID khách đã từng sử dụng (không gồm UID admin):</span>' +
        '<div class="admin-broadcast-list">' + appPick.map(function (u) {
          var au = String(u.telegram_uid || '').trim();
          return '<label class="check-row"><input type="checkbox" class="admin-app-uid" value="' + esc(au) + '" autocomplete="off"><span>' + esc(u.name || '(chưa có tên)') + ' · <b>' + esc(au) + '</b></span></label>';
        }).join('') + '</div>' +
        '<div class="form-actions"><button class="btn" type="button" id="admin-app-all">✅ Chọn tất cả UID</button>' +
        '<button class="btn" type="button" id="admin-app-none">⬜ Bỏ chọn</button></div></div>' : '') +
      '<label class="field"><span>Tiêu đề thông báo (không bắt buộc — mặc định “📣 CheckLive — Thông báo”)</span>' +
      '<input id="admin-app-title" type="text" maxlength="100" placeholder="📣 CheckLive — Thông báo" autocomplete="off"></label>' +
      '<label class="field"><span>Nội dung thông báo ứng dụng (rút gọn còn khoảng 230 ký tự đầu)</span>' +
      '<textarea id="admin-app-msg" rows="4" maxlength="4000" placeholder="Nhập nội dung hiển thị trên thiết bị…"></textarea></label>' +
      '<label class="field"><span>Link ảnh công khai (không bắt buộc — chỉ nhận link http(s) công khai, không dùng ảnh tải lên Telegram)</span>' +
      '<input id="admin-app-photo" type="url" maxlength="500" placeholder="Ví dụ: https://checklive.online/og-pr.png" autocomplete="off" spellcheck="false"></label>' +
      '<p class="form-hint">Thông báo chỉ được gửi trực tiếp qua OneSignal tới các thiết bị đã bật thông báo ứng dụng của đúng các UID đã chọn/dán (không tự gửi kèm admin). Nếu UID chưa bật thông báo, OneSignal báo chưa có thiết bị nhận. Nút “Gửi thử thông báo ứng dụng” chỉ gửi tới UID admin để kiểm tra thiết bị.</p>' +
      '<div class="form-actions"><button class="btn btn-primary" type="button" data-admin-action="app-broadcast">🔔 Gửi thông báo ứng dụng</button>' +
      '<button class="btn" type="button" data-admin-action="app-test">🔔 Gửi thử thông báo ứng dụng</button></div>' +
      '<p class="form-hint" id="admin-app-result" hidden></p></div>';
    var daily = Array.isArray(d && d.daily) ? d.daily : [];
    if (daily.length) {
      html += '<div class="admin-section"><h4>📈 Doanh thu 14 ngày gần nhất</h4><div class="admin-table-wrap"><table class="admin-table"><thead><tr><th>Ngày</th><th>Doanh thu</th><th>Đơn</th></tr></thead><tbody>' +
        daily.map(function (x) { return '<tr><td>' + esc(x.day || x.date || '') + '</td><td>' + esc(fmtVnd(x.amount || 0)) + '</td><td>' + esc(String(x.orders || 0)) + '</td></tr>'; }).join('') +
        '</tbody></table></div></div>';
    }
    var recent = Array.isArray(d && d.recent) ? d.recent : [];
    html += '<div class="admin-section"><h4>🧾 Đơn gần đây</h4>' + (recent.length
      ? '<div class="admin-table-wrap"><table class="admin-table"><thead><tr><th>Thời gian</th><th>Mã</th><th>UID</th><th>Số tiền</th><th>Ngày</th><th>Mã GT</th></tr></thead><tbody>' +
        recent.map(function (o) {
          return '<tr><td>' + esc(fmtAbs(o.paid_at)) + '</td><td>' + esc(o.code || '') + '</td><td>' + esc(o.uid || '') + '</td><td>' + esc(fmtVnd(o.amount || 0)) + '</td><td>' + esc(String(o.days || '')) + '</td><td>' + esc(o.referral_code || '—') + '</td></tr>';
        }).join('') + '</tbody></table></div>'
      : '<p class="form-hint">Chưa có giao dịch nào.</p>') + '</div>';
    var refs = Array.isArray(d && d.top_refs) ? d.top_refs : [];
    if (refs.length) {
      html += '<div class="admin-section"><h4>👥 Top người giới thiệu</h4><div class="admin-table-wrap"><table class="admin-table"><thead><tr><th>UID</th><th>Hoa hồng</th><th>Lượt</th><th>Người giới thiệu</th></tr></thead><tbody>' +
        refs.map(function (r) { return '<tr><td>' + esc(r.uid || '') + '</td><td>' + esc(fmtVnd(r.reward || 0)) + '</td><td>' + esc(String(r.tx_count || 0)) + '</td><td>' + esc(String(r.referred_count || 0)) + '</td></tr>'; }).join('') +
        '</tbody></table></div></div>';
    }
    var errs = Array.isArray(st.recent_errors) ? st.recent_errors : [];
    if (errs.length) {
      html += '<div class="admin-section"><h4>⚠️ Cảnh báo lỗi gần đây</h4><div class="admin-table-wrap"><table class="admin-table"><thead><tr><th>Nick</th><th>Lỗi</th><th>Lúc</th></tr></thead><tbody>' +
        errs.map(function (e) { return '<tr><td>' + esc(e.display_name || e.url || '') + '</td><td>' + esc(e.last_detail || '') + '</td><td>' + esc(fmtAbs(e.checked_at)) + '</td></tr>'; }).join('') +
        '</tbody></table></div></div>';
    }
    html += '<div id="admin-gifts-section" class="admin-section"></div>';
    html += '<div id="admin-feedback-section" class="admin-section"></div>';
    body.innerHTML = html;
    renderBroadcastPhotoPreview();
    var exp = $('#admin-export'); if (exp) exp.disabled = false;
  }
  function giftLabelText(g) {
    var val = Number(g && g.value || 0);
    return (g && g.discount_type === 'percent') ? ('Giảm ' + val + '%') : ('Giảm ' + fmtVnd(val));
  }
  function giftPromoText(g) {
    var code = String(g && g.code || '').toUpperCase();
    var val = Number(g && g.value || 0);
    var disc = (g && g.discount_type === 'percent') ? (val + '%') : fmtVnd(val);
    var lines = [];
    lines.push('🎁 CheckLive — Mã quà tặng ' + code);
    lines.push('Giảm ngay ' + disc + ' khi thanh toán VietQR trên CheckLive.');
    if (g && g.note) lines.push('📝 ' + String(g.note));
    if (g && g.expires_at) lines.push('⏳ Hạn dùng: ' + fmtAbs(g.expires_at));
    if (g && g.max_uses != null) lines.push('🔢 Số lượt có hạn — nhanh tay dùng ngay!');
    lines.push('👉 Nhập mã ở mục “Mã quà tặng” trong cửa sổ Thanh toán / Gia hạn.');
    lines.push('🌐 https://checklive.online/');
    return lines.join('\n');
  }
  function giftBannerText(g) {
    var code = String(g && g.code || '').toUpperCase();
    var val = Number(g && g.value || 0);
    var disc = (g && g.discount_type === 'percent') ? (val + '%') : fmtVnd(val);
    var txt = '🎁 Mã quà tặng ' + code + ': giảm ' + disc + ' khi thanh toán VietQR';
    if (g && g.expires_at) txt += ' · hạn ' + fmtAbs(g.expires_at);
    if (g && g.note) txt += ' · ' + String(g.note);
    txt += ' — nhập mã ngay trong cửa sổ Thanh toán / Gia hạn!';
    return txt.slice(0, 300);
  }
  function adminGiftBannerAction(code, enabled, text) {
    if (!isLoggedIn()) { authExpired(); return; }
    webCall({ op: 'admin_gift_banner', gift_code: code, gift_active: enabled ? '1' : '0', gift_note: text || '' }).then(function (res) {
      if (res && res.error === 'auth') { authExpired(); return; }
      if (!res || res.ok !== true) {
        toast('warn', '⚠️', 'Chưa cập nhật banner web', adminActionError(res));
        return;
      }
      toast('live', '📢', enabled ? ('Đã bật banner mã ' + code + ' trên web') : ('Đã tắt banner mã ' + code), enabled ? 'Khách đăng nhập sẽ thấy banner ở đầu trang và trong cửa sổ thanh toán.' : '');
      reloadAdminData();
      loadPromoBanner();
    });
  }
  function renderAdminExtras() {
    var gh = $('#admin-gifts-section');
    if (gh) {
      var gifts = state.adminGifts;
      var ghtml = '<h4>🎁 Mã quà tặng giảm giá</h4>';
      if (gifts == null) {
        ghtml += '<p class="form-hint">Đang tải mã quà tặng…</p>';
      } else {
        ghtml += '<div class="admin-gift-form">' +
          '<label class="field"><span>Mã (để trống để tự tạo)</span><input id="admin-gift-code" type="text" maxlength="24" placeholder="Ví dụ: TET2027" autocomplete="off" autocapitalize="characters"></label>' +
          '<label class="field"><span>Loại giảm</span><select id="admin-gift-type"><option value="amount">Giảm số tiền (đ)</option><option value="percent">Giảm theo phần trăm (%)</option></select></label>' +
          '<label class="field"><span>Giá trị</span><input id="admin-gift-value" type="number" min="1" max="10000000" value="10000"></label>' +
          '<label class="field"><span>Số lượt tối đa (trống = không giới hạn)</span><input id="admin-gift-max" type="number" min="1" max="100000" placeholder="Không giới hạn"></label>' +
          '<label class="field"><span>Hết hạn (không bắt buộc)</span><input id="admin-gift-expires" type="datetime-local"></label>' +
          '<label class="field"><span>Ghi chú</span><input id="admin-gift-note" type="text" maxlength="300" placeholder="Ví dụ: Giảm giá dịp lễ"></label>' +
          '</div><div class="form-actions"><button class="btn btn-primary" type="button" data-admin-action="gift-create">➕ Tạo mã quà tặng</button></div>';
        if (!gifts.length) {
          ghtml += '<p class="form-hint">Chưa có mã quà tặng nào.</p>';
        } else {
          ghtml += '<div class="admin-table-wrap"><table class="admin-table"><thead><tr><th>Mã</th><th>Giảm</th><th>Đã dùng / tối đa</th><th>Hết hạn</th><th>Trạng thái</th><th>Ghi chú</th><th>Thao tác</th></tr></thead><tbody>' +
            gifts.map(function (g) {
              var code = String(g.code || '');
              var used = Number(g.used_count || 0), pending = Number(g.pending_count || 0);
              var maxU = g.max_uses == null ? '∞' : String(Number(g.max_uses));
              var st = g.expired ? '⏳ Hết hạn' : (g.active ? '✅ Đang bật' : '⏸ Đã tắt');
              if (g.banner_enabled) st += ' · 📢 Banner web';
              return '<tr><td><strong>' + esc(code) + '</strong></td><td>' + esc(giftLabelText(g)) + '</td><td>' + esc(String(used)) + ' / ' + esc(maxU) + (pending ? (' (+' + esc(String(pending)) + ' chờ)') : '') + '</td><td>' + esc(g.expires_at ? fmtAbs(g.expires_at) : 'Không') + '</td><td>' + esc(st) + '</td><td>' + esc(String(g.note || '')) + '</td><td>' +
                '<button class="link-btn" type="button" data-admin-action="gift-promo-copy" data-code="' + esc(code) + '" title="Sao chép tin nhắn quảng cáo mã để gửi khách">📋 Lấy tin nhắn</button> · ' +
                '<button class="link-btn" type="button" data-admin-action="gift-promo-tele" data-code="' + esc(code) + '" title="Điền tin nhắn vào mục Gửi thông báo Telegram bên dưới">📣 Gửi Telegram</button> · ' +
                '<button class="link-btn" type="button" data-admin-action="gift-banner" data-code="' + esc(code) + '" data-enabled="' + (g.banner_enabled ? '0' : '1') + '">' + (g.banner_enabled ? '🛑 Tắt banner web' : '📢 Bật banner web') + '</button> · ' +
                '<button class="link-btn" type="button" data-admin-action="gift-toggle" data-code="' + esc(code) + '" data-active="' + (g.active ? '1' : '0') + '">' + (g.active ? '⏸ Tắt' : '▶️ Bật') + '</button> · ' +
                '<button class="link-btn admin-del-link" type="button" data-admin-action="gift-delete" data-code="' + esc(code) + '">🗑 Xoá</button></td></tr>';
            }).join('') + '</tbody></table></div>';
        }
      }
      gh.innerHTML = ghtml;
    }
    var fh = $('#admin-feedback-section');
    if (fh) {
      var items = state.adminFeedback;
      var counts = state.adminFeedbackCounts || {};
      var fhtml = '<h4>📩 Góp ý &amp; báo lỗi từ người dùng</h4>';
      if (items == null) {
        fhtml += '<p class="form-hint">Đang tải góp ý / báo lỗi…</p>';
      } else {
        fhtml += '<p class="form-hint">Mới: <strong>' + esc(String(Number(counts.new || 0))) + '</strong> · Đã xem: ' + esc(String(Number(counts.read || 0))) + ' · Đã xử lý: ' + esc(String(Number(counts.resolved || 0))) + ' · Tổng: ' + esc(String(Number(counts.total != null ? counts.total : items.length))) + '</p>';
        if (!items.length) {
          fhtml += '<p class="form-hint">Chưa có góp ý hoặc báo lỗi nào.</p>';
        } else {
          fhtml += '<ul class="admin-feedback-list">' + items.map(function (f) {
            var kindLabel = f.kind === 'error' ? '⚠️ Báo lỗi trạng thái' : '📨 Góp ý';
            var stLabel = f.status === 'resolved' ? '☑️ Đã xử lý' : (f.status === 'read' ? '👁 Đã xem' : '🆕 Mới');
            var id = String(f.id);
            return '<li class="admin-feedback-item"><div class="admin-feedback-head"><strong>' + esc(kindLabel) + '</strong> · ' + esc(stLabel) +
              ' · 👤 ' + esc(String(f.sender_name || '(chưa có tên)')) + ' (UID ' + esc(String(f.uid || '')) + ') · <small>' + esc(fmtAbs(f.created_at)) + '</small></div>' +
              (f.url ? '<div class="form-hint">🔗 ' + esc(String(f.target_name || '')) + (f.target_uid ? (' · 🆔 ' + esc(String(f.target_uid))) : '') + ' — ' + esc(String(f.url)) + (f.target_status ? (' · trạng thái: ' + esc(String(f.target_status))) : '') + '</div>' : '') +
              '<div class="admin-feedback-msg">' + esc(String(f.message || '')) + '</div>' +
              (f.admin_note ? ('<div class="form-hint">📝 Ghi chú admin: ' + esc(String(f.admin_note)) + '</div>') : '') +
              '<div class="admin-feedback-actions">' +
                '<button class="link-btn" type="button" data-admin-action="feedback-status" data-id="' + esc(id) + '" data-status="read">👁 Đánh dấu đã xem</button> · ' +
                '<button class="link-btn" type="button" data-admin-action="feedback-status" data-id="' + esc(id) + '" data-status="resolved">☑️ Đã xử lý</button> · ' +
                '<button class="link-btn admin-del-link" type="button" data-admin-action="feedback-delete" data-id="' + esc(id) + '">🗑 Xoá</button>' +
              '</div></li>';
          }).join('') + '</ul>';
        }
      }
      fh.innerHTML = fhtml;
    }
  }
  function loadAdminStats() {
    webCall({ op: 'admin_stats' }).then(function (res) {
      if (res && res.error === 'auth') { closeModal('#ops-modal'); authExpired(); return; }
      if (res && res.error === 'payment_required') { closeModal('#ops-modal'); showPaywall(res); return; }
      if (!res || res.ok !== true) {
        var body = $('#admin-body');
        if (body) body.innerHTML = '<p class="form-hint">Không tải được báo cáo quản trị. Tài khoản này không có quyền quản trị hoặc kết nối lỗi.</p>';
        return;
      }
      state.adminStats = res;
      renderAdminStats(res);
      renderAdminExtras();
      loadAdminAppSubs();
      webCall({ op: 'admin_gift', action: 'list' }).then(function (g) {
        state.adminGifts = (g && g.ok === true && Array.isArray(g.gifts)) ? g.gifts : [];
        renderAdminExtras();
      });
      webCall({ op: 'admin_feedback', action: 'list' }).then(function (f) {
        state.adminFeedback = (f && f.ok === true && Array.isArray(f.items)) ? f.items : [];
        state.adminFeedbackCounts = (f && f.ok === true) ? (f.counts || {}) : {};
        renderAdminExtras();
      });
    });
  }
  function openAdmin() {
    if (!isLoggedIn()) { authExpired(); return; }
    var body = $('#admin-body');
    if (body) body.innerHTML = '<p class="form-hint">Đang tải báo cáo…</p>';
    var exp = $('#admin-export'); if (exp) exp.disabled = true;
    state.adminStats = null;
    state.adminGifts = null;
    state.adminFeedback = null;
    state.adminFeedbackCounts = null;
    state.broadcastPhotos = [];
    state.appSubs = null;
    state.appSubsLoading = false;
    state.appSubsError = '';
    openModal('#ops-modal');
    loadAdminStats();
  }
  function exportAdminCsv() {
    var d = state.adminStats;
    if (!d) { toast('warn', '📊', 'Chưa có dữ liệu', 'Bấm tải lại báo cáo trước khi xuất.'); return; }
    var recent = Array.isArray(d.recent) ? d.recent : [];
    var cell = function (v) { return '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"'; };
    var lines = [['Thời gian', 'Mã giao dịch', 'UID', 'Số tiền', 'Số ngày', 'Mã giới thiệu', 'Hoa hồng'].map(cell).join(',')];
    recent.forEach(function (o) {
      lines.push([fmtAbs(o.paid_at), o.code || '', o.uid || '', o.amount || 0, o.days || '', o.referral_code || '', o.referral_reward || 0].map(cell).join(','));
    });
    try {
      var blob = new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url;
      a.download = 'checklive-doanh-thu-' + new Date().toISOString().slice(0, 10) + '.csv';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(function () { URL.revokeObjectURL(url); }, 1200);
      toast('live', '⬇️', 'Đã xuất CSV doanh thu', recent.length + ' giao dịch gần đây đã được xuất.');
    } catch (e) {
      toast('warn', '⚠️', 'Không xuất được CSV', 'Trình duyệt không hỗ trợ tải tệp.');
    }
  }

  function adminActionError(res) {
    var e = res && res.error;
    if (e === 'admin' || e === 'admin_self') return e === 'admin_self' ? 'Không thể khoá tài khoản admin.' : 'Tài khoản này không có quyền quản trị.';
    if (e === 'uid') return 'UID Telegram không hợp lệ.';
    if (e === 'not_found') return 'Không tìm thấy dữ liệu cần thao tác (có thể vừa bị xoá).';
    if (e === 'message') return 'Chưa nhập nội dung thông báo.';
    if (e === 'no_bot') return 'Chưa cấu hình bot Telegram.';
    if (e === 'too_many') return 'Quá 500 UID trong một lần gửi — hãy chia thành nhiều lần.';
    if (e === 'url') return 'Link không hợp lệ.';
    if (e === 'photo_url') return (res && res.message) ? String(res.message) : 'Link ảnh phải là địa chỉ http:// hoặc https:// công khai.';
    if (e === 'telegram') return (res && res.message) ? String(res.message) : 'Telegram chưa nhận được tin — kiểm tra bot token và thử lại.';
    if (e === 'network') return 'Không kết nối được tới máy chủ gửi thông báo. Kiểm tra mạng rồi thử lại.';
    if (e === 'server') return (res && res.message) ? String(res.message) : 'Máy chủ gửi thông báo đang gặp lỗi — kiểm tra workflow gửi thông báo trong n8n.';
    if (e === 'action') return 'Thao tác chưa được hỗ trợ.';
    return (res && res.message) ? String(res.message) : 'Không thực hiện được. Kiểm tra kết nối và thử lại.';
  }
  function appPushError(res) {
    var e = res && res.error;
    if (e === 'admin') return 'Tài khoản này không có quyền quản trị.';
    if (e === 'no_onesignal') return (res && res.message) ? String(res.message) : 'Chưa cấu hình OneSignal trong CSDL (onesignal_app_id / onesignal_api_key).';
    if (e === 'onesignal') return (res && res.message) ? String(res.message) : 'OneSignal không nhận thông báo.';
    if (e === 'message') return 'Chưa nhập nội dung thông báo.';
    if (e === 'uid') return 'Chưa có UID nhận hợp lệ.';
    if (e === 'too_many') return 'Quá 500 UID trong một lần gửi — hãy chia thành nhiều lần.';
    if (e === 'no_workflow') return 'Workflow thông báo ứng dụng chưa Active trong n8n — import n8n/checklive-app-push.json, chọn credential Postgres, Save + Active.';
    if (e === 'network') return 'Không kết nối được máy chủ thông báo ứng dụng. Kiểm tra mạng rồi thử lại.';
    if (e === 'server') return (res && res.message) ? String(res.message) : 'Máy chủ thông báo ứng dụng đang gặp lỗi — kiểm tra workflow Thông báo ứng dụng trong n8n.';
    return (res && res.message) ? String(res.message) : 'Không gửi được thông báo ứng dụng.';
  }
  function reloadAdminData() {
    state.adminGifts = null;
    state.adminFeedback = null;
    state.adminFeedbackCounts = null;
    loadAdminStats();
    if (isLoggedIn() && !state.locked) fetchTargets({ silent: true });
  }
  function adminGiftAction(payload, okTitle, okText) {
    if (!isLoggedIn()) { authExpired(); return; }
    webCall(Object.assign({ op: 'admin_gift' }, payload)).then(function (res) {
      if (res && res.error === 'auth') { authExpired(); return; }
      if (!res || res.ok !== true) {
        toast('warn', '⚠️', 'Thao tác mã quà tặng chưa thành công', adminActionError(res));
        return;
      }
      toast('live', '🎁', okTitle || 'Đã cập nhật mã quà tặng', okText || '');
      reloadAdminData();
    });
  }
  function adminFeedbackAction(payload, msg) {
    if (!isLoggedIn()) { authExpired(); return; }
    webCall(Object.assign({ op: 'admin_feedback' }, payload)).then(function (res) {
      if (res && res.error === 'auth') { authExpired(); return; }
      if (!res || res.ok !== true) {
        toast('warn', '⚠️', 'Chưa cập nhật được góp ý', adminActionError(res));
        return;
      }
      toast('live', '📩', msg || 'Đã cập nhật góp ý', '');
      reloadAdminData();
    });
  }
  function adminUserAction(action, uid, days, url) {
    if (!isLoggedIn()) { authExpired(); return; }
    var payload = { op: 'admin_user_action', action: action, target_uid: uid || '', url: url || '', days: days || 30 };
    webCall(payload).then(function (res) {
      if (res && res.error === 'auth') { authExpired(); return; }
      if (!res || res.ok !== true) {
        toast('warn', '⚠️', 'Thao tác quản trị chưa thành công', adminActionError(res));
        return;
      }
      if (action === 'extend') toast('live', '➕', 'Đã gia hạn thủ công', 'UID ' + uid + ' được cộng thêm ' + String(res.days || days || 30) + ' ngày' + (res.paid_until ? (' — hạn mới ' + fmtAbs(res.paid_until)) : '') + '.');
      else if (action === 'lock') toast('warn', '🔒', 'Đã khoá tài khoản', 'UID ' + uid + ' sẽ không dùng được web/bot cho tới khi mở khoá.');
      else if (action === 'unlock') toast('live', '🔓', 'Đã mở khoá tài khoản', 'UID ' + uid + ' có thể sử dụng lại bình thường.');
      else if (action === 'delete_target') toast('warn', '🗑', 'Đã xoá link', 'Link đã bị xoá khỏi danh sách theo dõi của người dùng.');
      reloadAdminData();
    });
  }
  function renderBroadcastPhotoPreview() {
    var box = $('#admin-broadcast-photo-preview');
    if (!box) return;
    var list = Array.isArray(state.broadcastPhotos) ? state.broadcastPhotos : [];
    box.hidden = !list.length;
    if (!list.length) { box.innerHTML = ''; return; }
    box.innerHTML = list.map(function (p, idx) {
      var st = p.uploading ? '⏳ Đang tải lên…' : (p.fileId ? '✅ Sẵn sàng gửi' : (p.error ? ('⚠️ ' + (p.error || 'Lỗi tải ảnh')) : '📎 Đã chọn — chỉ gửi khi bấm Gửi thông báo'));
      return '<div class="broadcast-photo-item">' +
        (p.preview ? ('<img class="broadcast-photo-thumb" src="' + esc(p.preview) + '" alt="">') : '') +
        '<div class="broadcast-photo-meta"><strong>' + esc(p.name || 'Ảnh') + '</strong><small>' + esc(st) + '</small>' +
        '<button class="link-btn" type="button" data-admin-action="broadcast-photo-remove" data-idx="' + idx + '">✕ Bỏ ảnh</button></div></div>';
    }).join('');
  }
  function clearBroadcastPhoto() {
    state.broadcastPhotos = [];
    var fi = $('#admin-broadcast-photo-file'); if (fi) fi.value = '';
    renderBroadcastPhotoPreview();
  }
  function removeBroadcastPhoto(idx) {
    var i = Number(idx);
    if (!Array.isArray(state.broadcastPhotos) || !(i >= 0 && i < state.broadcastPhotos.length)) return;
    state.broadcastPhotos.splice(i, 1);
    renderBroadcastPhotoPreview();
  }
  function uploadBroadcastPhotoItem(item, uploadUrl) {
    return new Promise(function (resolve) {
      if (!item || !item.base64) { resolve(); return; }
      item.uploading = true;
      item.error = '';
      renderBroadcastPhotoPreview();
      var body = new URLSearchParams();
      body.set('token', state.token || '');
      body.set('photo_base64', item.base64);
      body.set('photo_mime', String(item.mime || 'image/jpeg'));
      fetch(uploadUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
        cache: 'no-store'
      }).then(function (r) {
        if (r.status === 404 || r.status === 405) {
          return { __msg: 'Workflow Tải ảnh chưa Active trong n8n — mở workflow “Tải ảnh lên Telegram (Quản trị)”, chọn credential Postgres, Save rồi Active.' };
        }
        return r.text().then(function (txt) {
          var d = null;
          try { d = txt ? JSON.parse(txt) : null; } catch (e) { d = null; }
          if (!d || typeof d !== 'object') {
            if (!r.ok) return { __msg: 'Máy chủ tải ảnh trả lỗi HTTP ' + r.status + ' — kiểm tra workflow Tải ảnh đã Active và chọn credential Postgres.' };
            return { __msg: 'Máy chủ tải ảnh trả dữ liệu không hợp lệ.' };
          }
          return d;
        });
      }).then(function (res) {
        item.uploading = false;
        if (res && res.__msg) {
          item.error = String(res.__msg);
        } else if (res && res.ok === true && res.file_id) {
          item.fileId = String(res.file_id);
          item.error = '';
          item.base64 = '';
        } else if (res && res.error === 'admin') {
          item.error = 'Phiên quản trị không hợp lệ';
        } else if (res && res.error === 'no_bot') {
          item.error = 'Chưa cấu hình bot Telegram';
        } else {
          item.error = (res && res.message) ? String(res.message) : 'Tải ảnh lên thất bại';
        }
        renderBroadcastPhotoPreview();
        resolve();
      }).catch(function () {
        item.uploading = false;
        item.error = 'Không kết nối được máy chủ tải ảnh — kiểm tra mạng và workflow “Tải ảnh lên Telegram (Quản trị)” đã Active trong n8n.';
        renderBroadcastPhotoPreview();
        resolve();
      });
    });
  }
  function handleBroadcastPhotoFiles(fileList) {
    var files = Array.prototype.slice.call(fileList || []);
    if (!files.length) { return; }
    if (!Array.isArray(state.broadcastPhotos)) state.broadcastPhotos = [];
    var slots = Math.max(0, 10 - state.broadcastPhotos.length);
    if (slots <= 0) {
      toast('warn', '🖼', 'Đã đủ 10 ảnh', 'Tối đa 10 ảnh mỗi lần gửi — bỏ bớt ảnh nếu muốn chọn ảnh khác.');
      var fi0 = $('#admin-broadcast-photo-file'); if (fi0) fi0.value = '';
      return;
    }
    if (files.length > slots) {
      toast('warn', '🖼', 'Tối đa 10 ảnh', 'Chỉ nhận thêm ' + slots + ' ảnh cho đủ 10 ảnh.');
      files = files.slice(0, slots);
    }
    var chain = Promise.resolve();
    var added = 0;
    files.forEach(function (file) {
      if (!/^image\//i.test(String(file.type || ''))) {
        toast('warn', '🖼', 'Bỏ qua tệp không phải ảnh', String(file.name || ''));
        return;
      }
      if (file.size > 5 * 1024 * 1024) {
        toast('warn', '🖼', 'Ảnh quá lớn (tối đa 5MB)', String(file.name || ''));
        return;
      }
      added += 1;
      var item = { name: String(file.name || 'Ảnh'), preview: '', mime: String(file.type || 'image/jpeg'), base64: '', fileId: '', uploading: false, error: '' };
      state.broadcastPhotos.push(item);
      chain = chain.then(function () {
        return new Promise(function (resolve) {
          var reader = new FileReader();
          reader.onload = function () {
            var dataUrl = String(reader.result || '');
            item.preview = dataUrl;
            item.base64 = dataUrl.indexOf(',') !== -1 ? dataUrl.slice(dataUrl.indexOf(',') + 1) : dataUrl;
            renderBroadcastPhotoPreview();
            resolve();
          };
          reader.onerror = function () {
            item.error = 'Không đọc được ảnh';
            renderBroadcastPhotoPreview();
            resolve();
          };
          reader.readAsDataURL(file);
        });
      });
    });
    renderBroadcastPhotoPreview();
    chain.then(function () {
      renderBroadcastPhotoPreview();
      if (added > 0) {
        toast('live', '🖼', 'Đã chọn ' + added + ' ảnh', 'Ảnh chỉ được gửi khi bạn bấm Gửi thông báo Telegram.');
      }
    });
  }
  function parseBroadcastUids(parts) {
    var seen = {};
    var list = [];
    (parts || []).forEach(function (part) {
      String(part || '').split(/[\s,;|]+/).forEach(function (tok) {
        var one = String(tok || '').trim();
        if (!one || seen[one]) return;
        seen[one] = true;
        list.push(one);
      });
    });
    return list;
  }
  function uidPreview(list) {
    var arr = Array.isArray(list) ? list : [];
    return arr.slice(0, 8).join(', ') + (arr.length > 8 ? '…' : '');
  }
  function clearUidPicks(inputSel, checkSel) {
    var ta = $(inputSel);
    if (ta) ta.value = '';
    Array.prototype.forEach.call(document.querySelectorAll(checkSel), function (cb) { cb.checked = false; });
  }
  function adminOwnUid() {
    var d = state.adminStats || {};
    var users = Array.isArray(d.users) ? d.users : [];
    for (var i = 0; i < users.length; i++) {
      if (users[i] && users[i].is_admin) return String(users[i].telegram_uid || '').trim();
    }
    return '';
  }
  function adminBroadcast() {
    if (!isLoggedIn()) { authExpired(); return; }
    var ta = $('#admin-broadcast-uids');
    var msgEl = $('#admin-broadcast-msg');
    var parts = [];
    if (ta && String(ta.value || '').trim()) parts.push(String(ta.value || '').trim());
    Array.prototype.forEach.call(document.querySelectorAll('.admin-broadcast-uid:checked'), function (cb) {
      if (cb && cb.value) parts.push(String(cb.value));
    });
    var uidList = parseBroadcastUids(parts);
    var uids = uidList.join('\n');
    var message = msgEl ? String(msgEl.value || '').trim() : '';
    var photoEl = $('#admin-broadcast-photo');
    var photoUrl = photoEl ? String(photoEl.value || '').trim() : '';
    var list = Array.isArray(state.broadcastPhotos) ? state.broadcastPhotos : [];
    var uploading = list.some(function (p) { return p.uploading; });
    var result = $('#admin-broadcast-result');
    var btn = document.querySelector('[data-admin-action="broadcast"]');
    if (!uids.trim()) {
      if (result) { result.hidden = false; result.textContent = '❌ Chưa có UID nhận — hãy dán UID hoặc tick chọn UID đã từng sử dụng.'; }
      toast('warn', '📣', 'Chưa có UID nhận', 'Hãy dán ít nhất một UID hoặc chọn UID đã từng sử dụng.');
      return;
    }
    if (!message) {
      if (result) { result.hidden = false; result.textContent = '❌ Chưa nhập nội dung thông báo Telegram.'; }
      toast('warn', '📣', 'Chưa nhập nội dung', 'Hãy nhập nội dung thông báo cần gửi.');
      if (msgEl) msgEl.focus();
      return;
    }
    if (uploading) {
      if (result) { result.hidden = false; result.textContent = '⏳ Ảnh đang được tải lên — đợi vài giây rồi bấm Gửi thông báo Telegram.'; }
      toast('warn', '🖼', 'Ảnh đang được tải lên', 'Đợi vài giây cho tất cả ảnh tải xong rồi bấm Gửi thông báo.');
      return;
    }
    var broken = list.filter(function (p) { return !p.fileId && !p.base64; });
    if (broken.length) {
      if (result) { result.hidden = false; result.textContent = '❌ Có ảnh chưa đọc được — bỏ ảnh lỗi rồi chọn lại.'; }
      toast('warn', '🖼', 'Ảnh chưa hợp lệ', 'Có ảnh chưa đọc được — bỏ ảnh lỗi rồi thử lại.');
      return;
    }
    var pending = list.filter(function (p) { return !p.fileId && !!p.base64; });
    var uploadUrl = uploadWebhookUrl();
    if (pending.length && !uploadUrl) {
      if (result) { result.hidden = false; result.textContent = '❌ Chưa cấu hình nơi tải ảnh — kiểm tra địa chỉ tải ảnh trong cấu hình trang.'; }
      toast('warn', '🖼', 'Chưa cấu hình nơi tải ảnh', 'Kiểm tra địa chỉ tải ảnh trong cấu hình trang.');
      return;
    }
    if (btn) { btn.disabled = true; btn.textContent = pending.length ? '⏳ Đang chuẩn bị ảnh…' : '⏳ Đang gửi…'; }
    if (result) {
      result.hidden = false;
      result.textContent = pending.length
        ? ('⏳ Đang chuẩn bị ' + pending.length + ' ảnh (tải ẩn để lấy mã ảnh, không gửi tới admin)…')
        : ('⏳ Đang gửi thông báo Telegram tới ' + uidList.length + ' UID' + (uidList.length ? (' (' + uidPreview(uidList) + ')') : '') + (photoUrl ? ' kèm ảnh' : '') + '…');
    }
    var queue = Promise.resolve();
    pending.forEach(function (p, idx) {
      queue = queue.then(function () {
        if (idx > 0) return new Promise(function (r) { setTimeout(r, 1100); });
      }).then(function () {
        return uploadBroadcastPhotoItem(p, uploadUrl);
      });
    });
    queue.then(function () {
      var uploadedIds = list.filter(function (p) { return !!p.fileId; }).map(function (p) { return p.fileId; });
      var failedUploads = list.filter(function (p) { return !p.fileId || p.error; });
      if (failedUploads.length) {
        if (btn) { btn.disabled = false; btn.textContent = '📨 Gửi thông báo Telegram'; }
        var upErr = failedUploads[0].error || 'Tải ảnh lên thất bại';
        if (result) { result.hidden = false; result.textContent = '❌ ' + upErr; }
        toast('warn', '🖼', 'Chưa chuẩn bị được ảnh', upErr);
        return;
      }
      var photosToSend = uploadedIds.length ? uploadedIds : (photoUrl ? [photoUrl] : []);
      var photoParam = photosToSend.join('\n');
      if (photosToSend.length > 10) {
        if (btn) { btn.disabled = false; btn.textContent = '📨 Gửi thông báo Telegram'; }
        if (result) { result.hidden = false; result.textContent = '❌ Tối đa 10 ảnh mỗi lần gửi.'; }
        toast('warn', '🖼', 'Tối đa 10 ảnh', 'Bỏ bớt ảnh để chỉ gửi tối đa 10 ảnh mỗi lần.');
        return;
      }
      for (var pi = 0; pi < photosToSend.length; pi++) {
        var one = photosToSend[pi];
        if (!/^https?:\/\/[^\s]+$/i.test(one) && !/^[A-Za-z0-9_\-+/=:.~]{10,600}$/.test(one)) {
          if (btn) { btn.disabled = false; btn.textContent = '📨 Gửi thông báo Telegram'; }
          if (result) { result.hidden = false; result.textContent = '❌ Có ảnh chưa hợp lệ — bỏ ảnh lỗi rồi thử lại.'; }
          toast('warn', '🖼', 'Ảnh chưa hợp lệ', 'Có ảnh chưa tải lên được hoặc link ảnh không hợp lệ — bỏ ảnh lỗi rồi thử lại.');
          return;
        }
      }
      if (btn) { btn.textContent = '⏳ Đang gửi…'; }
      // Chia danh sách UID thành nhiều đợt nhỏ để mỗi lần gọi webhook không bị quá thời gian chờ
      // (workflow gửi tuần tự cách nhau ~1,1 giây/UID; dán 100 UID một lần sẽ vượt giới hạn máy chủ).
      var chunksGuess = Math.max(1, Math.ceil(message.length / 2000));
      var tasksPerUid = chunksGuess + (photosToSend.length ? 1 : 0);
      var maxTasksPerBatch = 30;
      var batchSize = Math.max(1, Math.min(50, Math.floor(maxTasksPerBatch / tasksPerUid)));
      var batches = [];
      for (var bi = 0; bi < uidList.length; bi += batchSize) batches.push(uidList.slice(bi, bi + batchSize));
      if (!batches.length) batches.push([]);
      var agg = { sent: 0, invalid: [], failed: [], failed_count: 0, photos: photosToSend.length, chunks: 0 };
      var seenInvalid = {};
      var batchNo = 0;
      var addInvalid = function (list) {
        (list || []).forEach(function (x) { var k = String(x); if (!seenInvalid[k]) { seenInvalid[k] = true; agg.invalid.push(x); } });
      };
      var sendNextBatch = function () {
        if (batchNo >= batches.length) return Promise.resolve();
        var batch = batches[batchNo];
        batchNo += 1;
        if (result) {
          result.hidden = false;
          result.textContent = '⏳ Đang gửi thông báo Telegram tới ' + uidList.length + ' UID' + (photosToSend.length ? (' kèm ' + photosToSend.length + ' ảnh') : '') + ' — đợt ' + batchNo + '/' + batches.length + ' (' + batch.length + ' UID' + (batch.length ? ': ' + uidPreview(batch) : '') + ')…';
        }
        var payload = { broadcast_uids: batch.join('\n'), message: message, photo_url: photoParam };
        return broadcastCall(payload).then(function (res) {
          if (res && res.error === 'no_workflow') {
            return webCall(Object.assign({ op: 'admin_broadcast' }, payload));
          }
          return res;
        }).then(function (res) {
          if (res && res.error === 'auth') { throw { __auth: true }; }
          if (!res || res.ok !== true) {
            // Cả đợt chỉ toàn UID lỗi (vd chưa bấm Start bot): ghi nhận rồi gửi tiếp đợt sau
            if (res && res.error === 'telegram' && Array.isArray(res.failed) && res.failed.length) {
              res.failed.forEach(function (f) { agg.failed.push(f); });
              agg.failed_count += Number(res.failed_count || res.failed.length || 0);
              agg.sent += Number(res.sent || 0);
              if (Array.isArray(res.invalid)) addInvalid(res.invalid);
              return sendNextBatch();
            }
            throw { __res: res };
          }
          agg.sent += Number(res.sent || 0);
          if (Array.isArray(res.invalid)) addInvalid(res.invalid);
          if (Array.isArray(res.failed)) res.failed.forEach(function (f) { agg.failed.push(f); });
          var fc = Number(res.failed_count || (Array.isArray(res.failed) ? res.failed.length : 0) || 0);
          agg.failed_count += fc;
          var ph = Number(res.photos || 0);
          if (ph > agg.photos) agg.photos = ph;
          var ch = Number(res.chunks || 0);
          if (ch > agg.chunks) agg.chunks = ch;
          return sendNextBatch();
        });
      };
      sendNextBatch().then(function () {
        var sent = agg.sent;
        var invalid = agg.invalid;
        var photosSent = agg.photos;
        var chunks = agg.chunks || 1;
        var failed = agg.failed;
        var failedCount = agg.failed_count || failed.length;
        if (sent > 0 && uploadedIds.length) { clearBroadcastPhoto(); if (photoEl) photoEl.value = ''; }
        if (failedCount === 0) clearUidPicks('#admin-broadcast-uids', '.admin-broadcast-uid');
        var failText = '';
        if (failedCount > 0) {
          failText = ' · ⚠️ ' + failedCount + ' UID lỗi: ' + failed.slice(0, 3).map(function (f) {
            return String(f.uid || '') + ' (' + String(f.error || 'lỗi') + ')';
          }).join('; ');
        }
        var txt = '✅ Đã gửi tới ' + sent + ' UID.' + (photosSent > 0 ? (' Kèm ' + photosSent + ' ảnh.') : '') + (chunks > 1 ? (' Chữ dài được chia thành ' + chunks + ' tin.') : '') + (invalid.length ? (' Bỏ qua ' + invalid.length + ' UID không hợp lệ: ' + invalid.slice(0, 10).join(', ')) : '') + failText;
        if (failedCount > 0) {
          toast('warn', '⚠️', 'Đã gửi nhưng có lỗi', 'Gửi được ' + sent + ' UID, lỗi ' + failedCount + ' UID' + (failed[0] ? (': ' + String(failed[0].error || '')) : '.'));
        } else {
          toast('live', '📨', 'Đã gửi thông báo Telegram', 'Đã gửi tới ' + sent + ' UID' + (photosSent > 0 ? (' kèm ' + photosSent + ' ảnh') : '') + (chunks > 1 ? (' · ' + chunks + ' tin chữ') : '') + (invalid.length ? (' · ' + invalid.length + ' UID không hợp lệ bị bỏ qua.') : '.'));
        }
        if (btn) { btn.disabled = false; btn.textContent = '📨 Gửi thông báo Telegram'; }
        if (result) { result.hidden = false; result.textContent = txt; }
      }).catch(function (err) {
        if (btn) { btn.disabled = false; btn.textContent = '📨 Gửi thông báo Telegram'; }
        if (err && err.__auth) { authExpired(); return; }
        var errMsg = adminActionError(err && err.__res ? err.__res : err);
        if (result) { result.hidden = false; result.textContent = '❌ ' + errMsg + (agg.sent > 0 ? (' (đã gửi ' + agg.sent + ' UID trước khi lỗi)') : ''); }
        toast('warn', '⚠️', 'Chưa gửi được thông báo', errMsg);
      });
    }).catch(function () {
      if (btn) { btn.disabled = false; btn.textContent = '📨 Gửi thông báo Telegram'; }
      if (result) { result.hidden = false; result.textContent = '❌ Không chuẩn bị được ảnh — thử lại.'; }
      toast('warn', '🖼', 'Chưa chuẩn bị được ảnh', 'Có lỗi khi chuẩn bị ảnh — thử lại.');
    });
  }
  function renderAdminAppSubs() {
    var box = $('#admin-app-subs');
    if (!box) return;
    if (state.appSubsLoading && !state.appSubs) {
      box.innerHTML = '<p class="form-hint">Đang tải danh sách UID đã đăng ký thông báo…</p>';
      return;
    }
    if (state.appSubsError) {
      box.innerHTML = '<p class="form-hint">❌ ' + esc(state.appSubsError) + '</p>';
      return;
    }
    var data = state.appSubs;
    if (!data) {
      box.innerHTML = '<p class="form-hint">Chưa tải danh sách UID đã đăng ký thông báo.</p>';
      return;
    }
    var allList = Array.isArray(data.uids) ? data.uids : [];
    var ownUid = adminOwnUid();
    var list = allList.filter(function (u) { return String((u && u.uid) || '').trim() !== ownUid; });
    if (!list.length) {
      box.innerHTML = '<p class="form-hint">OneSignal chưa có UID khách nào đăng ký nhận thông báo ứng dụng. Hãy đăng nhập web bằng Telegram → bấm 🔔 Nhận thông báo trên ứng dụng → Cho phép.</p>';
      return;
    }
    var hiddenAdmin = allList.length - list.length;
    var html = '<p class="form-hint">Tìm thấy <b>' + esc(String(list.length)) + '</b> UID có thiết bị đăng ký thông báo · tổng <b>' + esc(String(Number(data.devices || 0))) + '</b> thiết bị · OneSignal báo tổng <b>' + esc(String(Number(data.total_count || 0))) + '</b> subscription' + (Number(data.total_count || 0) > Number(data.devices || 0) ? ' (chỉ hiển thị tối đa 300 thiết bị đầu tiên)' : '') + '.</p>';
    if (hiddenAdmin > 0) html += '<p class="form-hint">Đã ẩn UID admin khỏi danh sách chọn — dùng nút “Gửi thử thông báo ứng dụng” để gửi riêng cho admin.</p>';
    html += '<div class="admin-table-wrap"><table class="admin-table"><thead><tr><th>Chọn</th><th>UID Telegram</th><th>Thiết bị bật</th><th>Tổng thiết bị</th><th>Loại</th><th>Hoạt động gần nhất</th></tr></thead><tbody>' +
      list.map(function (u) {
        var uid = String(u.uid || '');
        var enabled = Number(u.enabled || 0);
        var devices = Number(u.devices || 0);
        var last = Number(u.last_active || 0);
        var types = Array.isArray(u.types) ? u.types.join(', ') : '';
        return '<tr><td><input type="checkbox" class="admin-app-uid" value="' + esc(uid) + '" autocomplete="off" aria-label="Chọn UID ' + esc(uid) + '"></td>' +
          '<td><b>' + esc(uid) + '</b></td>' +
          '<td>' + (enabled > 0 ? ('✅ ' + esc(String(enabled))) : '⚠️ 0') + '</td>' +
          '<td>' + esc(String(devices)) + '</td>' +
          '<td>' + esc(types || '—') + '</td>' +
          '<td>' + (last ? esc(fmtAbs(last)) : '—') + '</td></tr>';
      }).join('') + '</tbody></table></div>';
    box.innerHTML = html;
  }
  function loadAdminAppSubs() {
    if (state.appSubsLoading) return;
    state.appSubsLoading = true;
    state.appSubsError = '';
    renderAdminAppSubs();
    appPushCall({ mode: 'subscriptions' }).then(function (res) {
      state.appSubsLoading = false;
      if (res && res.error === 'auth') { authExpired(); return; }
      if (res && res.ok === true && Array.isArray(res.uids)) {
        state.appSubs = res;
        state.appSubsError = '';
      } else {
        state.appSubs = null;
        var msg = appPushError(res);
        if (res && res.error === 'message') msg = 'Workflow Thông báo ứng dụng chưa hỗ trợ xem danh sách UID — hãy import lại n8n/checklive-app-push.json trong n8n rồi Active.';
        state.appSubsError = msg;
      }
      renderAdminAppSubs();
    });
  }
  function adminAppBroadcast() {
    if (!isLoggedIn()) { authExpired(); return; }
    var ta = $('#admin-app-uids');
    var msgEl = $('#admin-app-msg');
    var titleEl = $('#admin-app-title');
    var photoEl = $('#admin-app-photo');
    var parts = [];
    if (ta && String(ta.value || '').trim()) parts.push(String(ta.value || '').trim());
    Array.prototype.forEach.call(document.querySelectorAll('.admin-app-uid:checked'), function (cb) {
      if (cb && cb.value) parts.push(String(cb.value));
    });
    var uidList = parseBroadcastUids(parts);
    var uids = uidList.join('\n');
    var message = msgEl ? String(msgEl.value || '').trim() : '';
    var title = titleEl ? String(titleEl.value || '').trim() : '';
    var photo = photoEl ? String(photoEl.value || '').trim() : '';
    var result = $('#admin-app-result');
    var btn = document.querySelector('[data-admin-action="app-broadcast"]');
    if (!uids.trim()) { if (result) { result.hidden = false; result.textContent = '❌ Chưa có UID nhận — hãy dán UID hoặc tick chọn UID đã đăng ký.'; } toast('warn', '🔔', 'Chưa có UID nhận', 'Hãy dán ít nhất một UID hoặc chọn UID đã từng sử dụng.'); return; }
    if (!message) { if (result) { result.hidden = false; result.textContent = '❌ Chưa nhập nội dung thông báo ứng dụng.'; } toast('warn', '🔔', 'Chưa nhập nội dung', 'Hãy nhập nội dung thông báo ứng dụng cần gửi.'); if (msgEl) msgEl.focus(); return; }
    if (photo && !/^https?:\/\/[^\s]+$/i.test(photo)) { if (result) { result.hidden = false; result.textContent = '❌ Link ảnh phải là link http(s) công khai.'; } toast('warn', '🖼', 'Link ảnh chưa hợp lệ', 'Ảnh thông báo ứng dụng phải là link http(s) công khai.'); return; }
    if (btn) { btn.disabled = true; btn.textContent = '⏳ Đang gửi…'; }
    if (result) { result.hidden = false; result.textContent = '⏳ Đang gửi thông báo ứng dụng tới ' + uidList.length + ' UID' + (uidList.length ? (' (' + uidPreview(uidList) + ')') : '') + '…'; }
    appPushCall({ mode: 'broadcast', broadcast_uids: uids, message: message, title: title, photo_url: photo }).then(function (res) {
      if (btn) { btn.disabled = false; btn.textContent = '🔔 Gửi thông báo ứng dụng'; }
      if (res && res.error === 'auth') { authExpired(); return; }
      if (res && res.ok === true) {
        var n = Number(res.recipients || 0);
        if (n > 0) clearUidPicks('#admin-app-uids', '.admin-app-uid');
        var txt = n > 0
          ? ('✅ Đã gửi thông báo ứng dụng tới ' + n + ' thiết bị.')
          : '⚠️ OneSignal đã nhận nhưng chưa có thiết bị nào của UID đã chọn bật thông báo ứng dụng.';
        if (result) { result.hidden = false; result.textContent = txt; }
        if (n > 0) toast('live', '🔔', 'Đã gửi thông báo ứng dụng', 'Gửi tới ' + n + ' thiết bị.');
        else toast('warn', '🔔', 'Chưa có thiết bị nhận thông báo ứng dụng', 'OneSignal đã nhận nhưng chưa có thiết bị nào của UID đã chọn bật thông báo ứng dụng.');
      } else {
        var err = appPushError(res);
        if (result) { result.hidden = false; result.textContent = '❌ ' + err; }
        toast('warn', '⚠️', 'Chưa gửi được thông báo ứng dụng', err);
      }
    });
  }
  function adminAppTest() {
    if (!isLoggedIn()) { authExpired(); return; }
    var msgEl = $('#admin-app-msg');
    var message = msgEl ? String(msgEl.value || '').trim() : '';
    var titleEl = $('#admin-app-title');
    var title = titleEl ? String(titleEl.value || '').trim() : '';
    var photoEl = $('#admin-app-photo');
    var photo = photoEl ? String(photoEl.value || '').trim() : '';
    var resEl = $('#admin-app-result');
    var btn = document.querySelector('[data-admin-action="app-test"]');
    if (photo && !/^https?:\/\/[^\s]+$/i.test(photo)) { toast('warn', '🖼', 'Link ảnh chưa hợp lệ', 'Ảnh thông báo ứng dụng phải là link http(s) công khai.'); return; }
    if (btn) { btn.disabled = true; btn.textContent = '⏳ Đang gửi thử…'; }
    appPushCall({ mode: 'test', message: message, title: title, photo_url: photo }).then(function (res) {
      if (btn) { btn.disabled = false; btn.textContent = '🔔 Gửi thử thông báo ứng dụng'; }
      if (res && res.error === 'auth') { authExpired(); return; }
      if (res && res.ok === true) {
        var n = Number(res.recipients || 0);
        var okText = n > 0
          ? ('✅ OneSignal báo đã gửi tới ' + n + ' thiết bị của UID admin. Hãy xem thông báo trên thiết bị đã bật thông báo ứng dụng.')
          : ('⚠️ OneSignal đã nhận nhưng chưa có thiết bị nào của UID admin bật thông báo ứng dụng. Hãy đăng nhập đúng UID admin trên thiết bị → bấm 🔔 Nhận thông báo trên ứng dụng → Cho phép.');
        if (resEl) { resEl.hidden = false; resEl.textContent = okText; }
        toast(n > 0 ? 'live' : 'warn', '🔔', n > 0 ? 'Đã gửi thử thông báo ứng dụng' : 'Chưa có thiết bị nhận thông báo ứng dụng', n > 0 ? ('Gửi tới ' + n + ' thiết bị.') : 'Thiết bị chưa bật thông báo ứng dụng cho UID admin.');
      } else {
        var err = appPushError(res);
        if (resEl) { resEl.hidden = false; resEl.textContent = '❌ ' + err; }
        toast('warn', '⚠️', 'Chưa gửi được thông báo ứng dụng', err);
      }
    });
  }
  function bindAdminEvents() {
    var body = $('#admin-body');
    if (!body) return;
    body.addEventListener('change', function (e) {
      var t = e.target;
      if (t && t.id === 'admin-broadcast-photo-file') {
        handleBroadcastPhotoFiles(t.files || []);
      }
    });
    body.addEventListener('click', function (e) {
      var t = e.target;
      if (t && t.id === 'admin-broadcast-all') {
        Array.prototype.forEach.call(body.querySelectorAll('.admin-broadcast-uid'), function (cb) { cb.checked = true; });
        return;
      }
      if (t && t.id === 'admin-broadcast-none') {
        Array.prototype.forEach.call(body.querySelectorAll('.admin-broadcast-uid'), function (cb) { cb.checked = false; });
        return;
      }
      if (t && t.id === 'admin-app-all') {
        Array.prototype.forEach.call(body.querySelectorAll('.admin-app-uid'), function (cb) { cb.checked = true; });
        return;
      }
      if (t && t.id === 'admin-app-none') {
        Array.prototype.forEach.call(body.querySelectorAll('.admin-app-uid'), function (cb) { cb.checked = false; });
        return;
      }
      var b = t && t.closest ? t.closest('[data-admin-action]') : null;
      if (!b) return;
      var action = b.getAttribute('data-admin-action');
      if (action === 'broadcast') { adminBroadcast(); return; }
      if (action === 'app-broadcast') { adminAppBroadcast(); return; }
      if (action === 'app-subs-refresh') { loadAdminAppSubs(); return; }
      if (action === 'app-test') { adminAppTest(); return; }
      if (action === 'broadcast-photo-clear') { clearBroadcastPhoto(); return; }
      if (action === 'broadcast-photo-remove') { removeBroadcastPhoto(b.getAttribute('data-idx')); return; }
      var uid = String(b.getAttribute('data-uid') || '').trim();
      if (action === 'extend') {
        var input = document.getElementById('admin-days-' + uid);
        var days = input ? parseInt(input.value, 10) : 30;
        if (!Number.isFinite(days) || days < 1 || days > 3650) {
          toast('warn', '➕', 'Số ngày chưa hợp lệ', 'Nhập số ngày từ 1 đến 3650.');
          return;
        }
        if (!window.confirm('Gia hạn thủ công thêm ' + days + ' ngày cho UID ' + uid + '?')) return;
        adminUserAction('extend', uid, days, '');
        return;
      }
      if (action === 'lock') {
        if (window.confirm('Khoá tài khoản UID ' + uid + '? Người này sẽ không dùng được web và bot cho tới khi mở khoá.')) adminUserAction('lock', uid, 30, '');
        return;
      }
      if (action === 'unlock') {
        adminUserAction('unlock', uid, 30, '');
        return;
      }
      if (action === 'delete_target') {
        var url = String(b.getAttribute('data-url') || '');
        if (!url) return;
        if (window.confirm('Xoá link này khỏi danh sách theo dõi của người dùng?\n' + url)) adminUserAction('delete_target', uid, 30, url);
        return;
      }
      if (action === 'gift-promo-copy' || action === 'gift-promo-tele') {
        var gcodeP = String(b.getAttribute('data-code') || '');
        var giftP = null;
        (state.adminGifts || []).forEach(function (g) { if (String(g.code) === gcodeP) giftP = g; });
        if (!giftP) return;
        var promo = giftPromoText(giftP);
        if (action === 'gift-promo-copy') {
          copyText(promo).then(function (ok) {
            if (ok) toast('live', '📋', 'Đã sao chép tin nhắn quà tặng', 'Dán vào Telegram để gửi khách — mã ' + gcodeP + '.');
            else toast('warn', '⚠️', 'Không sao chép được', 'Hãy chọn và sao chép nội dung trong ô Gửi thông báo Telegram.');
          });
        } else {
          var msgBox = $('#admin-broadcast-msg');
          if (msgBox) msgBox.value = promo;
          var bsec = document.querySelector('.admin-broadcast');
          if (bsec && bsec.scrollIntoView) bsec.scrollIntoView({ behavior: 'smooth', block: 'center' });
          if (msgBox) { try { msgBox.focus(); } catch (e) { /* ignore */ } }
          toast('live', '📣', 'Đã điền tin nhắn vào mục Gửi thông báo Telegram', 'Chọn UID người nhận bên dưới rồi bấm Gửi thông báo Telegram.');
        }
        return;
      }
      if (action === 'gift-banner') {
        var gcodeB = String(b.getAttribute('data-code') || '');
        var enableB = b.getAttribute('data-enabled') === '1';
        var giftB = null;
        (state.adminGifts || []).forEach(function (g) { if (String(g.code) === gcodeB) giftB = g; });
        if (!gcodeB) return;
        if (!enableB && !window.confirm('Tắt banner mã ' + gcodeB + ' trên web?')) return;
        adminGiftBannerAction(gcodeB, enableB, enableB && giftB ? giftBannerText(giftB) : '');
        return;
      }
      if (action === 'gift-create') {
        var codeEl = $('#admin-gift-code'), typeEl = $('#admin-gift-type'), valEl = $('#admin-gift-value'), maxEl = $('#admin-gift-max'), expEl = $('#admin-gift-expires'), noteEl = $('#admin-gift-note');
        var gcode = codeEl ? String(codeEl.value || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '') : '';
        var gtype = typeEl ? String(typeEl.value || 'amount') : 'amount';
        var gval = valEl ? parseInt(valEl.value, 10) : 0;
        if (!Number.isFinite(gval) || gval <= 0) { toast('warn', '🎁', 'Giá trị giảm chưa hợp lệ', 'Nhập giá trị giảm lớn hơn 0.'); return; }
        var maxVal = null;
        if (maxEl && String(maxEl.value || '').trim() !== '') {
          maxVal = parseInt(maxEl.value, 10);
          if (!Number.isFinite(maxVal) || maxVal < 1) { toast('warn', '🎁', 'Số lượt tối đa chưa hợp lệ', 'Nhập số lượt từ 1 trở lên hoặc để trống.'); return; }
        }
        var expVal = null;
        if (expEl && String(expEl.value || '').trim() !== '') {
          var dd = new Date(expEl.value);
          if (!isNaN(dd.getTime())) expVal = Math.floor(dd.getTime() / 1000);
        }
        adminGiftAction({ action: 'create', gift_code: gcode, discount_type: gtype, gift_value: gval, max_uses: maxVal, expires_at: expVal, gift_note: noteEl ? String(noteEl.value || '').trim() : '' }, 'Đã tạo mã quà tặng', gcode ? ('Mã ' + gcode + ' đã sẵn sàng sử dụng.') : 'Mã quà tặng mới đã được tạo.');
        return;
      }
      if (action === 'gift-toggle') {
        var gcode2 = String(b.getAttribute('data-code') || '');
        var gActive = b.getAttribute('data-active') === '1';
        if (!gcode2) return;
        adminGiftAction({ action: 'toggle', gift_code: gcode2, gift_active: gActive ? '0' : '1' }, gActive ? 'Đã tắt mã quà tặng' : 'Đã bật mã quà tặng', gcode2);
        return;
      }
      if (action === 'gift-delete') {
        var gcode3 = String(b.getAttribute('data-code') || '');
        if (!gcode3) return;
        if (window.confirm('Xoá mã quà tặng ' + gcode3 + '? Lịch sử sử dụng vẫn được giữ lại.')) adminGiftAction({ action: 'delete', gift_code: gcode3 }, 'Đã xoá mã quà tặng', gcode3);
        return;
      }
      if (action === 'feedback-status') {
        var fid = String(b.getAttribute('data-id') || '');
        var fst = String(b.getAttribute('data-status') || '');
        if (!fid || !fst) return;
        adminFeedbackAction({ action: 'set_status', feedback_id: fid, feedback_status: fst }, fst === 'resolved' ? 'Đã đánh dấu đã xử lý' : 'Đã đánh dấu đã xem');
        return;
      }
      if (action === 'feedback-delete') {
        var fid2 = String(b.getAttribute('data-id') || '');
        if (!fid2) return;
        if (window.confirm('Xoá góp ý / báo lỗi này?')) adminFeedbackAction({ action: 'delete', feedback_id: fid2 }, 'Đã xoá góp ý / báo lỗi');
        return;
      }
    });
  }

  /* ------------------------------------------------------------------ events */
  function bindEvents() {
    var tabs = $('#tabs');
    if (tabs) tabs.addEventListener('click', function (e) {
      var b = e.target.closest ? e.target.closest('.tab') : null;
      if (!b) return;
      state.filter = b.getAttribute('data-filter') || 'all';
      scheduleRender();
    });
    var platformTabs = $('#platform-tabs');
    if (platformTabs) platformTabs.addEventListener('click', function (e) {
      var b = e.target.closest ? e.target.closest('.ptab') : null;
      if (!b) return;
      var p = b.getAttribute('data-platform') || 'all';
      if (p !== 'all' && !PLATFORMS[p]) p = 'all';
      state.platformFilter = p;
      scheduleRender();
    });
    var search = $('#search');
    if (search) search.addEventListener('input', function () {
      state.search = String(search.value || '').trim().toLowerCase();
      scheduleRender();
    });
    var listEl = $('#list');
    if (listEl) listEl.addEventListener('click', function (e) {
      var b = e.target.closest ? e.target.closest('[data-act]') : null;
      if (!b) return;
      handleCardAction(b.getAttribute('data-act'), b.getAttribute('data-url'), b.getAttribute('data-field'));
    });
    var theme = $('#btn-theme');
    if (theme) theme.addEventListener('click', toggleTheme);
    var refresh = $('#btn-refresh');
    if (refresh) refresh.addEventListener('click', function () {
      refresh.classList.add('is-spinning');
      setTimeout(function () { refresh.classList.remove('is-spinning'); }, 700);
      if (state.setup || state.libError) { location.reload(); return; }
      fetchTargets({ manual: true });
    });
    var install = $('#btn-install');
    if (install) install.addEventListener('click', onInstallClick);
    var bell = $('#btn-bell');
    if (bell) bell.addEventListener('click', openNotifyModal);
    var btnNotify = $('#btn-notify');
    if (btnNotify) btnNotify.addEventListener('click', openNotifyModal);
    var notifyToggle = $('#notify-toggle');
    if (notifyToggle) notifyToggle.addEventListener('click', toggleNotify);

    var btnAdd = $('#btn-add-target');
    if (btnAdd) btnAdd.addEventListener('click', openAddModal);
    var btnTg = $('#btn-telegram');
    if (btnTg) btnTg.addEventListener('click', openTelegramModal);
    var tgLoginLink = $('#tg-login-link');
    if (tgLoginLink) tgLoginLink.addEventListener('click', function (e) {
      if (!loginCode || Date.now() >= loginExpiresAt - 5000) {
        e.preventDefault();
        startTelegramLogin('open');
      }
    });
    var tgLoginRefresh = $('#tg-login-refresh');
    if (tgLoginRefresh) tgLoginRefresh.addEventListener('click', function () { startTelegramLogin(true); });
    var payCheck = $('#pay-check');
    if (payCheck) payCheck.addEventListener('click', function () {
      if (state.payment && state.payment.code) pollPayStatus(state.payment.code);
    });
    var payStart = $('#pay-start');
    if (payStart) payStart.addEventListener('click', startPaywall);
    var payWallet = $('#pay-wallet');
    if (payWallet) payWallet.addEventListener('click', payWithWallet);
    var payGiftApply = $('#pay-gift-apply');
    if (payGiftApply) payGiftApply.addEventListener('click', applyGiftCode);
    var payGiftCode = $('#pay-gift-code');
    if (payGiftCode) {
      payGiftCode.addEventListener('input', function () {
        var upper = String(payGiftCode.value || '').toUpperCase().replace(/[^A-Z0-9_-]/g, '');
        if (payGiftCode.value !== upper) payGiftCode.value = upper;
        if (state.giftQuote && String(state.giftQuote.code || '') !== upper) { state.giftQuote = null; setGiftHint(''); renderPaywallCopy(); }
      });
      payGiftCode.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); applyGiftCode(); } });
    }
    var quietSave = $('#quiet-save');
    if (quietSave) quietSave.addEventListener('click', saveQuietPref);
    var btnAdmin = $('#btn-admin');
    if (btnAdmin) btnAdmin.addEventListener('click', openAdmin);
    var btnReport = $('#btn-report');
    if (btnReport) btnReport.addEventListener('click', openReport);
    var fbSubmit = $('#feedback-submit');
    if (fbSubmit) fbSubmit.addEventListener('click', function () { submitUserFeedback('feedback'); });
    var errSubmit = $('#error-submit');
    if (errSubmit) errSubmit.addEventListener('click', function () { submitUserFeedback('error'); });
    var errTarget = $('#error-target');
    if (errTarget) errTarget.addEventListener('change', updateSupportTargetPreview);
    var adminExport = $('#admin-export');
    if (adminExport) adminExport.addEventListener('click', exportAdminCsv);
    bindAdminEvents();
    var lockedLogout = $('#locked-logout');
    if (lockedLogout) lockedLogout.addEventListener('click', logoutSession);
    var payTerms = $('#pay-terms');
    if (payTerms) payTerms.addEventListener('click', function (e) {
      var b = e.target && e.target.closest ? e.target.closest('.pay-term') : null;
      if (!b || state.paymentStarting) return;
      var m = Math.max(1, Math.min(12, Number(b.getAttribute('data-months')) || 1));
      if (m === payMonthsNow() && state.payment) return;
      state.payMonths = m;
      if (state.payment) {
        // Đổi thời hạn khi đã có QR (bấm Thanh toán / Gia hạn tạo QR ngay) → tạo lại mã đúng số tiền mới
        stopPayPolling();
        state.payment = null;
        renderPaywallCopy();
        renderPaymentState();
        startPaywall();
      } else {
        renderPaywallCopy();
        if (currentGiftCode() && !state.giftBusy) applyGiftCode();
      }
    });
    var payNew = $('#pay-new');
    if (payNew) payNew.addEventListener('click', function () { state.payment = null; state.paymentStarting = false; startPaywall(); });
    var payClose = $('#pay-close');
    if (payClose) payClose.addEventListener('click', closePayment);
    var btnPayment = $('#btn-payment');
    if (btnPayment) btnPayment.addEventListener('click', openPayment);
    var payLogout = $('#pay-logout');
    if (payLogout) payLogout.addEventListener('click', logoutSession);
    var editForm = $('#edit-form');
    if (editForm) editForm.addEventListener('submit', submitEdit);
    var confirmOk = $('#confirm-ok');
    if (confirmOk) confirmOk.addEventListener('click', confirmDelete);
    var addForm = $('#add-form');
    if (addForm) addForm.addEventListener('submit', submitAdd);
    var tgForm = $('#tg-form');
    if (tgForm) tgForm.addEventListener('submit', submitTelegram);
    var tgChange = $('#tg-change');
    if (tgChange) tgChange.addEventListener('click', changeTelegramUid);
    var tgRetest = $('#tg-retest');
    if (tgRetest) tgRetest.addEventListener('click', retestTelegram);
    var tgPrefToggle = $('#tg-pref-toggle');
    if (tgPrefToggle) tgPrefToggle.addEventListener('click', toggleTelegramPref);
    var tgLogoutOthers = $('#tg-logout-others');
    if (tgLogoutOthers) tgLogoutOthers.addEventListener('click', logoutOtherDevices);

    var sortBy = $('#sort-by');
    if (sortBy) sortBy.addEventListener('change', function () {
      state.sortBy = String(sortBy.value || 'created');
      scheduleRender();
    });
    var toggleNotes = $('#toggle-notes');
    if (toggleNotes) toggleNotes.addEventListener('click', function () {
      state.onlyNotes = !state.onlyNotes;
      scheduleRender();
    });
    var btnMoreActions = $('#btn-more-actions');
    if (btnMoreActions) btnMoreActions.addEventListener('click', function (e) {
      e.stopPropagation();
      var menu = $('#bulk-menu');
      setBulkMenu(!(menu && !menu.hidden));
    });
    var btnPauseAll = $('#btn-pause-all');
    if (btnPauseAll) btnPauseAll.addEventListener('click', function () { setBulkMenu(false); bulkPause(false); });
    var btnResumeAll = $('#btn-resume-all');
    if (btnResumeAll) btnResumeAll.addEventListener('click', function () { setBulkMenu(false); bulkPause(true); });
    var btnExport = $('#btn-export');
    if (btnExport) btnExport.addEventListener('click', function () { setBulkMenu(false); exportCsv(); });
    var btnSupport = $('#btn-support');
    if (btnSupport) btnSupport.addEventListener('click', function () { openSupportModal(); });

    document.addEventListener('click', function (e) {
      var target = e.target;
      var closeBtn = target && target.closest ? target.closest('[data-close]') : null;
      if (closeBtn) {
        var m = closeBtn.closest('.modal');
        if (m) closeModal('#' + m.id);
        return;
      }
      if (!(target && target.closest && target.closest('#bulk-menu-wrap'))) setBulkMenu(false);
      if (target && target.classList && target.classList.contains('modal')) {
        if (target.id === 'paywall') closePayment(); else closeModal('#' + target.id);
        return;
      }
      var b = target && target.closest ? target.closest('[data-action]') : null;
      if (!b) return;
      var act = b.getAttribute('data-action');
      if (act === 'retry') fetchTargets({ manual: true });
      else if (act === 'reload') location.reload();
      else if (act === 'open-add') openAddModal();
      else if (act === 'open-telegram') openTelegramModal();
      else if (act === 'open-pay') openPayment();
      else if (act === 'use-promo-code') usePromoCode(b.getAttribute('data-code') || '');
      else if (act === 'open-support') openSupportModal();
      else if (act === 'copy-ref') {
        var refCode = String(b.getAttribute('data-code') || '');
        copyText(refCode).then(function (ok) {
          if (ok) toast('live', '📋', 'Đã sao chép mã giới thiệu', refCode);
          else toast('warn', '⚠️', 'Không sao chép được', 'Hãy chọn và sao chép mã thủ công.');
        });
      }
      else if (act === 'copy-ref-link') {
        var refLinkCode = String(b.getAttribute('data-code') || '');
        var refLink = location.origin + location.pathname + '?ref=' + encodeURIComponent(refLinkCode);
        copyText(refLink).then(function (ok) {
          if (ok) toast('live', '🔗', 'Đã sao chép link giới thiệu', 'Gửi link cho bạn bè — khi họ thanh toán, mã sẽ tự điền và bạn nhận 10% vào ví.');
          else toast('warn', '⚠️', 'Không sao chép được', 'Hãy sao chép địa chỉ trang rồi thêm ?ref=' + refLinkCode + ' thủ công.');
        });
      }
      else if (act === 'clear-filters') {
        state.filter = 'all'; state.search = ''; state.platformFilter = 'all';
        var s = $('#search'); if (s) s.value = '';
        scheduleRender();
      }
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { setBulkMenu(false); closePayment(); closeAllModals(); }
    });
    window.addEventListener('hashchange', function () { applyDeepLink(true); scheduleRender(); });
    window.addEventListener('popstate', function () { applyDeepLink(true); scheduleRender(); });
    window.addEventListener('online', function () { if (isConfigured() && !state.paywallBlocked) fetchTargets({ silent: true }); });
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden && isConfigured() && !state.paywallBlocked) {
        if (!state.paywall && isLoggedIn()) loadMemberAndTargets();
        else fetchTargets({ silent: true });
      }
      if (!document.hidden && state.payment && state.payment.code) {
        updatePayClock();
        pollPayStatus(state.payment.code);
      }
    });
  }

  /* ------------------------------------------------------------------ SW + boot */
  function registerSW() {
    if (!('serviceWorker' in navigator) || !window.isSecureContext) return;
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('./sw.js', { scope: './' }).catch(function (err) {
        console.warn('SW register failed', err);
      });
    });
  }
  function applyConfigToDom() {
    var name = String(cfg.SITE_NAME || 'CheckLive').trim() || 'CheckLive';
    var tag = String(cfg.SITE_TAGLINE || '').trim();
    document.title = name + (tag ? ' — ' + tag : '');
    var sn = $('#site-name'); if (sn) sn.textContent = name;
    var st = $('#site-tagline'); if (st) st.textContent = tag;
    var supportLink = $('#support-link');
    if (supportLink) {
      var su = String(cfg.SUPPORT_URL || '').trim();
      if (/^https?:\/\//i.test(su)) supportLink.href = su;
    }
    applyTelegramConfig();
  }
  function captureShareTarget() {
    try {
      var p = new URLSearchParams(location.search);
      if (p.get('add') === '1') state.addPending = true;
      if (p.get('share') === '1') {
        var text = [p.get('title'), p.get('text'), p.get('url')].filter(Boolean).join(' ');
        var m = text.match(/https?:\/\/[^\s<>"']+/i);
        if (m) state.sharedUrl = m[0].replace(/[),.;!?]+$/g, '');
        else state.addPending = true;
      }
    } catch (e) { /* ignore */ }
  }
  function boot() {
    initTheme();
    applyConfigToDom();
    captureRefFromUrl();
    captureShareTarget();
    var session = getSession();
    state.token = session.token;
    state.ownerUid = session.uid;
    state.ownerName = session.name;
    bindEvents();
    registerSW();
    initOneSignal();
    initInstall();

    try {
      var params = new URLSearchParams(location.search);
      var f = params.get('filter');
      if (f && ['all', 'live', 'die', 'wait', 'paused'].indexOf(f) !== -1) state.filter = f;
      var p = String(params.get('platform') || '').toLowerCase();
      if (PLATFORMS[p]) state.platformFilter = p;
    } catch (e) { /* ignore */ }

    if (!isConfigured()) {
      state.setup = true;
      setConn('connecting');
      applyUidUi();
      scheduleRender();
      return;
    }
    applyUidUi();
    setConn('connecting');
    if (isLoggedIn()) loadMemberAndTargets();
    else scheduleRender();
    startPolling();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
