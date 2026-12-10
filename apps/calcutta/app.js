// app.js — the room: the screens, the wire between windows, and the host's clock.
//
// One window hosts. It owns the auction (engine.js), keeps time, and saves after
// every move. Every other window is a bidder: it sends bids and draws whatever
// the host says is true. That split is the whole design, and it is the same one
// a server would have.

(() => {
  'use strict';

  const E = window.Calcutta;
  const sys = window.sys;
  const app = document.getElementById('app');
  const $ = (id) => document.getElementById(id);
  const money = E.money;
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const plural = (n, word) => n + ' ' + word + (n === 1 ? '' : 's');
  const uid = () => Math.random().toString(36).slice(2, 10);

  const SAVE = 'calcutta:auction:v1'; // the host's auction, so a reload picks it back up
  const DRAFT = 'calcutta:setup:v1';  // the last setup form

  // A short field, so a first run reaches the results in a few minutes.
  const SAMPLE = [
    'Marcus Bell, 7', 'Tommy Rayburn, 6', 'Denise Okafor, 6', 'Ray Castillo, 5',
    'Lena Whitfield, 5', 'Cody Marsh, 4', 'June Tanaka, 4', 'Trina Boone, 3',
  ].join('\n');

  const BEAT_MS = 1000;  // the host repeats the state this often, so bidders know it is there
  const QUIET_MS = 3500; // a bidder who hears nothing for this long has lost the room
  const JOIN_MS = 1200;  // how long to wait for a room to answer the first knock

  const WHY = {
    low: 'Someone got there first.',
    closed: 'Bidding is closed on that one.',
  };

  // --- The wire ----------------------------------------------------------------
  // Today this is sys.bus, a BroadcastChannel, so a room spans the windows of one
  // device. Point these two functions at a realtime channel and it spans phones.
  //
  //   bidder → host   { kind: 'hello', who }              join, or come back
  //                   { kind: 'bid', bidder, lot, amount }
  //   host → bidders  { kind: 'state', state, left }      after every move, and as a heartbeat
  //                   { kind: 'nack', bidder, why }       a bid that did not count
  const wire = {
    send: (room, msg) => sys.bus.emit('calcutta.' + room, msg),
    listen: (room, fn) => sys.bus.on('calcutta.' + room, fn),
  };

  // --- This window's session -----------------------------------------------------
  let role = null;       // 'host' or 'bidder'
  let me = null;         // { id, name }
  let auction = null;    // host: the auction itself. bidder: the last state heard.
  let endsAt = 0;        // when the clock on screen runs out, by this device's time
  let scene = null;      // which part of the room is drawn: lobby, floor or results
  let leave = () => {};  // undoes whatever the current session set up

  function endSession() {
    leave();
    leave = () => {};
    role = me = auction = scene = null;
  }

  // --- Hosting -----------------------------------------------------------------

  // Only one window may run the clock for the saved auction.
  let releaseLock = () => {};
  function holdLock() {
    if (!navigator.locks) return Promise.resolve(true);
    return new Promise((got) => {
      navigator.locks.request('calcutta.host', { ifAvailable: true }, (lock) => {
        got(!!lock);
        return lock && new Promise((release) => { releaseLock = release; });
      });
    });
  }

  // The clock ticks from a worker, so a covered or background window keeps time.
  function ticker(fn) {
    try {
      const code = new Blob(['setInterval(() => postMessage(0), 200)'], { type: 'text/javascript' });
      const worker = new Worker(URL.createObjectURL(code));
      worker.onmessage = fn;
      return () => worker.terminate();
    } catch (_) {
      const id = setInterval(fn, 200);
      return () => clearInterval(id);
    }
  }

  async function host(state) {
    endSession();
    if (!(await holdLock())) {
      home();
      return toast('This auction is already open in another window.');
    }
    role = 'host';
    auction = state;
    me = E.bidder(state, state.hostId);
    E.tick(auction, Date.now()); // a lot left running by a closed window comes back paused

    const unlisten = wire.listen(state.room, fromBidder);
    const stopClock = ticker(hostTick);
    leave = () => {
      if (E.pause(auction, Date.now()).ok) publish();
      unlisten();
      stopClock();
      releaseLock();
    };
    history.replaceState(null, '', '?host');
    enterRoom();
    publish();
  }

  // Save, tell the room, redraw. Called after every move.
  let beatAt = 0;
  function publish() {
    const now = Date.now();
    const left = E.left(auction, now);
    beatAt = now;
    sys.storage.set(SAVE, auction);
    wire.send(auction.room, { kind: 'state', state: auction, left: left });
    show(left);
  }

  function hostTick() {
    const now = Date.now();
    const moved = E.tick(auction, now) || runBots(now);
    if (moved || now - beatAt >= BEAT_MS) publish();
  }

  function hostMove(move) {
    const result = move(auction, Date.now());
    if (!result || result.ok) publish();
  }

  function fromBidder(msg) {
    if (msg.kind === 'hello' && msg.who) {
      E.join(auction, msg.who);
      publish();
    } else if (msg.kind === 'bid') {
      const result = E.bid(auction, msg, Date.now());
      if (result.ok) publish();
      else wire.send(auction.room, { kind: 'nack', bidder: msg.bidder, why: result.why });
    }
  }

  // --- Demo bidders --------------------------------------------------------------
  // Bots that make the room feel alive when you try this alone. Each one decides
  // privately what a player is worth, then bids up to that, jumping the price
  // when it has room to. They live in the host window and go through the same
  // E.bid as everyone else.
  const BOTS = ['Dale', 'Rhonda', 'Big Tony', 'Slim'];
  let plans = { lot: 0, seen: '', bots: [] };

  function worth(lot, config) {
    if (Math.random() < 0.3) return 0;                 // not interested in this one
    const heat = 1 + ((lot.skill || 4) - 2) * 0.8;     // stronger players draw more money
    return config.openingBid * heat * (0.6 + Math.random() * 1.2);
  }

  function runBots(now) {
    const s = auction;
    if (s.phase !== 'live') return false;
    const lot = s.lots[s.current];
    if (plans.lot !== lot.id) {
      const bots = s.bidders.filter((b) => b.bot);
      plans = { lot: lot.id, seen: '', bots: bots.map((b) => ({ id: b.id, limit: worth(lot, s.config), at: 0 })) };
    }
    const ask = E.minBid(s);
    if (plans.seen !== String(ask)) { // a new player or a new high bid: everyone thinks it over
      plans.seen = String(ask);
      plans.bots.forEach((b) => { b.at = now + 700 + Math.random() * Math.min(s.config.clock * 300, 3000); });
    }
    const bot = plans.bots.find((b) => now >= b.at && b.limit >= ask && !(s.high && s.high.bidder === b.id));
    if (!bot) return false;
    const room = Math.floor((bot.limit - ask) / s.config.increment); // raises it could still afford
    const jump = room >= 3 ? 1 + Math.floor(Math.random() * 3) : 0;
    return E.bid(s, { bidder: bot.id, lot: lot.id, amount: ask + jump * s.config.increment }, now).ok;
  }

  // --- Bidding from another window -------------------------------------------------

  // Who this window is in a room. Kept per window, so each one is its own bidder.
  function identity(code) {
    try { return JSON.parse(sessionStorage.getItem('calcutta:me:' + code)); }
    catch (_) { return null; }
  }

  function join(code, name) {
    endSession();
    const known = identity(code);
    role = 'bidder';
    me = { id: known ? known.id : uid(), name: name };
    app.innerHTML = `<main class="page"><p class="waiting">Finding room ${esc(code)}…</p></main>`;

    let heardAt = Date.now();
    const knock = () => wire.send(code, { kind: 'hello', who: me });
    const unlisten = wire.listen(code, (msg) => {
      if (msg.kind === 'state') {
        const first = !auction;
        auction = msg.state;
        heardAt = Date.now();
        if (first) {
          sessionStorage.setItem('calcutta:me:' + code, JSON.stringify(me));
          history.replaceState(null, '', '?room=' + code);
          enterRoom();
        }
        show(msg.left);
      } else if (msg.kind === 'nack' && msg.bidder === me.id) {
        if (msg.why === 'unknown') knock();
        else if (WHY[msg.why]) toast(WHY[msg.why]);
      }
    });
    // The host speaks at least once a second. If it goes quiet, hold the clock
    // on screen rather than count down to a sale that is not happening.
    const watch = setInterval(() => {
      const quiet = Date.now() - heardAt;
      if (!auction) {
        if (quiet > JOIN_MS) joinForm(code, name, `Room ${code} isn’t open on this device.`);
      } else if (quiet > QUIET_MS) {
        if (auction.phase === 'live') {
          auction.remaining = Math.max(endsAt - Date.now(), 0);
          auction.phase = 'paused';
        }
        show(E.left(auction, Date.now()));
        banner('Lost the room. Waiting for the director to come back.');
        knock();
      }
    }, 500);
    leave = () => { unlisten(); clearInterval(watch); };
    knock();
  }

  function placeBid(amount, button) {
    const bid = { bidder: me.id, lot: auction.lots[auction.current].id, amount: amount };
    if (role === 'host') {
      const result = E.bid(auction, bid, Date.now());
      if (result.ok) publish();
      else if (WHY[result.why]) toast(WHY[result.why]);
    } else {
      button.disabled = true; // until the host answers, so a double tap is one bid
      wire.send(auction.room, Object.assign({ kind: 'bid' }, bid));
    }
  }

  // --- Screens: home, setup, join ------------------------------------------------

  function home() {
    endSession();
    history.replaceState(null, '', location.pathname);
    const saved = sys.storage.get(SAVE);
    app.innerHTML = `
      <main class="page home">
        <div class="ball" aria-hidden="true"><span>8</span></div>
        <h1>Calcutta</h1>
        <p class="lede">The player auction without the two-hour wait. Everyone bids from their phone, and the clock keeps it moving.</p>
        ${saved ? `<button class="btn primary" data-act="reopen">Back to ${esc(saved.name)}</button>` : ''}
        <button class="btn ${saved ? '' : 'primary'}" data-act="setup">${saved ? 'Run a new auction' : 'Run an auction'}</button>
        <button class="btn" data-act="join">Join a room</button>
        <p class="fine">Prototype. A room connects the windows on this device. Phone to phone comes next.</p>
      </main>`;
  }

  const options = (list, picked) => list.map(([value, label]) =>
    `<option value="${value}"${String(value) === String(picked) ? ' selected' : ''}>${label}</option>`).join('');

  function setup() {
    endSession();
    const d = Object.assign({ name: 'Saturday 9-Ball', me: '', field: SAMPLE, bots: 3 }, E.DEFAULTS, sys.storage.get(DRAFT));
    app.innerHTML = `
      <main class="page">
        <header class="head"><button class="back" data-act="home" aria-label="Back">‹</button><h1>New auction</h1></header>
        <form id="setup" class="form" autocomplete="off">
          <label>Tournament<input name="name" value="${esc(d.name)}" required maxlength="40"></label>
          <label>Your name<input name="me" value="${esc(d.me)}" required maxlength="24" placeholder="What the room will see"></label>
          <label>The field
            <textarea name="field" rows="8" spellcheck="false">${esc(d.field)}</textarea>
            <span class="hint">One player per line, in the order they come up. Skill level after a comma.</span>
          </label>
          <div class="pair">
            <label>Opening bid<span class="dollars"><input name="openingBid" type="number" inputmode="numeric" min="1" step="1" value="${esc(d.openingBid)}" required></span></label>
            <label>Raise by<span class="dollars"><input name="increment" type="number" inputmode="numeric" min="1" step="1" value="${esc(d.increment)}" required></span></label>
          </div>
          <div class="pair">
            <label>Clock<select name="clock">${options([8, 10, 15, 20, 30].map((n) => [n, n + ' seconds']), d.clock)}</select></label>
            <label>Demo bidders<select name="bots">${options([[0, 'None'], [1, '1 bot'], [2, '2 bots'], [3, '3 bots'], [4, '4 bots']], d.bots)}</select></label>
          </div>
          <label>Payout<select name="split">${options(Object.keys(E.SPLITS).map((k) => [k, E.SPLITS[k].label]), d.split)}</select></label>
          <p class="estimate" id="s-estimate"></p>
          <button class="btn primary" type="submit">Open the room</button>
        </form>
      </main>`;
    estimate();
  }

  function estimate() {
    const form = $('setup');
    const count = E.parseField(form.field.value).length;
    $('s-estimate').textContent = count
      ? `${plural(count, 'player')}, about ${plural(E.minutes(count, { clock: form.clock.value }), 'minute')}.`
      : 'Add the players to auction.';
  }

  function openRoom(form) {
    const f = Object.fromEntries(new FormData(form));
    const players = E.parseField(f.field);
    if (!players.length) return toast('Add at least one player.');
    const saved = sys.storage.get(SAVE);
    if (saved && E.pot(saved) > 0 && !confirm(`Replace “${saved.name}”? Its results will be gone.`)) return;

    sys.storage.set(DRAFT, f);
    const state = E.create({ room: E.roomCode(), name: f.name.trim(), hostId: uid(), players: players, config: f });
    E.join(state, { id: state.hostId, name: f.me });
    BOTS.slice(0, Number(f.bots)).forEach((name) => E.join(state, { id: uid(), name: name, bot: true }));
    host(state);
  }

  function joinForm(code, name, error) {
    endSession();
    app.innerHTML = `
      <main class="page">
        <header class="head"><button class="back" data-act="home" aria-label="Back">‹</button><h1>Join a room</h1></header>
        <form id="join" class="form" autocomplete="off">
          <label>Room code<input name="code" class="code-input" value="${esc(code || '')}" required maxlength="4" autocapitalize="characters" autocorrect="off" spellcheck="false" placeholder="K7QD"></label>
          <label>Your name<input name="me" value="${esc(name || '')}" required maxlength="24" placeholder="What the room will see"></label>
          ${error ? `<p class="error" role="alert">${esc(error)}</p>` : ''}
          <button class="btn primary" type="submit">Join</button>
        </form>
      </main>`;
    app.querySelector(code && !error ? '[name=me]' : '[name=code]').focus();
  }

  // --- The room --------------------------------------------------------------------

  function enterRoom() {
    scene = null;
    app.innerHTML = `
      <header class="bar">
        <button class="back" data-act="home" aria-label="Leave the room">‹</button>
        <div class="bar-title">
          <strong>${esc(auction.name)}</strong>
          <span>Room ${esc(auction.room)}${role === 'host' ? ' · you run the clock' : ''}</span>
        </div>
        <div class="bar-pot"><span>Pot</span><strong id="t-pot"></strong></div>
      </header>
      <p class="banner" id="banner" hidden></p>
      <main class="page" id="stage"></main>`;
  }

  function banner(text) {
    $('banner').textContent = text;
    $('banner').hidden = false;
  }

  // Draw the auction as it stands, with `left` milliseconds on the clock.
  function show(left) {
    const next = auction.phase === 'lobby' ? 'lobby' : auction.phase === 'done' ? 'results' : 'floor';
    if (next !== scene) {
      scene = next;
      $('stage').innerHTML = scenes[scene].build();
      window.scrollTo(0, 0);
    }
    endsAt = Date.now() + left;
    $('banner').hidden = true;
    $('t-pot').textContent = money(E.pot(auction));
    scenes[scene].paint();
  }

  // Redraw a region only when its markup changed, so an open menu or a pressed
  // button survives the heartbeat.
  const drawn = new WeakMap();
  function fill(id, html) {
    const el = $(id);
    if (drawn.get(el) === html) return;
    drawn.set(el, html);
    el.innerHTML = html;
  }

  const playerRow = (lot) => `<li><span>${esc(lot.name)}</span>${lot.skill ? `<small>SL ${lot.skill}</small>` : ''}</li>`;

  // --- Scene: lobby ------------------------------------------------------------------

  function lobbyScene() {
    const s = auction;
    return `
      <section class="lobby">
        <p class="eyebrow">Room code</p>
        <p class="code">${esc(s.room)}</p>
        <p class="sub">${plural(s.lots.length, 'player')}, about ${plural(E.minutes(s.lots.length, s.config), 'minute')}</p>
      </section>
      ${role === 'host' ? `
        <button class="btn primary tall" data-act="start">Start the auction</button>
        <a class="btn" href="?room=${esc(s.room)}" target="_blank" rel="noopener">Open a bidder window</a>
        <p class="fine">On a computer, open a few bidder windows side by side to try it as a room.</p>`
      : '<p class="waiting">You’re in. Waiting for the director to start.</p>'}
      <section class="list"><h3>In the room</h3><ul id="l-people"></ul></section>
      <section class="list"><h3>The field</h3><ol id="l-field"></ol></section>`;
  }

  function paintLobby() {
    const s = auction;
    fill('l-people', s.bidders.map((b) => {
      const tag = b.id === me.id ? 'you' : b.bot ? 'demo' : b.id === s.hostId ? 'director' : '';
      return `<li><span>${esc(b.name)}</span>${tag ? `<small>${tag}</small>` : ''}</li>`;
    }).join(''));
    fill('l-field', s.lots.map(playerRow).join(''));
  }

  // --- Scene: the floor -----------------------------------------------------------------

  function floorScene() {
    return `
      <p class="count" id="f-count"></p>
      <section class="felt" id="felt">
        <div class="felt-top"><span class="chip" id="f-skill"></span><span class="secs" id="f-secs"></span></div>
        <h2 id="f-name"></h2>
        <p class="price" id="f-price"></p>
        <p class="holder" id="f-holder"></p>
        <p class="call" id="f-call" aria-live="polite"></p>
        <span class="stamp" id="f-stamp"></span>
        <div class="clock"><i id="f-bar"></i></div>
      </section>
      <section class="dock">
        <button class="btn primary tall" id="b-main" data-act="bid"></button>
        <div class="pair">
          <button class="btn" id="b-up1" data-act="bid"></button>
          <button class="btn" id="b-up2" data-act="bid"></button>
        </div>
        <p class="tab" id="f-tab"></p>
      </section>
      ${role === 'host' ? `
        <section class="pair director">
          <button class="btn" id="h-pause"></button>
          <button class="btn" id="h-skip" data-act="skip">Skip this player</button>
        </section>` : ''}
      <section class="list"><h3>Up next</h3><ol id="f-next"></ol></section>
      <section class="list" id="f-sold-box"><h3>Just sold</h3><ol id="f-sold"></ol></section>`;
  }

  function paintFloor() {
    const s = auction;
    const lot = s.lots[s.current];
    const live = s.phase === 'live', paused = s.phase === 'paused', hammer = s.phase === 'hammer';
    const leader = s.high && E.bidder(s, s.high.bidder);
    const mine = !!leader && leader.id === me.id;
    const pending = s.lots.filter((l) => l.status === 'pending');
    const closed = s.lots.filter((l) => l.status === 'sold' || l.status === 'passed').reverse();
    const state = hammer ? lot.status : s.phase; // live, paused, sold or passed

    // The player on the block.
    $('f-count').textContent = `Player ${s.current + 1} of ${s.lots.length}`;
    $('felt').dataset.state = state;
    $('f-skill').textContent = lot.skill ? 'Skill level ' + lot.skill : '';
    $('f-skill').hidden = !lot.skill;
    $('f-name').textContent = lot.name;
    $('f-stamp').textContent = { sold: 'Sold', passed: 'No sale', paused: 'Paused' }[state] || '';
    $('f-holder').textContent =
      !leader ? (hammer ? 'No bids' : 'Opening bid')
      : hammer ? 'Sold to ' + (mine ? 'you' : leader.name)
      : mine ? 'You have it' : leader.name + ' has it';
    price(money(leader ? s.high.amount : s.config.openingBid), !leader);

    // Your move.
    const ask = E.minBid(s);
    const canBid = live && !mine;
    const main = $('b-main');
    main.disabled = !canBid;
    main.dataset.amount = ask;
    main.classList.toggle('winning', live && mine);
    main.textContent =
      hammer ? (pending.length ? 'Next player coming up' : 'That’s the field')
      : paused ? 'Paused'
      : mine ? 'You have the high bid'
      : 'Bid ' + money(ask);
    [['b-up1', 1], ['b-up2', 4]].forEach(([id, raises]) => {
      const amount = ask + raises * s.config.increment;
      $(id).disabled = !canBid;
      $(id).dataset.amount = amount;
      $(id).textContent = money(amount);
    });
    const bought = s.lots.filter((l) => l.status === 'sold' && l.owner === me.id);
    $('f-tab').textContent = bought.length
      ? `Your tab: ${plural(bought.length, 'player')}, ${money(bought.reduce((sum, l) => sum + l.price, 0))}`
      : 'You haven’t bought anyone yet.';

    // The director's controls. Skipping takes a pause first, on purpose.
    if (role === 'host') {
      const pause = $('h-pause');
      pause.textContent = paused ? 'Resume' : 'Pause';
      pause.dataset.act = paused ? 'resume' : 'pause';
      pause.classList.toggle('primary', paused);
      pause.disabled = hammer;
      $('h-skip').disabled = !paused;
    }

    fill('f-next', pending.length
      ? pending.slice(0, 3).map(playerRow).join('') + (pending.length > 3 ? `<li class="more">and ${pending.length - 3} more</li>` : '')
      : '<li class="more">This is the last player.</li>');
    $('f-sold-box').hidden = !closed.length;
    fill('f-sold', closed.slice(0, 3).map((l) => l.status === 'sold'
      ? `<li><span>${esc(l.name)}<small>${esc(E.bidder(s, l.owner).name)}</small></span><strong>${money(l.price)}</strong></li>`
      : `<li><span>${esc(l.name)}</span><small>No sale</small></li>`).join(''));
  }

  // Set the big number, with a pop when a bid moves it.
  function price(text, quiet) {
    const el = $('f-price');
    if (el.textContent && el.textContent !== text && !quiet) {
      el.classList.remove('pop');
      void el.offsetWidth; // restart the animation
      el.classList.add('pop');
    }
    el.textContent = text;
    el.classList.toggle('quiet', quiet);
  }

  // The clock is drawn every frame from endsAt, so it stays smooth between
  // messages from the host.
  function frame() {
    requestAnimationFrame(frame);
    if (scene !== 'floor') return;
    const s = auction;
    const live = s.phase === 'live';
    const left = live ? Math.max(endsAt - Date.now(), 0) : s.phase === 'paused' ? s.remaining : 0;
    const call = !live || left > 5000 ? '' : !s.high ? 'Last call' : left > 2500 ? 'Going once' : 'Going twice';

    $('f-bar').style.width = Math.min(left / (s.config.clock * 10), 100) + '%';
    $('f-secs').textContent = left ? Math.ceil(left / 1000) : '';
    $('felt').dataset.heat = !live || left > 5000 ? '' : left > 2500 ? 'warm' : 'hot';
    if ($('f-call').textContent !== call) $('f-call').textContent = call;
  }

  // --- Scene: results -------------------------------------------------------------------

  function resultsScene() {
    return `
      <section class="lobby">
        <p class="eyebrow">The pot</p>
        <p class="code" id="r-pot"></p>
        <p class="sub" id="r-sub"></p>
      </section>
      <section class="list">
        <h3>Payouts</h3>
        <ul id="r-pay"></ul>
        <p class="fine">${role === 'host'
          ? 'After the tournament, pick who finished where to see who gets paid.'
          : 'The director fills in the finishers after the tournament.'}</p>
      </section>
      <section class="list"><h3>Who bought who</h3><ul id="r-owners"></ul></section>
      <button class="btn primary" data-act="copy">Copy results</button>
      ${role === 'host' ? '<button class="btn" data-act="setup">Run a new auction</button>' : ''}`;
  }

  function paintResults() {
    const s = auction;
    const sold = s.lots.filter((l) => l.status === 'sold');
    const unsold = s.lots.filter((l) => l.status === 'passed');
    $('r-pot').textContent = money(E.pot(s));
    $('r-sub').textContent = `${sold.length} of ${plural(s.lots.length, 'player')} sold in ${E.duration(E.ran(s))}`;
    fill('r-pay', E.payouts(s).map(payoutRow).join(''));
    fill('r-owners', E.owners(s).map((o) => `
      <li class="owner">
        <div><span>${esc(o.name)}${o.id === me.id ? '<small>you</small>' : ''}</span><strong>${money(o.spent)}</strong></div>
        <p>${o.lots.map((l) => esc(l.name) + ' ' + money(l.price)).join(' · ')}</p>
      </li>`).join('')
      + (unsold.length ? `<li class="owner"><div><span>No sale</span></div><p>${unsold.map((l) => esc(l.name)).join(' · ')}</p></li>` : '')
      || '<li class="more">Nobody was sold.</li>');
  }

  function payoutRow(r) {
    const place = E.ordinal(r.place);
    const finisher = role === 'host'
      ? `<select data-place="${r.place}" aria-label="Who finished ${place}">
          <option value="0">Who finished ${place}?</option>
          ${options(auction.lots.map((l) => [l.id, esc(l.name)]), r.lot ? r.lot.id : '')}
        </select>`
      : `<p class="finisher">${r.lot ? esc(r.lot.name) : 'Not played yet'}</p>`;
    const pays = !r.lot ? '' : !r.owner ? 'Nobody bought them.' : 'Pays ' + (r.owner.id === me.id ? 'you' : esc(r.owner.name)) + '.';
    return `
      <li class="payout">
        <div><span>${place}<small>${r.pct}%</small></span><strong>${money(r.amount)}</strong></div>
        ${finisher}
        ${pays ? `<p class="pays">${pays}</p>` : ''}
      </li>`;
  }

  function copy() {
    const done = () => toast('Copied. Paste it in the group chat.');
    const failed = () => toast('Couldn’t copy from this browser.');
    if (!navigator.clipboard) return failed();
    navigator.clipboard.writeText(E.summary(auction)).then(done, failed);
  }

  const scenes = {
    lobby: { build: lobbyScene, paint: paintLobby },
    floor: { build: floorScene, paint: paintFloor },
    results: { build: resultsScene, paint: paintResults },
  };

  // --- Taps and typing --------------------------------------------------------------------

  const actions = {
    home: home,
    setup: setup,
    join: () => joinForm(),
    reopen: () => (sys.storage.get(SAVE) ? host(sys.storage.get(SAVE)) : home()),
    start: () => hostMove(E.start),
    pause: () => hostMove(E.pause),
    resume: () => { plans.seen = ''; hostMove(E.resume); },
    skip: () => hostMove(E.skip),
    bid: (button) => placeBid(Number(button.dataset.amount), button),
    copy: copy,
  };

  app.addEventListener('click', (e) => {
    const el = e.target.closest('[data-act]');
    if (el && !el.disabled) actions[el.dataset.act](el);
  });

  app.addEventListener('submit', (e) => {
    e.preventDefault();
    if (e.target.id === 'setup') openRoom(e.target);
    else join(e.target.code.value.trim().toUpperCase(), e.target.me.value.trim());
  });

  app.addEventListener('input', (e) => {
    if (e.target.name === 'code') e.target.value = e.target.value.toUpperCase();
    if (e.target.form && e.target.form.id === 'setup') estimate();
  });

  app.addEventListener('change', (e) => {
    const place = e.target.dataset.place;
    if (place) hostMove(() => E.setFinish(auction, Number(place), Number(e.target.value)));
  });

  let toastTimer;
  function toast(text) {
    const el = $('toast');
    el.textContent = text;
    el.classList.add('on');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('on'), 2600);
  }

  // --- Start ------------------------------------------------------------------------------
  // The address says where you are, so a reload lands you back in the room.
  sys.theme.init();
  requestAnimationFrame(frame);

  const here = new URLSearchParams(location.search);
  const code = (here.get('room') || '').toUpperCase();
  if (code) {
    const known = identity(code);
    if (known) join(code, known.name);
    else joinForm(code);
  } else if (here.has('host') && sys.storage.get(SAVE)) {
    host(sys.storage.get(SAVE));
  } else {
    home();
  }
})();
