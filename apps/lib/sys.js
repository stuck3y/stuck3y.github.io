// sys.js — the system SDK for the apps suite.
//
// One file, zero dependencies, framework-agnostic. Every app on the origin
// shares the same file system, message bus, and theme through here. Include
// it with:
//
//   <script src="../lib/sys.js" defer></script>
//
// and reach for `window.sys`:
//
//   sys.launch('ketchapp')                       // go to an app
//   sys.bus.on('theme', (t) => ...)              // listen across apps
//   sys.bus.emit('focus.start', { app: 'big' })  // tell every open app
//   sys.storage.set('draft', { text: 'hi' })     // shared, namespaced
//   sys.theme.init()                             // apply + follow theme live
//
// Same origin means all of this is shared for free — no backend, no iframes.

(function () {
  'use strict';
  if (typeof window === 'undefined') return;

  // --- Registry ------------------------------------------------------------
  // The catalog the launcher and ⌘K palette render from. New app = one line.
  // `path` is derived from `id` (an app lives at /apps/<id>/). Give a `color`
  // (its theme color) so its tile and monogram render; `desc` feeds search.
  var APPS = [
    { id: 'act',        name: 'Act',                 color: '#f6f3ec' },
    { id: 'adhd',       name: 'The ADHD Playbook',   color: '#f5f0eb' },
    { id: 'ai',         name: 'AI Command Center',   color: '#f5f1eb', desc: 'Prompt well. Context well. Build well.' },
    { id: 'anchor',     name: 'Anchor',              color: '#0f0c0a' },
    { id: 'bagger',     name: 'bagger',              color: '#c99a5b', desc: 'Bag groceries. Cold with cold, household apart, fragile on top.' },
    { id: 'bd',         name: 'Brain Dumper',        color: '#0b0b0c', desc: 'Empty your head, minimal UI.' },
    { id: 'big',        name: 'big',                 color: '#f5efe6', desc: 'The one big thing.' },
    { id: 'billy',      name: 'billy',               color: '#f6f3ec' },
    { id: 'breath',     name: 'Wim Hof Method',      color: '#0a0a0a', desc: 'Guided breathing.' },
    { id: 'calcutta',   name: 'Calcutta',            color: '#0f6b4b', desc: 'The pool tournament player auction, from your phone. The clock keeps it moving.' },
    { id: 'celebration',name: 'Celebration',         color: '#f4ede0', desc: '31-day devotional on security in Christ.' },
    { id: 'clean',      name: 'Cleaning Checklist',  color: '#f5f5f7', desc: 'Home cleaning checklist.' },
    { id: 'cup',        name: 'World Cup',            color: '#0b8a43', desc: 'Spoiler-safe World Cup companion: matches, key players, bracket.' },
    { id: 'dump',       name: 'dump',                color: '#3a7d8c', desc: 'Get it out of your head. Then clarify. Then bucket.' },
    { id: 'fearnot',    name: 'fearnot',             color: '#f6f1e7', desc: 'One “do not be afraid,” every day of the year.' },
    { id: 'floor',      name: 'floor',               color: '#1a1715', desc: 'Brutally simple PPL workout.' },
    { id: 'food',       name: 'What to Eat?',        color: '#fff7ed', desc: 'Food decision helper.' },
    { id: 'foundation', name: 'Foundation 12',       color: '#0b1020', desc: 'Foundation timer.' },
    { id: 'hn',         name: 'Hacker News Plus',    color: '#f7f7f7' },
    { id: 'hn-feed',    name: 'HN Feed Builder',     color: '#0e0e0e' },
    { id: 'horsemen',   name: 'Four Horsemen',       color: '#f6f0e6', desc: 'Reframe a task you’re avoiding into a do-it-now prompt.' },
    { id: 'ketchapp',   name: 'Ketchapp',            color: '#c92a2a', desc: 'The dumbest pomodoro. 25/5.' },
    { id: 'matchday',   name: 'Matchday',            color: '#6cabdd', desc: 'Spoiler-safe Premier League: Man City, Haaland, and how to catch every match.' },
    { id: 'not-to-do',  name: 'Not-Todo List',       color: '#f5f5f5', desc: 'What not to do.' },
    { id: 'nutty',      name: 'nutty',               color: '#f6f3ec', desc: 'Food cache and trustworthy totals. Calories, macros, import/export.' },
    { id: 'rank',       name: 'rank',                color: '#f6f3ec', desc: 'Paste a list. Drag it into priority. Copy it out.' },
    { id: 'ranch',      name: 'Ranch Master',        color: '#0c100d', desc: 'Volume 1: The Infinite Ranch. A comic. The more you pour, the more power.' },
    { id: 'rest',       name: 'rest.',               color: '#141210', desc: 'Rest timer.' },
    { id: 'river',      name: 'river',               color: '#f5efe6', desc: 'Your stream of meaningful activity.' },
    { id: 'sam',        name: 'sam',                 color: '#f6f3ec' },
    { id: 'saturday',   name: 'Saturday',            color: '#0c2340', desc: 'Spoiler-safe college football: Auburn, the SEC, and how to catch every game.' },
    { id: 'schooling',  name: 'Schooling One-Pager', color: '#faf8f4', desc: 'Schooling decision one-pager.' },
    { id: 'show-up',    name: 'Show Up',             color: '#1c7c4f', desc: 'Push-button workout. Hit start, do the next thing.' },
    { id: 'slang',      name: 'S-lang',              color: '#16161a', desc: 'A programming language that talks the talk. Write it, run it, play Pang.' },
    { id: 'slantboard', name: 'Slant Board Timer',   color: '#0b1020' },
    { id: 'spark',      name: 'Build Brief',         color: '#fafaf8', desc: 'Spark a build brief.' },
    { id: 'time',       name: 'you have time',       color: '#f6f3ec' },
    { id: 'tonies',     name: 'Tonie Rental',        color: '#d93d42', desc: 'Two-week Tonie rentals for a play place: catalog, my rental, front desk.' },
    { id: 'wellread',   name: 'Well Read',           color: '#f5f0eb' },
    { id: 'zen',        name: 'Zen Reader',          color: '#f5efe6' },
    { id: 'zen-code',   name: 'Zen Code Reader',     color: '#f5efe6' },
  ];

  APPS.forEach(function (a) {
    a.path = './' + a.id + '/';
  });

  var byId = {};
  APPS.forEach(function (a) { byId[a.id] = a; });

  // Navigate to an app. Inside the installed shell (scope /apps/) this stays
  // in the standalone window, so storage and the bus stay shared.
  function launch(id) {
    var app = byId[id];
    if (!app) { console.warn('sys.launch: unknown app "' + id + '"'); return false; }
    window.location.href = app.path;
    return true;
  }

  // --- Bus -----------------------------------------------------------------
  // One BroadcastChannel for the origin. BroadcastChannel never delivers to
  // the sender, so emit() also dispatches locally — subscribers never have to
  // care where an event came from. on() returns its own unsubscribe.
  var CHANNEL = 'sys:bus';
  var listeners = {}; // type -> Set of fns
  var channel = null;
  try { channel = new BroadcastChannel(CHANNEL); } catch (_) { channel = null; }

  function dispatch(type, detail) {
    var set = listeners[type];
    if (set) set.forEach(function (fn) { try { fn(detail); } catch (e) { console.error(e); } });
    var all = listeners['*'];
    if (all) all.forEach(function (fn) { try { fn({ type: type, detail: detail }); } catch (e) { console.error(e); } });
  }

  if (channel) {
    channel.onmessage = function (e) {
      var msg = e.data || {};
      dispatch(msg.type, msg.detail);
    };
  }

  var bus = {
    emit: function (type, detail) {
      if (channel) { try { channel.postMessage({ type: type, detail: detail }); } catch (_) {} }
      dispatch(type, detail); // local delivery, since BroadcastChannel skips the sender
    },
    on: function (type, fn) {
      if (!listeners[type]) listeners[type] = new Set();
      listeners[type].add(fn);
      return function off() {
        if (listeners[type]) listeners[type].delete(fn);
      };
    },
  };

  // --- Storage -------------------------------------------------------------
  // Typed JSON over namespaced localStorage. Deliberately not IndexedDB:
  // ~5MB covers state and settings. An app that outgrows this reaches for
  // IndexedDB itself rather than everyone paying for the abstraction.
  var NS = 'sys:';
  var storage = {
    get: function (key, fallback) {
      try {
        var raw = localStorage.getItem(NS + key);
        return raw === null ? (fallback === undefined ? null : fallback) : JSON.parse(raw);
      } catch (_) { return fallback === undefined ? null : fallback; }
    },
    set: function (key, value) {
      try { localStorage.setItem(NS + key, JSON.stringify(value)); return true; }
      catch (_) { return false; }
    },
    remove: function (key) {
      try { localStorage.removeItem(NS + key); } catch (_) {}
    },
    key: function (key) { return NS + key; },
  };

  // --- Theme ---------------------------------------------------------------
  // set() persists and announces over the bus; init() applies the stored
  // value and subscribes, so a theme change in one app updates every open app
  // at once. Values live in tokens.css.
  var THEMES = ['auto', 'light', 'dark'];
  var THEME_KEY = 'theme';

  function applyTheme(value) {
    var v = THEMES.indexOf(value) === -1 ? 'auto' : value;
    document.documentElement.setAttribute('data-theme', v);
  }

  var theme = {
    THEMES: THEMES,
    get: function () {
      var v = storage.get(THEME_KEY, 'auto');
      return THEMES.indexOf(v) === -1 ? 'auto' : v;
    },
    set: function (value) {
      var v = THEMES.indexOf(value) === -1 ? 'auto' : value;
      storage.set(THEME_KEY, v);
      applyTheme(v);
      bus.emit('theme', v);
    },
    // Apply now and keep this document in sync with changes from other apps.
    init: function () {
      applyTheme(theme.get());
      bus.on('theme', function (v) { applyTheme(v); });
    },
  };

  // --- Export --------------------------------------------------------------
  window.sys = {
    apps: APPS,
    app: function (id) { return byId[id] || null; },
    launch: launch,
    bus: bus,
    storage: storage,
    theme: theme,
  };
})();
