/* ==========================================================================
   NEXUS CHRONICLES: SHARED SAVING (nc-sync.js)
   --------------------------------------------------------------------------
   What this file does, in plain words:
   Your pages save things in the browser (localStorage). This file quietly
   copies those saves to an online database (Firebase) and copies other
   people's saves back, so everybody sees the same campaign.

   - Pages keep working even if the internet drops: they save on the device
     first, then catch up when the connection returns.
   - Each character is saved separately, so two players editing different
     characters never overwrite each other.
   - A small badge in the bottom-right corner shows the sync status.

   Add this line inside <head> of every page, BEFORE the page's own scripts:
       <script src="nc-sync.js"></script>
   ========================================================================== */
(function () {
  'use strict';

  /* ---------- SETTINGS ---------- */
  var FIREBASE_CONFIG = {
    apiKey: "AIzaSyALcuzCtGYRc54r1jZMyhLySqL0meq6vFE",
    authDomain: "nexus-chronicles-nexalia.firebaseapp.com",
    databaseURL: "https://nexus-chronicles-nexalia-default-rtdb.asia-southeast1.firebasedatabase.app",
    projectId: "nexus-chronicles-nexalia",
    storageBucket: "nexus-chronicles-nexalia.firebasestorage.app",
    messagingSenderId: "505888990313",
    appId: "1:505888990313:web:98f3446f07f63b6de16ef8"
  };
  var CAMPAIGN = 'nexalia';                         // one campaign = one folder in the database
  var SDK_VERSION = '10.14.1';
  var CHAR_KEY = 'nc_sheets_v1';                    // where the character pages keep their characters
  var KV_KEYS = ['nc_parties_v1', 'nc_sourcebooks_v1']; // simple shared items (whole value, last save wins)
  var LISTS = ['deities', 'orgs', 'talents'];       // shared lists that live inside the character store
  var BASE_KEY = 'nc_sync_base_v1';                 // remembers what was last in sync (this device only)

  /* ---------- SMALL HELPERS ---------- */
  var LS = window.localStorage;
  var rawSet = Storage.prototype.setItem;
  var rawGet = Storage.prototype.getItem;
  function get(k) { try { return rawGet.call(LS, k); } catch (e) { return null; } }
  function set(k, v) { try { rawSet.call(LS, k, v); } catch (e) { setStatus('error', 'Device storage is full'); } }
  function hash(s) { var h = 5381, i = s.length; while (i) h = (h * 33) ^ s.charCodeAt(--i); return (h >>> 0).toString(36) + ':' + s.length; }
  function newRev() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }
  function enc(id) { return encodeURIComponent(id).replace(/\./g, '%2E'); }
  function dec(k) { try { return decodeURIComponent(k); } catch (e) { return k; } }
  function synced(id) { return !!id && String(id).indexOf('template_') !== 0; } // the built-in sample character stays local
  function parseStore(raw) {
    var st; try { st = JSON.parse(raw || '{}') || {}; } catch (e) { st = {}; }
    if (!Array.isArray(st.characters)) st.characters = [];
    return st;
  }
  function localCharJson(id) {
    var c = parseStore(get(CHAR_KEY)).characters.find(function (x) { return x.id === id; });
    return c ? JSON.stringify(c) : null;
  }
  function localLists() {
    var st = parseStore(get(CHAR_KEY)), o = {}, any = false;
    LISTS.forEach(function (k) { if (st[k] !== undefined) { o[k] = st[k]; any = true; } });
    return any ? JSON.stringify(o) : null;
  }

  /* ---------- WHAT WAS LAST IN SYNC (per device) ---------- */
  var base;
  try { base = JSON.parse(get(BASE_KEY) || 'null'); } catch (e) { base = null; }
  if (!base || typeof base !== 'object') base = {};
  base.chars = base.chars || {};
  base.kv = base.kv || {};
  function saveBase() { set(BASE_KEY, JSON.stringify(base)); }

  /* ---------- WHAT THIS PAGE HAS SEEN (protects against stale pages) ---------- */
  var seen = {}, seenLists = {};
  (function () {
    var st = parseStore(get(CHAR_KEY));
    st.characters.forEach(function (c) { seen[c.id] = JSON.stringify(c); });
    LISTS.forEach(function (k) { seenLists[k] = st[k] === undefined ? undefined : JSON.stringify(st[k]); });
  })();
  var pendingDelete = {};

  /* ---------- INTERCEPT THE PAGES' OWN SAVES ---------- */
  function mergeWrite(raw) {
    var inc; try { inc = JSON.parse(raw); } catch (e) { return raw; }
    if (!inc || !Array.isArray(inc.characters)) return raw;
    var cur = parseStore(get(CHAR_KEY));
    var curMap = {}; cur.characters.forEach(function (c) { curMap[c.id] = c; });
    var out = [], used = {};
    inc.characters.forEach(function (c) {
      if (!c || used[c.id]) return;
      used[c.id] = true;
      if (!synced(c.id)) { out.push(c); return; }
      var js = JSON.stringify(c);
      if (seen[c.id] === js) {                    // this page did not change it
        if (curMap[c.id]) out.push(curMap[c.id]); // keep the newest copy (may have come from another player)
        else delete seen[c.id];                   // it was removed elsewhere: do not bring it back
      } else { out.push(c); seen[c.id] = js; }    // this page changed or created it
    });
    cur.characters.forEach(function (c) {
      if (used[c.id]) return;
      if (synced(c.id) && Object.prototype.hasOwnProperty.call(seen, c.id)) {
        pendingDelete[c.id] = true; delete seen[c.id]; // the page had it and removed it: a real delete
      } else out.push(c);                         // added by someone else after this page loaded: keep
    });
    var merged = {}; for (var k in inc) merged[k] = inc[k];
    merged.characters = out;
    LISTS.forEach(function (k) {
      if (inc[k] === undefined) { if (cur[k] !== undefined) merged[k] = cur[k]; return; }
      var js = JSON.stringify(inc[k]);
      if (js === seenLists[k] && cur[k] !== undefined) merged[k] = cur[k];
      else { merged[k] = inc[k]; seenLists[k] = js; }
    });
    return JSON.stringify(merged);
  }

  Storage.prototype.setItem = function (k, v) {
    if (this === LS) {
      if (k === CHAR_KEY) { rawSet.call(this, k, mergeWrite(String(v))); schedule(); return; }
      if (KV_KEYS.indexOf(k) >= 0) { rawSet.call(this, k, v); schedule(); return; }
    }
    return rawSet.apply(this, arguments);
  };

  /* ---------- STATUS BADGE ---------- */
  var badge = null, lastStatus = ['connecting', 'Connecting…'];
  function setStatus(kind, text) {
    lastStatus = [kind, text];
    if (!badge && document.body) {
      badge = document.createElement('div');
      badge.setAttribute('role', 'status');
      badge.style.cssText = 'position:fixed;right:12px;bottom:12px;z-index:2147483000;padding:6px 11px;font:600 10px/1.2 system-ui,sans-serif;letter-spacing:.08em;text-transform:uppercase;border-radius:20px;background:rgba(15,12,10,.86);color:#d8c8b0;border:1px solid rgba(226,177,112,.35);pointer-events:none;max-width:70vw';
      document.body.appendChild(badge);
    }
    if (badge) {
      var colors = { online: '#7bd88f', saving: '#e4b96f', connecting: '#e4b96f', offline: '#b9aa98', error: '#e06c75' };
      badge.textContent = '● ' + text;
      badge.style.color = colors[kind] || '#d8c8b0';
    }
  }
  document.addEventListener('DOMContentLoaded', function () { setStatus(lastStatus[0], lastStatus[1]); });

  /* ---------- TELL THE PAGE WHEN OTHER PEOPLE'S CHANGES ARRIVE ---------- */
  var notifyKeys = {}, notifyTimer = null;
  function notify(key) {
    notifyKeys[key] = true;
    clearTimeout(notifyTimer);
    notifyTimer = setTimeout(function () {
      var keys = Object.keys(notifyKeys); notifyKeys = {};
      keys.forEach(function (k) {
        try { window.dispatchEvent(new StorageEvent('storage', { key: k, storageArea: LS })); } catch (e) {}
      });
    }, 350);
  }
  function mutateLocal(fn) {
    var st = parseStore(get(CHAR_KEY));
    fn(st);
    set(CHAR_KEY, JSON.stringify(st));
    notify(CHAR_KEY);
  }

  /* ---------- CHANGE DETECTION ---------- */
  function charChanged(id) {
    var js = localCharJson(id);
    if (js === null) return false;
    var b = base.chars[id];
    return !b || b.h !== hash(js);
  }
  function listsChanged() {
    var lj = localLists();
    if (!lj) return false;
    var b = base.kv.lists;
    return !b || b.h !== hash(lj);
  }
  function kvChanged(key) {
    var lv = get(key);
    if (lv === null) return false;
    var b = base.kv[key];
    return !b || b.h !== hash(lv);
  }

  /* ---------- PUSH LOCAL CHANGES UP ---------- */
  var db = null, root = null, ready = false, gotIndex = false, gotKv = false, timer = null;
  function schedule() { clearTimeout(timer); timer = setTimeout(scan, 700); }
  function scan() {
    if (!ready) return;
    var updates = {}, n = 0;
    parseStore(get(CHAR_KEY)).characters.forEach(function (c) {
      if (!synced(c.id) || !charChanged(c.id)) return;
      var js = JSON.stringify(c), r = newRev();
      updates['characters/' + enc(c.id)] = js;
      updates['index/' + enc(c.id)] = r;
      base.chars[c.id] = { h: hash(js), rev: r };
      n++;
    });
    Object.keys(pendingDelete).forEach(function (id) {
      updates['characters/' + enc(id)] = null;
      updates['index/' + enc(id)] = null;
      delete base.chars[id];
      n++;
    });
    pendingDelete = {};
    if (listsChanged()) {
      var lj = localLists(), r1 = newRev();
      updates['kv/lists'] = { v: lj, rev: r1 };
      base.kv.lists = { h: hash(lj), rev: r1 };
      n++;
    }
    KV_KEYS.forEach(function (key) {
      if (!kvChanged(key)) return;
      var v = get(key), r2 = newRev();
      updates['kv/' + key] = { v: v, rev: r2 };
      base.kv[key] = { h: hash(v), rev: r2 };
      n++;
    });
    if (!n) return;
    saveBase();
    setStatus('saving', 'Saving…');
    root.update(updates).then(function () { setStatus('online', 'Synced'); })
      .catch(function (e) { setStatus('error', 'Could not save online (' + (e && (e.code || e.message) || 'error') + ')'); });
  }

  /* ---------- PULL OTHER PEOPLE'S CHANGES DOWN ---------- */
  function fetchChar(id, r) {
    root.child('characters/' + enc(id)).once('value').then(function (s) {
      var js = s.val(); if (typeof js !== 'string') return;
      var c; try { c = JSON.parse(js); } catch (e) { return; }
      if (!c || !c.id || charChanged(c.id)) return; // you changed it meanwhile: yours will be saved instead
      mutateLocal(function (st) {
        var i = st.characters.findIndex(function (x) { return x.id === c.id; });
        if (i >= 0) st.characters[i] = c; else st.characters.push(c);
      });
      base.chars[c.id] = { h: hash(localCharJson(c.id)), rev: r };
      saveBase();
    }).catch(function (e) { setStatus('error', 'Could not load (' + (e && (e.code || e.message) || 'error') + ')'); });
  }
  function onIndex(snap) {
    var idx = snap.val() || {}, remoteIds = {};
    Object.keys(idx).forEach(function (k) {
      var id = dec(k); remoteIds[id] = true;
      var b = base.chars[id];
      if (b && b.rev === idx[k]) return;          // already up to date
      if (charChanged(id)) return;                // you have newer edits: they will be uploaded
      fetchChar(id, idx[k]);
    });
    var empty = Object.keys(idx).length === 0;
    Object.keys(base.chars).forEach(function (id) {
      if (remoteIds[id]) return;
      if (empty || charChanged(id)) { delete base.chars[id]; return; } // database reset or you edited it: upload again
      mutateLocal(function (st) { st.characters = st.characters.filter(function (x) { return x.id !== id; }); });
      delete base.chars[id];                      // someone deleted it
    });
    saveBase();
    gotIndex = true; maybeReady();
  }
  function onKv(snap) {
    var v = snap.val() || {};
    KV_KEYS.forEach(function (key) {
      var r = v[key]; if (!r || typeof r.v !== 'string') return;
      var b = base.kv[key];
      if (b && b.rev === r.rev) return;
      if (kvChanged(key)) return;
      set(key, r.v);
      base.kv[key] = { h: hash(r.v), rev: r.rev };
      notify(key);
    });
    var L = v.lists;
    if (L && typeof L.v === 'string' && !(base.kv.lists && base.kv.lists.rev === L.rev) && !listsChanged()) {
      var o; try { o = JSON.parse(L.v); } catch (e) { o = null; }
      if (o) {
        mutateLocal(function (st) { LISTS.forEach(function (k) { if (o[k] !== undefined) st[k] = o[k]; }); });
        base.kv.lists = { h: hash(localLists()), rev: L.rev };
      }
    }
    saveBase();
    gotKv = true; maybeReady();
  }
  function maybeReady() { if (gotIndex && gotKv && !ready) { ready = true; setStatus('online', 'Synced'); scan(); } }

  /* ---------- CONNECT TO FIREBASE ---------- */
  function loadScript(src, ok, fail) {
    var s = document.createElement('script');
    s.src = src; s.onload = ok; s.onerror = fail;
    (document.head || document.documentElement).appendChild(s);
  }
  function start() {
    try {
      firebase.initializeApp(FIREBASE_CONFIG);
      db = firebase.database();
      root = db.ref('campaigns/' + CAMPAIGN);
      db.ref('.info/connected').on('value', function (s) {
        if (s.val()) { if (ready) setStatus('online', 'Synced'); }
        else setStatus('offline', 'Offline: saved on this device');
      });
      var fail = function (e) { setStatus('error', 'No access to the database (' + (e && (e.code || e.message) || 'error') + ')'); };
      root.child('index').on('value', onIndex, fail);
      root.child('kv').on('value', onKv, fail);
    } catch (e) { setStatus('error', 'Sync could not start'); }
  }
  var base_url = 'https://www.gstatic.com/firebasejs/' + SDK_VERSION + '/';
  var offlineMsg = function () { setStatus('offline', 'Offline: saved on this device'); };
  loadScript(base_url + 'firebase-app-compat.js', function () {
    loadScript(base_url + 'firebase-database-compat.js', start, offlineMsg);
  }, offlineMsg);

  window.addEventListener('online', function () { if (db) db.goOnline(); });
  window.NCSync = { campaign: CAMPAIGN, status: function () { return lastStatus[1]; } };
})();
