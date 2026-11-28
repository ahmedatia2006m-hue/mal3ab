/* ملعب الشلة - single-page app. Plain JavaScript, no build step, no dependencies (three.js is optional). */
(function () {
  'use strict';

  var TZ = 'Africa/Cairo';
  var app = document.getElementById('app');
  var me = null;            // current user
  var offset = 0;           // server time minus device time (ms): all countdowns use SERVER time
  var cleanups = [];        // run when leaving a screen (timers, observers, 3D)
  var nextHash = null;

  /* ---------------------------------------------------------------- helpers */
  function h(tag, attrs) {
    var e = document.createElement(tag);
    var a = attrs || {};
    Object.keys(a).forEach(function (k) {
      var v = a[k];
      if (v === null || v === undefined || v === false) return;
      if (k === 'class') e.className = v;
      else if (k === 'on') Object.keys(v).forEach(function (ev) { e.addEventListener(ev, v[ev]); });
      else if (k === 'value' || k === 'checked' || k === 'disabled' || k === 'hidden') e[k] = v;
      else e.setAttribute(k, v === true ? '' : v);
    });
    for (var i = 2; i < arguments.length; i++) add(e, arguments[i]);
    return e;
  }
  function add(parent, kid) {
    if (kid === null || kid === undefined || kid === false) return;
    if (Array.isArray(kid)) { kid.forEach(function (k) { add(parent, k); }); return; }
    parent.appendChild(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  function setKids(el) {
    el.textContent = '';
    for (var i = 1; i < arguments.length; i++) add(el, arguments[i]);
  }
  function lsGet(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function lsSet(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }

  async function api(method, path, body) {
    var res = await fetch(path, {
      method: method, credentials: 'same-origin',
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined
    });
    var data = null;
    try { data = await res.json(); } catch (e) {}
    if (!res.ok) {
      var err = new Error((data && data.message) || 'حصلت مشكلة. جرّب تاني.');
      err.status = res.status; err.code = data && data.error;
      throw err;
    }
    if (data && data.server_now) offset = Date.parse(data.server_now) - Date.now();
    return data;
  }

  var toastTimer = 0;
  function toast(msg) {
    var t = document.getElementById('toast');
    t.textContent = msg; t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.hidden = true; }, 2600);
  }
  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); }
    catch (e) {
      var ta = h('textarea', { style: 'position:fixed;opacity:0;top:0' });
      ta.value = text; document.body.appendChild(ta); ta.select();
      try { document.execCommand('copy'); } catch (x) {}
      ta.remove();
    }
    toast('اتنسخ');
  }
  // Two-step button: first tap asks "sure?", second tap runs it.
  function confirmBtn(label, sureLabel, cls, fn) {
    var timer = 0, armed = false;
    var b = h('button', { class: cls, type: 'button' }, label);
    b.addEventListener('click', function () {
      if (!armed) {
        armed = true; b.textContent = sureLabel;
        timer = setTimeout(function () { armed = false; b.textContent = label; }, 3500);
        return;
      }
      clearTimeout(timer); armed = false; b.textContent = label; fn(b);
    });
    return b;
  }

  /* --------------------------------------------------- dates (Cairo time) */
  var L = 'ar-EG-u-nu-latn';
  var fmtDate = new Intl.DateTimeFormat(L, { timeZone: TZ, weekday: 'long', day: 'numeric', month: 'long' });
  var fmtWeekday = new Intl.DateTimeFormat(L, { timeZone: TZ, weekday: 'long' });
  var fmtTimeParts = new Intl.DateTimeFormat(L, { timeZone: TZ, hour: 'numeric', minute: '2-digit', hour12: true });
  var fmtYmd = new Intl.DateTimeFormat('en-CA', { timeZone: TZ });
  var fmtHm = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false });
  function fDate(iso) { return fmtDate.format(new Date(iso)).replace('،', ''); }
  function fWeekday(iso) { return fmtWeekday.format(new Date(iso)); }
  function fTime(iso) {
    var p = fmtTimeParts.formatToParts(new Date(iso));
    var g = function (t) { var x = p.filter(function (q) { return q.type === t; })[0]; return x ? x.value : ''; };
    var m = g('minute');
    return g('hour') + (m && m !== '00' ? ':' + m : '') + ' ' + g('dayPeriod');
  }
  function serverNow() { return Date.now() + offset; }
  function cairoYmd(ms) { return fmtYmd.format(new Date(ms)); }
  function cairoHm(ms) { return fmtHm.format(new Date(ms)); }
  function spotsWord(n) { return n === 1 ? 'مكان واحد' : n === 2 ? 'مكانين' : n + ' أماكن'; }
  function ago(iso) {
    var s = Math.max(0, (serverNow() - Date.parse(iso)) / 1000);
    if (s < 60) return 'دلوقتي';
    if (s < 3600) return 'من ' + Math.floor(s / 60) + ' دقيقة';
    if (s < 86400) return 'من ' + Math.floor(s / 3600) + ' ساعة';
    return fDate(iso);
  }
  function countdownText(ms) {
    var s = Math.max(0, Math.floor(ms / 1000));
    var d = Math.floor(s / 86400); s -= d * 86400;
    var hh = Math.floor(s / 3600); s -= hh * 3600;
    var mm = Math.floor(s / 60); s -= mm * 60;
    var p = function (n) { return String(n).padStart(2, '0'); };
    return (d ? d + ' يوم  ' : '') + p(hh) + ':' + p(mm) + ':' + p(s);
  }

  /* ------------------------------------------------------------------ shell */
  var ICON = {
    home: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 11l9-8 9 8"/><path d="M5 10v10h14V10"/></svg>',
    plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 8v8M8 12h8"/></svg>',
    cal: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/></svg>',
    user: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="8" r="4"/><path d="M4 21c1-4 4-6 8-6s7 2 8 6"/></svg>'
  };
  function renderShell(active) {
    var top = document.getElementById('top'), tabs = document.getElementById('tabs');
    top.hidden = tabs.hidden = !me;
    if (!me) return;
    setBadge();
    var defs = [['home', '#/', 'الرئيسية', 'home'], me.is_organizer ? ['new', '#/new', 'ماتش جديد', 'plus'] : null,
      me.is_owner ? ['owner', '#/owner', 'اليوم', 'cal'] : null, ['profile', '#/profile', 'حسابي', 'user']];
    tabs.textContent = '';
    defs.forEach(function (d) {
      if (!d) return;
      var a = h('a', { href: d[1], class: active === d[0] ? 'on' : '' }, d[2]);
      a.insertAdjacentHTML('afterbegin', ICON[d[3]]);
      tabs.appendChild(a);
    });
  }
  function setBadge() {
    var b = document.getElementById('bell-badge');
    b.hidden = !me || !me.unread;
    b.textContent = me ? (me.unread > 99 ? '99+' : me.unread) : '';
  }
  var bellTimer = setInterval(async function () {
    if (!me || document.hidden) return;
    try { var m = await api('GET', '/api/me'); me.unread = m.unread; setBadge(); } catch (e) {}
  }, 20000);

  /* ----------------------------------------------------------------- router */
  var ROUTES = [
    [/^#\/login$/, viewLogin, null],
    [/^#\/?$/, viewHome, 'home'],
    [/^#\/m\/([a-z0-9]+)$/, viewMatch, 'home'],
    [/^#\/new$/, viewNew, 'new'],
    [/^#\/share\/([a-z0-9]+)$/, viewShare, 'home'],
    [/^#\/notifications$/, viewNotifications, 'home'],
    [/^#\/profile$/, viewProfile, 'profile'],
    [/^#\/owner$/, viewOwner, 'owner']
  ];
  function go(hash) { if (location.hash === hash) route(); else location.hash = hash; }
  async function route() {
    cleanups.forEach(function (f) { try { f(); } catch (e) {} });
    cleanups = [];
    var hash = location.hash || '#/';
    if (!me) {
      try { me = await api('GET', '/api/me'); } catch (e) { me = null; }
    }
    if (!me && hash !== '#/login') { nextHash = hash; location.replace('#/login'); return; }
    if (me && hash === '#/login') { location.replace('#/'); return; }
    for (var i = 0; i < ROUTES.length; i++) {
      var m = ROUTES[i][0].exec(hash);
      if (m) {
        renderShell(ROUTES[i][2]);
        window.scrollTo(0, 0);
        try { await ROUTES[i][1].apply(null, m.slice(1)); }
        catch (e) {
          if (e.status === 401) { me = null; nextHash = hash; renderShell(); location.replace('#/login'); return; }
          setKids(app, h('div', { class: 'card stack' }, h('h2', {}, 'حصلت مشكلة'), h('p', { class: 'muted' }, e.message || ''), h('a', { class: 'btn light', href: '#/' }, 'الرئيسية')));
        }
        return;
      }
    }
    location.replace('#/');
  }
  window.addEventListener('hashchange', route);

  function everySecond(fn, ms) { var t = setInterval(fn, ms); cleanups.push(function () { clearInterval(t); }); }

  /* ------------------------------------------------------------------ login */
  function viewLogin() {
    var root = h('div', { class: 'login stack' });
    setKids(app, root);
    var phone = '', name = '';
    function step1(msg) {
      var phoneIn = h('input', { type: 'tel', id: 'phone', inputmode: 'numeric', autocomplete: 'tel', placeholder: '01012345678', dir: 'ltr', value: phone, required: true });
      var nameIn = h('input', { type: 'text', id: 'name', autocomplete: 'given-name', placeholder: 'اسمك الأول (لو أول مرة)', maxlength: '40', value: name });
      var err = h('p', { class: 'err' }, msg || '');
      var btn = h('button', { class: 'btn block', type: 'submit' }, 'ابعتلي الكود');
      var form = h('form', { class: 'stack', on: { submit: async function (ev) {
        ev.preventDefault(); err.textContent = ''; btn.disabled = true;
        phone = phoneIn.value; name = nameIn.value;
        try { var r = await api('POST', '/api/auth/request', { phone: phone, name: name }); step2(r); }
        catch (e) { err.textContent = e.message; btn.disabled = false; }
      } } },
        h('label', { class: 'field' }, 'رقم الموبايل', phoneIn),
        h('label', { class: 'field' }, 'الاسم', nameIn),
        err, btn);
      setKids(root, h('div', { class: 'logo' }, 'ملعب الشلة'), h('p', { class: 'muted' }, 'احجز مكانك في ماتش الكورة مع الشلة.'), h('div', { class: 'card' }, form));
    }
    function step2(r) {
      var codeIn = h('input', { type: 'text', id: 'code', inputmode: 'numeric', maxlength: '6', autocomplete: 'one-time-code', placeholder: '------', dir: 'ltr', required: true });
      var org = h('input', { type: 'checkbox', id: 'role-org' }), own = h('input', { type: 'checkbox', id: 'role-own' }), consent = h('input', { type: 'checkbox', id: 'consent' });
      var err = h('p', { class: 'err' });
      var btn = h('button', { class: 'btn block', type: 'submit' }, 'ادخل');
      var form = h('form', { class: 'stack', on: { submit: async function (ev) {
        ev.preventDefault(); err.textContent = '';
        if (r.new_user && !consent.checked) { err.textContent = 'لازم توافق على الشرط الأول.'; return; }
        btn.disabled = true;
        try {
          me = await api('POST', '/api/auth/verify', { phone: r.phone, code: codeIn.value, name: name, consent: consent.checked, organizer: org.checked, owner: own.checked });
          var to = nextHash || '#/'; nextHash = null; location.hash = to; route();
        } catch (e) { err.textContent = e.message; btn.disabled = false; }
      } } },
        h('div', { class: 'mockcode' }, h('span', { class: 'muted small' }, 'الكود التجريبي بتاعك (مفيش رسايل SMS دلوقتي)'), h('b', {}, r.mock_code)),
        h('label', { class: 'field' }, 'اكتب الكود', codeIn),
        r.new_user ? h('div', { class: 'stack' },
          h('label', { class: 'check' }, org, 'هنظّم ماتشات'),
          h('label', { class: 'check' }, own, 'عندي ملعب'),
          h('label', { class: 'check' }, consent, 'موافق إن ملعب الشلة يحفظ اسمي ورقم موبايلي عشان تنظيم الماتشات. اللاعبين التانيين بيشوفوا اسمي الأول (أو لقبي) وصورتي بس. رقمي بيظهر لمنظم الماتش وصاحب الملعب بس.')) : null,
        err, btn,
        h('button', { class: 'btn light', type: 'button', on: { click: function () { step1(); } } }, 'غيّر الرقم'));
      setKids(root, h('div', { class: 'logo' }, 'ملعب الشلة'), h('div', { class: 'card' }, form));
      codeIn.focus();
    }
    step1();
  }

  /* ------------------------------------------------------------------- home */
  function stateChip(c) {
    if (c.state === 'cancelled') return h('span', { class: 'chip bad' }, 'اتلغى');
    if (c.state === 'not_open') return h('span', { class: 'chip off' }, 'لسه مفتحش');
    if (c.state === 'full') return h('span', { class: 'chip full' }, 'الماتش كمل');
    return h('span', { class: 'chip' }, 'فاضل ' + spotsWord(c.max_players - c.confirmed));
  }
  function matchCard(c) {
    return h('a', { class: 'card mcard stack', href: '#/m/' + c.code },
      h('div', { class: 'row between' }, h('span', { class: 't' }, c.pitch_name), h('span', { class: 'row' }, c.is_demo ? h('span', { class: 'chip demo' }, 'تجريبي') : null, stateChip(c))),
      h('div', { class: 'meta' }, fDate(c.starts_at) + ' · ' + fTime(c.starts_at)),
      h('div', { class: 'row between' },
        h('span', { class: 'meta' }, c.confirmed + ' / ' + c.max_players + ' مسجّلين' + (c.waiting ? ' · ' + c.waiting + ' في الانتظار' : '')),
        c.my_status === 'confirmed' ? h('span', { class: 'chip' }, 'أنت مسجّل') : c.my_status === 'waiting' ? h('span', { class: 'chip wait' }, 'أنت في الانتظار') : null));
  }
  async function viewHome() {
    var d = await api('GET', '/api/home');
    var anyDemo = d.mine.concat(d.open, d.organized).some(function (c) { return c.is_demo; });
    setKids(app,
      anyDemo ? h('div', { class: 'demo-banner' }, 'فيه ماتشات ولاعبين تجريبيين للتجربة بس.') : null,
      h('h2', { class: 'sec-title' }, 'ماتشاتي'),
      d.mine.length ? d.mine.map(matchCard) : h('div', { class: 'card muted' }, 'لسه مسجلتش في أي ماتش جاي.'),
      h('h2', { class: 'sec-title' }, 'ماتشات مفتوحة'),
      d.open.length ? d.open.map(matchCard) : h('div', { class: 'card muted' }, 'مفيش ماتشات جديدة دلوقتي.'),
      me.is_organizer ? [h('h2', { class: 'sec-title' }, 'ماتشاتي كمنظم'),
        d.organized.length ? d.organized.map(matchCard) : h('div', { class: 'card muted' }, 'لسه منظمتش ماتشات جاية.'),
        h('a', { class: 'btn', href: '#/new' }, 'ماتش جديد')] : null);
  }

  /* ----------------------------------------------------------- create match */
  async function viewNew() {
    if (!me.is_organizer) {
      setKids(app, h('div', { class: 'card stack' }, h('h2', {}, 'ماتش جديد'), h('p', { class: 'muted' }, 'لازم تفعّل حساب منظم الأول من صفحة حسابي.'), h('a', { class: 'btn', href: '#/profile' }, 'حسابي')));
      return;
    }
    var pitches = (await api('GET', '/api/pitches')).items;
    var now = serverNow();
    var tomorrow = cairoYmd(now + 86400000);
    var oh = new Date(now + 3600000);
    var sel = h('select', { id: 'pitch' }, pitches.map(function (p) { return h('option', { value: p.id }, p.name); }), h('option', { value: 'other' }, 'ملعب تاني (هكتب الاسم)'));
    var nameIn = h('input', { type: 'text', id: 'pitch-name', maxlength: '60', placeholder: 'اسم الملعب' });
    var nameField = h('label', { class: 'field' }, 'اسم الملعب', nameIn);
    function syncName() { nameField.hidden = sel.value !== 'other'; }
    sel.addEventListener('change', syncName);
    if (!pitches.length) sel.value = 'other';
    syncName();
    var date = h('input', { type: 'date', id: 'date', value: tomorrow, required: true });
    var time = h('input', { type: 'time', id: 'time', value: '21:00', required: true });
    var maxp = h('input', { type: 'number', id: 'max', min: '2', max: '30', value: '10', required: true, inputmode: 'numeric' });
    var price = h('input', { type: 'number', id: 'price', min: '0', value: '0', inputmode: 'numeric' });
    var od = h('input', { type: 'date', id: 'od', value: cairoYmd(oh.getTime()), required: true });
    var ot = h('input', { type: 'time', id: 'ot', value: cairoHm(oh.getTime()).slice(0, 2) + ':00', required: true });
    var err = h('p', { class: 'err' });
    var btn = h('button', { class: 'btn block', type: 'submit' }, 'اعمل الماتش');
    var form = h('form', { class: 'card stack', on: { submit: async function (ev) {
      ev.preventDefault(); err.textContent = ''; btn.disabled = true;
      try {
        var body = { date: date.value, time: time.value, max_players: maxp.value, price: price.value, opens_date: od.value, opens_time: ot.value };
        if (sel.value === 'other') body.pitch_name = nameIn.value; else body.pitch_id = Number(sel.value);
        var r = await api('POST', '/api/matches', body);
        go('#/share/' + r.code);
      } catch (e) { err.textContent = e.message; btn.disabled = false; }
    } } },
      h('label', { class: 'field' }, 'الملعب', sel), nameField,
      h('div', { class: 'grid2' }, h('label', { class: 'field' }, 'تاريخ الماتش', date), h('label', { class: 'field' }, 'الساعة', time)),
      h('div', { class: 'grid2' }, h('label', { class: 'field' }, 'أقصى عدد لاعبين', maxp), h('label', { class: 'field' }, 'السعر للاعب (للعلم بس)', price)),
      h('div', { class: 'grid2' }, h('label', { class: 'field' }, 'التسجيل يفتح يوم', od), h('label', { class: 'field' }, 'الساعة', ot)),
      h('p', { class: 'muted small' }, 'كل المواعيد بتوقيت القاهرة.'), err, btn);
    setKids(app, h('h1', {}, 'ماتش جديد'), form);
  }

  /* ----------------------------------------------------------- share screen */
  async function viewShare(code) {
    var d = await api('GET', '/api/matches/' + code);
    var link = location.origin + '/#/m/' + code;
    var msg = 'ماتش الكورة يوم ' + fWeekday(d.starts_at) + ' ' + fTime(d.starts_at) + ' في ' + d.pitch_name +
      '. التسجيل بيفتح ' + fWeekday(d.registration_opens_at) + ' ' + fTime(d.registration_opens_at) + '. الرابط: ' + link;
    var again = d.is_organizer ? confirmBtn('كرر الماتش الأسبوع الجاي', 'متأكد؟ هيتعمل ماتش جديد', 'btn light block', async function () {
      try { var r = await api('POST', '/api/matches/' + code + '/repeat'); toast('اتعمل ماتش الأسبوع الجاي'); go('#/share/' + r.code); }
      catch (e) { toast(e.message); }
    }) : null;
    setKids(app,
      h('h1', {}, 'الماتش اتعمل'),
      h('div', { class: 'card stack' },
        h('h2', {}, 'الرسالة (انسخها وابعتها في الجروب)'),
        h('div', { class: 'sharebox' }, msg),
        h('button', { class: 'btn block', on: { click: function () { copyText(msg); } } }, 'انسخ الرسالة'),
        h('div', { class: 'sharebox', dir: 'ltr' }, link),
        h('button', { class: 'btn light block', on: { click: function () { copyText(link); } } }, 'انسخ الرابط بس')),
      h('div', { class: 'card stack' }, h('a', { class: 'btn block', href: '#/m/' + code }, 'افتح صفحة الماتش'), again));
  }

  /* ------------------------------------------------------------ match page */
  async function viewMatch(code) {
    var data;
    try { data = await api('GET', '/api/matches/' + code); }
    catch (e) {
      if (e.status === 404) { setKids(app, h('div', { class: 'card stack' }, h('h2', {}, 'الماتش ده مش موجود'), h('p', { class: 'muted' }, 'اتأكد من الرابط.'), h('a', { class: 'btn light', href: '#/' }, 'الرئيسية'))); return; }
      throw e;
    }
    var slotOf = new Map(), prevIds = null, lastJson = '', busy = false;
    var pitch = null, view = 'list', inView = true, can3d = false, note3d = '';
    var staff = data.is_organizer || data.is_pitch_owner;

    var head = h('div', { class: 'card stack' });
    var status = h('div', { class: 'card stack' });
    var actions = h('div', { class: 'card stack' });
    var b3d = h('button', { type: 'button', id: 'b3d', 'aria-pressed': 'false' }, 'عرض ثلاثي الأبعاد');
    var blist = h('button', { type: 'button', id: 'blist', 'aria-pressed': 'true' }, 'قايمة');
    var toggle = h('div', { class: 'toggle', role: 'group', 'aria-label': 'طريقة العرض' }, b3d, blist);
    var noteEl = h('p', { class: 'muted small', hidden: true });
    var canvas = h('canvas', { tabindex: '0', 'aria-label': 'ملعب خماسي ثلاثي الأبعاد. اسحب أو استخدم الأسهم عشان تلف الملعب.' });
    var fullBadge = h('div', { class: 'full-badge', hidden: true }, h('span', {}, 'الماتش كمل'));
    var stage = h('div', { class: 'stage' }, canvas, fullBadge, h('div', { class: 'hint' }, 'اسحب يمين وشمال عشان تلف الملعب'));
    var waitLine = h('p', { class: 'muted small', style: 'text-align:center', hidden: true });
    var v3d = h('section', { class: 'stack', hidden: true }, stage,
      h('div', { class: 'legend' }, h('span', {}, h('i', { style: 'background:var(--team-a)' }), 'الفريق الأصفر'), h('span', {}, h('i', { style: 'background:var(--team-b)' }), 'الفريق الأزرق')), waitLine);
    var vlist = h('section', { class: 'card stack' });
    var orgBox = h('div', { class: 'card stack' });
    setKids(app, head, status, actions, toggle, noteEl, v3d, vlist, orgBox);

    /* ---- 3D plumbing ---- */
    function webglReady() { return !!(window.Pitch3D && window.Pitch3D.supported()); }
    function fallback(msg) {
      can3d = false; b3d.disabled = true; noteEl.hidden = false; noteEl.textContent = msg;
      if (pitch) { pitch.destroy(); pitch = null; }
      setView('list');
    }
    function names(confirmed) {
      var ids = new Set(confirmed.map(function (p) { return p.user_id; }));
      slotOf.forEach(function (_, id) { if (!ids.has(id)) slotOf.delete(id); });
      var used = new Set(slotOf.values());
      confirmed.forEach(function (p) {
        if (!slotOf.has(p.user_id)) { var i = 0; while (used.has(i)) i++; slotOf.set(p.user_id, i); used.add(i); }
      });
      var out = new Array(data.max_players).fill(null);
      confirmed.forEach(function (p) { out[slotOf.get(p.user_id)] = p.name; });
      return out;
    }
    function initPitch() {
      try {
        pitch = window.Pitch3D.create(canvas, stage, data.max_players);
        pitch.onLost(function () { pitch = null; fallback('العرض ثلاثي الأبعاد وقف على جهازك، رجعنا للقايمة.'); });
        pitch.setSlots(names(data.confirmed));
        pitch.setFull(data.confirmed_count >= data.max_players);
        if (document.fonts && document.fonts.load) document.fonts.load('700 34px Cairo').then(function () { if (pitch) pitch.relabelAll(); }).catch(function () {});
      } catch (e) { pitch = null; fallback('العرض ثلاثي الأبعاد مش مدعوم على جهازك، فبنعرض القايمة.'); }
    }
    function activePitch() {
      if (!pitch) return;
      if (view === '3d' && inView && !document.hidden) pitch.start(); else pitch.stop();
    }
    function setView(v) {
      if (v === '3d' && !can3d) v = 'list';
      view = v;
      v3d.hidden = v !== '3d'; vlist.hidden = v !== 'list';
      b3d.setAttribute('aria-pressed', String(v === '3d')); blist.setAttribute('aria-pressed', String(v === 'list'));
      if (v === '3d' && !pitch) initPitch();
      if (v === '3d' && pitch) { pitch.setSlots(names(data.confirmed)); pitch.setFull(data.confirmed_count >= data.max_players); }
      activePitch();
    }
    b3d.addEventListener('click', function () { setView('3d'); lsSet('mes-view', '3d'); });
    blist.addEventListener('click', function () { setView('list'); lsSet('mes-view', 'list'); });
    var io = null;
    if (window.IntersectionObserver) { io = new IntersectionObserver(function (en) { inView = en[0].isIntersecting; activePitch(); }, { threshold: 0.05 }); io.observe(stage); }
    document.addEventListener('visibilitychange', activePitch);
    cleanups.push(function () { if (io) io.disconnect(); document.removeEventListener('visibilitychange', activePitch); if (pitch) pitch.destroy(); pitch = null; });

    if (!webglReady()) { can3d = false; b3d.disabled = true; noteEl.hidden = false; noteEl.textContent = 'العرض ثلاثي الأبعاد مش مدعوم على جهازك، فبنعرض القايمة.'; }
    else if (data.max_players > window.Pitch3D.MAX_3D) { can3d = false; b3d.disabled = true; noteEl.hidden = false; noteEl.textContent = 'العرض ثلاثي الأبعاد متاح لحد ' + window.Pitch3D.MAX_3D + ' لاعب.'; }
    else can3d = true;

    /* ---- renderers ---- */
    function renderHead(d) {
      setKids(head,
        h('div', { class: 'row between' }, h('h1', {}, d.pitch_name), d.is_demo ? h('span', { class: 'chip demo' }, 'تجريبي') : null),
        h('div', {}, fDate(d.starts_at) + ' · الساعة ' + fTime(d.starts_at)),
        d.pitch_address ? h('div', { class: 'muted' }, d.pitch_address) : null,
        h('div', { class: 'muted' }, 'السعر على اللاعب: ' + (d.price ? d.price + ' جنيه' : 'مجاني') + ' (للعلم بس)'),
        h('div', { class: 'muted' }, 'المنظم: ' + d.organizer_name + (d.organizer_phone ? ' · ' : ''), d.organizer_phone ? h('span', { dir: 'ltr' }, d.organizer_phone) : null),
        h('div', { class: 'muted' }, 'التسجيل بيفتح: ' + fDate(d.registration_opens_at) + ' · ' + fTime(d.registration_opens_at)),
        d.owner_confirmed && d.status !== 'cancelled' ? h('span', { class: 'chip' }, 'صاحب الملعب أكّد الحجز') : null);
    }
    var cdEl = h('div', { class: 'countdown', 'aria-live': 'off' });
    var cdBox = h('div', { class: 'stack' }, h('div', { class: 'muted', style: 'text-align:center' }, 'التسجيل هيفتح بعد'), cdEl);
    function renderStatus(d) {
      var bars = [];
      for (var i = 0; i < d.max_players; i++) bars.push(h('i', { class: i < d.confirmed_count ? 'on' : '' }));
      var chip = d.state === 'cancelled' ? h('span', { class: 'chip bad' }, 'اتلغى') : d.state === 'not_open' ? h('span', { class: 'chip off' }, 'لسه مفتحش')
        : d.state === 'full' ? h('span', { class: 'chip full' }, 'الماتش كمل') : h('span', { class: 'chip' }, 'مفتوح للتسجيل');
      setKids(status,
        h('div', { class: 'row between' },
          h('div', {}, h('div', { class: 'bignum' }, h('bdi', { dir: 'ltr' }, d.confirmed_count + ' / ' + d.max_players)), h('div', { class: 'muted small' }, d.spots_left ? 'فاضل ' + spotsWord(d.spots_left) : 'مفيش أماكن فاضية' + (d.waiting_count ? ' · ' + d.waiting_count + ' في الانتظار' : ''))),
          chip),
        h('div', { class: 'progress', 'aria-hidden': 'true' }, bars),
        d.state === 'not_open' ? cdBox : null);
      tick();
    }
    function tick() {
      if (data.state !== 'not_open') return;
      var rem = Date.parse(data.registration_opens_at) - serverNow();
      cdEl.textContent = countdownText(rem);
      if (rem <= 0 && !busy) refresh(true);   // the SERVER decides when registration is open
    }
    function showErr(msg) { toast(msg); }
    async function act(fn) {
      if (busy) return; busy = true;
      try { await fn(); } catch (e) { showErr(e.message); refresh(true); }
      busy = false;
    }
    function renderActions(d) {
      var started = Date.parse(d.starts_at) <= serverNow();
      var main;
      if (d.status === 'cancelled') main = h('button', { class: 'btn block', disabled: true }, 'الماتش اتلغى');
      else if (started) main = h('button', { class: 'btn block', disabled: true }, 'الماتش بدأ');
      else if (d.my_status) main = h('button', { class: 'btn ghost block', on: { click: function () { act(async function () {
        var r = await api('POST', '/api/matches/' + code + '/cancel'); toast('اتلغى تسجيلك'); update(r.match);
      }); } } }, 'الغي تسجيلي');
      else if (d.state === 'not_open') main = h('button', { class: 'btn block', disabled: true }, 'سجّل');
      else main = h('button', { class: 'btn block', on: { click: function () { act(async function () {
        var r = await api('POST', '/api/matches/' + code + '/register'); toast(r.status === 'waiting' ? 'اتحطيت في قايمة الانتظار' : 'اتسجلت!'); update(r.match);
      }); } } }, 'سجّل');
      var hint = d.my_status === 'confirmed' ? 'تسجيلك مؤكد.' : d.my_status === 'waiting' ? 'أنت في قايمة الانتظار رقم ' + d.my_waiting_pos + '. لو حد لغى هتتنقل لوحدك.'
        : d.state === 'full' && !started ? 'الماتش كامل. لو سجلت هتتحط في قايمة الانتظار.' : d.state === 'not_open' ? 'الزرار هيشتغل أول ما التسجيل يفتح.' : '';
      var remind = d.status !== 'cancelled' && !started ? [
        h('button', { class: 'btn light block', on: { click: function () { act(async function () {
          var r = await api('POST', '/api/matches/' + code + '/subscribe', { on: !data.subscribed });
          data.subscribed = r.subscribed; toast(r.subscribed ? 'هنفكّرك قبل ما التسجيل يفتح' : 'اتلغى التذكير'); renderActions(data);
        }); } } }, d.subscribed ? 'هفكّرك ✓ (اضغط للإلغاء)' : 'ذكّرني'),
        h('p', { class: 'muted small' }, d.state === 'not_open' ? 'هيجيلك تنبيه قبل ما التسجيل يفتح بـ 5 دقايق.' : 'التنبيه بيتبعت قبل فتح التسجيل بـ 5 دقايق.')] : null;
      setKids(actions, main, hint ? h('p', { class: 'muted', style: 'margin:0' }, hint) : null, remind);
    }
    function avatar(p) {
      return h('span', { class: 'avatar' }, p.has_photo ? h('img', { src: '/photo/' + p.user_id + '?v=' + p.photo_v, alt: '', loading: 'lazy' }) : (p.name || '?').slice(0, 1));
    }
    function removeBtn(p) {
      return confirmBtn('شيل', 'متأكد؟', 'btn ghost sm', function () { act(async function () {
        var r = await api('POST', '/api/matches/' + code + '/remove', { user_id: p.user_id }); toast('اتشال ' + p.name); update(r.match);
      }); });
    }
    function row(p, idx, isWait, d) {
      var fresh = prevIds && !prevIds.has(p.user_id);
      var teams = !isWait && can3d && window.Pitch3D ? window.Pitch3D.layout(d.max_players) : null;
      var s = slotOf.get(p.user_id);
      return h('li', { class: (p.is_me ? 'me ' : '') + (fresh ? 'pop' : '') },
        h('span', { class: 'n' }, String(idx + 1)),
        teams && s !== undefined && teams[s] ? h('span', { class: 'dot', style: 'background:' + (teams[s].team ? 'var(--team-b)' : 'var(--team-a)') }) : null,
        avatar(p),
        h('span', { class: 'who' }, p.name, p.is_me ? ' (أنت)' : ''),
        p.phone ? h('span', { class: 'tel' }, p.phone) : null,
        d.is_organizer ? removeBtn(p) : null);
    }
    function renderList(d) {
      var rows = [];
      for (var i = 0; i < d.max_players; i++) {
        var p = d.confirmed[i];
        rows.push(p ? row(p, i, false, d) : h('li', { class: 'empty' }, h('span', { class: 'n' }, String(i + 1)), h('span', { class: 'who' }, 'مكان فاضي')));
      }
      setKids(vlist,
        h('h2', {}, 'اللاعبين المؤكدين'), h('ul', { class: 'plist' }, rows),
        d.waiting.length ? [h('h2', { style: 'margin-top:8px' }, 'قايمة الانتظار'), h('ul', { class: 'plist' }, d.waiting.map(function (p, i) { return row(p, i, true, d); }))] : null,
        staff ? h('p', { class: 'muted small' }, 'الأرقام دي ظاهرة ليك بس' + (d.is_organizer ? ' (كمنظم).' : ' (كصاحب ملعب).')) : null);
      prevIds = new Set(d.confirmed.concat(d.waiting).map(function (p) { return p.user_id; }));
    }
    function renderOrg(d) {
      if (!d.is_organizer) { orgBox.hidden = true; return; }
      orgBox.hidden = false;
      setKids(orgBox, h('h2', {}, 'أدوات المنظم'),
        h('a', { class: 'btn light block', href: '#/share/' + code }, 'رسالة المشاركة والرابط'),
        confirmBtn('كرر الماتش الأسبوع الجاي', 'متأكد؟ هيتعمل ماتش جديد', 'btn light block', function () { act(async function () {
          var r = await api('POST', '/api/matches/' + code + '/repeat'); toast('اتعمل ماتش الأسبوع الجاي'); go('#/share/' + r.code);
        }); }));
    }
    function update(d) {
      data = d; busy = false;
      var full = d.confirmed_count >= d.max_players;
      renderHead(d); renderStatus(d); renderActions(d); renderList(d); renderOrg(d);
      stage.classList.toggle('full', full); fullBadge.hidden = !full;
      waitLine.hidden = !d.waiting_count;
      waitLine.textContent = d.waiting_count ? 'في قايمة الانتظار: ' + d.waiting_count + ' (أسماءهم في عرض القايمة)' : '';
      if (pitch) { pitch.setSlots(names(d.confirmed)); pitch.setFull(full); }
      else names(d.confirmed);
    }
    async function refresh(force) {
      if (document.hidden && !force) return;
      try {
        var d = await api('GET', '/api/matches/' + code);
        var j = JSON.stringify(Object.assign({}, d, { server_now: 0 }));
        if (j !== lastJson) { lastJson = j; update(d); }
      } catch (e) { if (e.status === 401) route(); }
    }

    lastJson = JSON.stringify(Object.assign({}, data, { server_now: 0 }));
    names(data.confirmed);
    update(data);
    var pref = lsGet('mes-view');
    setView(can3d ? (pref ? pref : (staff ? 'list' : '3d')) : 'list');
    everySecond(tick, 1000);
    everySecond(function () { refresh(false); }, 3000);   // live updates: registrations and cancellations appear for everyone
  }

  /* ---------------------------------------------------------- notifications */
  async function viewNotifications() {
    var d = await api('GET', '/api/notifications');
    me.unread = d.unread; setBadge();
    var mute = h('input', { type: 'checkbox', id: 'mute', checked: me.mute_reminders, on: { change: async function () {
      try { me = Object.assign(me, await saveMe({ mute_reminders: mute.checked })); toast(me.mute_reminders ? 'التذكيرات اتكتمت' : 'التذكيرات شغالة'); }
      catch (e) { toast(e.message); mute.checked = !mute.checked; }
    } } });
    var list = d.items.length ? d.items.map(function (n) {
      return h('a', { class: 'card notif stack' + (n.read_at ? '' : ' unread'), href: '#/m/' + n.code, on: { click: function () { if (!n.read_at) api('POST', '/api/notifications/read', { id: n.id }).catch(function () {}); } } },
        h('div', {}, n.body), h('div', { class: 'when' }, ago(n.sent_at) + (n.read_at ? '' : ' · جديد')));
    }) : h('div', { class: 'card muted' }, 'مفيش تنبيهات لسه.');
    setKids(app,
      h('div', { class: 'row between' }, h('h1', {}, 'التنبيهات'),
        d.unread ? h('button', { class: 'btn light sm', on: { click: async function () { await api('POST', '/api/notifications/read', { all: true }); me.unread = 0; route(); } } }, 'علّم الكل كمقروء') : null),
      h('div', { class: 'card' }, h('label', { class: 'check' }, mute, h('span', {}, 'اكتم كل التذكيرات', h('br'), h('span', { class: 'muted small' }, 'تنبيهات تأكيد التسجيل والنقل من الانتظار هتفضل توصلك.')))),
      list);
  }

  /* ---------------------------------------------------------------- profile */
  function saveMe(patch) {
    var body = { name: me.name, nickname: me.nickname, area: me.area, is_organizer: me.is_organizer, is_owner: me.is_owner, mute_reminders: me.mute_reminders };
    return api('PUT', '/api/me', Object.assign(body, patch));
  }
  function resizePhoto(file) {
    return new Promise(function (resolve, reject) {
      var img = new Image();
      var url = URL.createObjectURL(file);
      img.onload = function () {
        var s = 160, c = document.createElement('canvas'); c.width = c.height = s;
        var g = c.getContext('2d'), m = Math.min(img.width, img.height);
        g.drawImage(img, (img.width - m) / 2, (img.height - m) / 2, m, m, 0, 0, s, s);
        URL.revokeObjectURL(url); resolve(c.toDataURL('image/jpeg', 0.82));
      };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('الصورة مش مفهومة.')); };
      img.src = url;
    });
  }
  async function viewProfile() {
    me = await api('GET', '/api/me');
    renderShell('profile');
    var name = h('input', { type: 'text', id: 'p-name', maxlength: '40', value: me.name, required: true });
    var nick = h('input', { type: 'text', id: 'p-nick', maxlength: '20', value: me.nickname, placeholder: 'اختياري' });
    var area = h('input', { type: 'text', id: 'p-area', maxlength: '40', value: me.area, placeholder: 'مثلًا: الزقازيق' });
    var org = h('input', { type: 'checkbox', id: 'p-org', checked: me.is_organizer });
    var own = h('input', { type: 'checkbox', id: 'p-own', checked: me.is_owner });
    var mute = h('input', { type: 'checkbox', id: 'p-mute', checked: me.mute_reminders });
    var err = h('p', { class: 'err' });
    var av = h('span', { class: 'avatar lg' });
    function paintAvatar() { setKids(av, me.has_photo ? h('img', { src: '/photo/' + me.id + '?v=' + me.photo_v, alt: '' }) : (me.nickname || me.name).slice(0, 1)); }
    paintAvatar();
    var file = h('input', { type: 'file', accept: 'image/*', hidden: true, on: { change: async function () {
      if (!file.files[0]) return;
      try { me = await api('PUT', '/api/me/photo', { data: await resizePhoto(file.files[0]) }); paintAvatar(); toast('الصورة اتحفظت'); } catch (e) { toast(e.message); }
    } } });
    var delBox = h('div', { class: 'stack', hidden: true },
      h('p', { class: 'err' }, 'هنمسح حسابك وتسجيلاتك وتنبيهاتك وأي ماتشات انت منظمها وأي ملاعب ضفتها. ده مش بيرجع.'),
      h('div', { class: 'row' },
        h('button', { class: 'btn danger', type: 'button', on: { click: async function () { try { await api('DELETE', '/api/me'); me = null; renderShell(); location.hash = '#/login'; route(); } catch (e) { toast(e.message); } } } }, 'أيوه، امسح كل حاجة'),
        h('button', { class: 'btn light', type: 'button', on: { click: function () { delBox.hidden = true; } } }, 'لأ')));
    var form = h('form', { class: 'card stack', on: { submit: async function (ev) {
      ev.preventDefault(); err.textContent = '';
      try { me = await saveMe({ name: name.value, nickname: nick.value, area: area.value, is_organizer: org.checked, is_owner: own.checked, mute_reminders: mute.checked }); renderShell('profile'); paintAvatar(); toast('اتحفظ'); }
      catch (e) { err.textContent = e.message; }
    } } },
      h('div', { class: 'row' }, av, h('div', { class: 'stack' }, h('button', { class: 'btn light sm', type: 'button', on: { click: function () { file.click(); } } }, 'غيّر الصورة (اختياري)'),
        me.has_photo ? h('button', { class: 'btn ghost sm', type: 'button', on: { click: async function () { me = await api('PUT', '/api/me/photo', { data: null }); paintAvatar(); } } }, 'شيل الصورة') : null), file),
      h('label', { class: 'field' }, 'الاسم', name),
      h('label', { class: 'field' }, 'اللقب', nick),
      h('label', { class: 'field' }, 'المنطقة', area),
      h('div', { class: 'card', style: 'background:var(--green-50)' }, h('div', { class: 'muted' }, 'عدد الماتشات اللي اشتركت فيها'), h('div', { class: 'bignum' }, String(me.matches_joined))),
      h('label', { class: 'check' }, org, 'بنظّم ماتشات'),
      h('label', { class: 'check' }, own, 'عندي ملعب'),
      h('label', { class: 'check' }, mute, 'اكتم كل التذكيرات'),
      h('p', { class: 'muted small' }, 'اللاعبين التانيين بيشوفوا لقبك (أو اسمك الأول) وصورتك بس. رقمك مبيظهرش غير لمنظم الماتش وصاحب الملعب بتاعه.'),
      err, h('button', { class: 'btn block', type: 'submit' }, 'احفظ'));
    setKids(app, h('h1', {}, 'حسابي'), h('p', { class: 'muted', dir: 'ltr', style: 'text-align:start;margin:0' }, me.phone), form,
      h('div', { class: 'card stack' },
        h('button', { class: 'btn light block', type: 'button', on: { click: async function () { await api('POST', '/api/auth/logout'); me = null; renderShell(); location.hash = '#/login'; route(); } } }, 'اخرج'),
        h('button', { class: 'btn ghost block', type: 'button', on: { click: function () { delBox.hidden = false; } } }, 'امسح حسابي وبياناتي'), delBox));
  }

  /* ------------------------------------------------------ pitch owner: today */
  async function viewOwner() {
    if (!me.is_owner) {
      setKids(app, h('div', { class: 'card stack' }, h('h2', {}, 'اليوم'), h('p', { class: 'muted' }, 'الصفحة دي لأصحاب الملاعب. فعّل "عندي ملعب" من صفحة حسابي.'), h('a', { class: 'btn', href: '#/profile' }, 'حسابي')));
      return;
    }
    var date = cairoYmd(serverNow());
    var dateIn = h('input', { type: 'date', id: 'day', value: date, on: { change: function () { date = dateIn.value || date; load(); } } });
    var out = h('div', { class: 'stack' });
    var pitchBox = h('div', { class: 'card stack' });
    var summary = '';
    var copyBtn = h('button', { class: 'btn block', type: 'button', on: { click: function () { copyText(summary); } } }, 'انسخ ملخص اليوم');
    setKids(app, h('h1', {}, 'اليوم'), h('div', { class: 'card stack' }, h('label', { class: 'field' }, 'اختار اليوم', dateIn), copyBtn), out, pitchBox);

    function stateChipOwner(s) { return s === 'open' ? h('span', { class: 'chip' }, 'مفتوح للتسجيل') : s === 'full' ? h('span', { class: 'chip full' }, 'مكتمل') : s === 'not_open' ? h('span', { class: 'chip off' }, 'لسه مفتحش') : h('span', { class: 'chip bad' }, 'اتلغى'); }
    async function doAct(fn, okMsg) { try { await fn(); if (okMsg) toast(okMsg); load(); } catch (e) { toast(e.message); } }
    function matchSlot(m) {
      return h('div', { class: 'slot' },
        h('div', { class: 'time' }, fTime(m.starts_at)),
        h('div', { class: 'grow stack', style: 'gap:6px' },
          h('div', { class: 'row between' }, h('b', {}, m.organizer_name), h('span', { class: 'row' }, m.is_demo ? h('span', { class: 'chip demo' }, 'تجريبي') : null, stateChipOwner(m.state))),
          h('div', { class: 'muted' }, h('span', { dir: 'ltr' }, m.organizer_phone), ' · ' + m.confirmed + ' / ' + m.max_players + ' مسجّلين' + (m.waiting ? ' · ' + m.waiting + ' انتظار' : '')),
          m.owner_confirmed && m.state !== 'cancelled' ? h('span', { class: 'chip' }, 'الحجز متأكد') : null,
          h('div', { class: 'acts' },
            m.state === 'cancelled' ? null : h('button', { class: 'btn sm', type: 'button', on: { click: function () { doAct(function () { return api('POST', '/api/owner/matches/' + m.code + '/confirm', { on: !m.owner_confirmed }); }, m.owner_confirmed ? 'اتلغى التأكيد' : 'الحجز اتأكد'); } } }, m.owner_confirmed ? 'الغي التأكيد' : 'أكّد الحجز'),
            m.state === 'cancelled' ? null : confirmBtn('إلغاء الماتش', 'تأكيد الإلغاء؟', 'btn ghost sm', function () { doAct(function () { return api('POST', '/api/owner/matches/' + m.code + '/cancel'); }, 'الماتش اتلغى'); }),
            h('a', { class: 'btn light sm', href: '#/m/' + m.code }, 'افتح'))));
    }
    function blockSlot(b) {
      return h('div', { class: 'slot' }, h('div', { class: 'time' }, fTime(b.starts_at)),
        h('div', { class: 'grow row between' }, h('span', { class: 'chip off' }, 'الساعة مقفولة'),
          h('button', { class: 'btn light sm', type: 'button', on: { click: function () { doAct(function () { return api('POST', '/api/owner/blocks/' + b.id + '/delete'); }, 'الساعة اتفتحت'); } } }, 'افتحها')));
    }
    function pitchGroup(g) {
      var t = h('input', { type: 'time', value: '21:00', 'aria-label': 'ساعة القفل' });
      return h('div', { class: 'card stack' }, h('h2', {}, g.pitch_name),
        g.items.length ? g.items.map(function (i) { return i.kind === 'block' ? blockSlot(i) : matchSlot(i); }) : h('p', { class: 'muted', style: 'margin:0' }, 'مفيش ماتشات في اليوم ده.'),
        h('div', { class: 'row' }, h('div', { class: 'grow' }, t),
          h('button', { class: 'btn light sm', type: 'button', on: { click: function () { doAct(function () { return api('POST', '/api/owner/blocks', { pitch_id: g.pitch_id, date: date, time: t.value }); }, 'الساعة اتقفلت'); } } }, 'اقفل ساعة')));
    }
    async function load() {
      var r = await api('GET', '/api/owner/day?date=' + encodeURIComponent(date));
      summary = r.summary;
      setKids(out, r.groups.length ? r.groups.map(pitchGroup) : h('div', { class: 'card muted' }, 'ضيف ملعب الأول من تحت.'));
      renderPitches();
    }
    async function renderPitches() {
      var list = (await api('GET', '/api/owner/pitches')).items;
      var n = h('input', { type: 'text', id: 'pn', maxlength: '60', placeholder: 'اسم الملعب', required: true });
      var a = h('input', { type: 'text', id: 'pa', maxlength: '120', placeholder: 'العنوان' });
      var p = h('input', { type: 'number', id: 'pp', min: '0', placeholder: 'سعر الساعة', inputmode: 'numeric' });
      var form = h('form', { class: 'stack', on: { submit: async function (ev) {
        ev.preventDefault();
        try { await api('POST', '/api/pitches', { name: n.value, address: a.value, hourly_price: p.value }); toast('الملعب اتضاف'); load(); } catch (e) { toast(e.message); }
      } } }, h('label', { class: 'field' }, 'اسم الملعب', n), h('label', { class: 'field' }, 'العنوان', a), h('label', { class: 'field' }, 'سعر الساعة (جنيه)', p), h('button', { class: 'btn', type: 'submit' }, 'ضيف الملعب'));
      setKids(pitchBox, h('h2', {}, 'ملاعبي'),
        list.length ? h('ul', { class: 'plist' }, list.map(function (x) { return h('li', {}, h('span', { class: 'who' }, x.name, x.is_demo ? ' ' : ''), x.is_demo ? h('span', { class: 'chip demo' }, 'تجريبي') : null, h('span', { class: 'muted small' }, (x.hourly_price ? x.hourly_price + ' جنيه/ساعة' : ''))); })) : h('p', { class: 'muted' }, 'لسه مفيش ملاعب.'),
        form);
    }
    await load();
  }

  /* ------------------------------------------------------------------- boot */
  route();
})();
