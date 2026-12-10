// engine.js — a Calcutta auction as plain state, and the moves that change it.
//
// A Calcutta is the side pot at a pool tournament. Every player in the field is
// auctioned, the money goes into one pot, and whoever bought the players that
// finish in the money gets paid out of it.
//
// Nothing here touches the DOM, the clock or the network. Every move is handed
// the current time, so this one file runs the room in the browser and runs
// under Node for the tests:  node apps/calcutta/test.js

(function (root) {
  'use strict';

  const HAMMER_MS = 2600; // how long "Sold" stays up before the next player
  const STALL_MS = 3000;  // a gap this long between ticks means the host was asleep
  const GRACE_MS = 5000;  // the least time a player gets when the clock restarts after a pause

  const SPLITS = {
    top3: { label: 'Top 3 · 60 / 30 / 10', shares: [60, 30, 10] },
    top4: { label: 'Top 4 · 50 / 25 / 15 / 10', shares: [50, 25, 15, 10] },
    top6: { label: 'Top 6 · 40 / 22 / 14 / 10 / 8 / 6', shares: [40, 22, 14, 10, 8, 6] },
  };

  const DEFAULTS = { openingBid: 20, increment: 10, clock: 10, split: 'top4' };

  const yes = { ok: true };
  const no = (why) => ({ ok: false, why: why });

  // --- Setting up ------------------------------------------------------------

  // One player per line. A trailing digit is their skill level, and optional:
  // "Marcus Bell, 7" and "Marcus Bell (SL 7)" both read as { name, skill: 7 }.
  function parseField(text) {
    return String(text || '').split('\n').map((line) => {
      const m = line.trim().match(/^(.*?)[\s,;:(–-]+(?:sl\s*)?([1-9])\)?$/i);
      const name = (m ? m[1] : line).trim();
      return name ? { name: name, skill: m ? Number(m[2]) : null } : null;
    }).filter(Boolean);
  }

  function tidy(config) {
    const c = Object.assign({}, DEFAULTS, config);
    const whole = (n, low, high) => Math.min(Math.max(Math.round(Number(n)) || low, low), high);
    return {
      openingBid: whole(c.openingBid, 1, 100000),
      increment: whole(c.increment, 1, 100000),
      clock: whole(c.clock, 5, 120),
      split: SPLITS[c.split] ? c.split : DEFAULTS.split,
    };
  }

  function create(opts) {
    return {
      room: opts.room,
      name: opts.name,
      hostId: opts.hostId,
      config: tidy(opts.config),
      bidders: [], // { id, name, bot }
      lots: opts.players.map((p, i) => ({
        id: i + 1, name: p.name, skill: p.skill, status: 'pending', price: 0, owner: null,
      })),
      phase: 'lobby', // lobby → live ⇄ paused, live → hammer → live … → done
      current: -1,    // index of the lot on the block
      high: null,     // { bidder, amount }
      endsAt: 0,      // live: when the clock runs out. hammer: when the next player comes up.
      remaining: 0,   // paused: what the clock restarts with
      startedAt: 0,
      endedAt: 0,
      pausedAt: 0,
      pausedMs: 0,
      tickedAt: 0,
      finish: {},     // place → lot id, filled in once the tournament is played
    };
  }

  function bidder(s, id) {
    return s.bidders.find((b) => b.id === id) || null;
  }

  // Joining twice just updates your name, so a reload never makes a second you.
  function join(s, who) {
    const name = String(who.name || '').trim().slice(0, 24) || 'Bidder';
    const known = bidder(s, who.id);
    if (known) known.name = name;
    else s.bidders.push({ id: who.id, name: name, bot: !!who.bot });
  }

  // --- The auction -----------------------------------------------------------

  function open(s, index, now) {
    s.current = index;
    s.lots[index].status = 'live';
    s.high = null;
    s.phase = 'live';
    s.endsAt = now + s.config.clock * 1000;
  }

  function start(s, now) {
    if (s.phase !== 'lobby' || !s.lots.length) return no('closed');
    s.startedAt = s.tickedAt = now;
    open(s, 0, now);
    return yes;
  }

  function minBid(s) {
    return s.high ? s.high.amount + s.config.increment : s.config.openingBid;
  }

  // A bid is { bidder, lot, amount }. It names the player and a whole-dollar
  // amount rather than "one more raise", so nobody ever bids more than the
  // number they saw, or on a player other than the one they were looking at.
  function bid(s, b, now) {
    if (s.phase !== 'live' || b.lot !== s.lots[s.current].id) return no('closed');
    if (!bidder(s, b.bidder)) return no('unknown');
    if (s.high && s.high.bidder === b.bidder) return no('leading');
    if (!Number.isInteger(b.amount) || b.amount < minBid(s)) return no('low');
    s.high = { bidder: b.bidder, amount: b.amount };
    s.endsAt = now + s.config.clock * 1000; // every bid restarts the clock
    return yes;
  }

  function hammer(s, now) {
    const lot = s.lots[s.current];
    if (s.high) {
      lot.status = 'sold';
      lot.price = s.high.amount;
      lot.owner = s.high.bidder;
    } else {
      lot.status = 'passed';
    }
    s.phase = 'hammer';
    s.endsAt = now + HAMMER_MS;
    return lot.status;
  }

  // Stop the clock as of `at`. What it restarts with is never less than the
  // grace period and never more than a full clock.
  function stop(s, at) {
    s.remaining = Math.min(Math.max(s.endsAt - at, GRACE_MS), s.config.clock * 1000);
    s.pausedAt = at;
    s.phase = 'paused';
  }

  // Move time forward. Returns what just happened ('sold', 'passed', 'open',
  // 'done', 'stalled') or null. The host calls this a few times a second.
  function tick(s, now) {
    const last = s.tickedAt;
    s.tickedAt = now;
    if (s.phase === 'live') {
      // The host's device slept or reloaded mid-lot. Stop the clock where it
      // was last seen running, rather than sell a player nobody could bid on.
      if (now - last > STALL_MS) { stop(s, last); return 'stalled'; }
      if (now >= s.endsAt) return hammer(s, now);
    } else if (s.phase === 'hammer' && now >= s.endsAt) {
      const next = s.lots.findIndex((l) => l.status === 'pending');
      if (next !== -1) { open(s, next, now); return 'open'; }
      s.phase = 'done';
      s.current = -1;
      s.high = null;
      s.endedAt = now;
      return 'done';
    }
    return null;
  }

  function pause(s, now) {
    if (s.phase !== 'live') return no('closed');
    stop(s, now);
    return yes;
  }

  function unpause(s, now) {
    s.pausedMs += now - s.pausedAt;
    s.tickedAt = now;
  }

  function resume(s, now) {
    if (s.phase !== 'paused') return no('closed');
    unpause(s, now);
    s.phase = 'live';
    s.endsAt = now + s.remaining;
    return yes;
  }

  // The director pulls the player on the block: no sale, any bids are dropped.
  // Only from a pause, so it takes two deliberate taps.
  function skip(s, now) {
    if (s.phase !== 'paused') return no('closed');
    unpause(s, now);
    s.high = null;
    hammer(s, now);
    return yes;
  }

  // Milliseconds on the clock right now.
  function left(s, now) {
    if (s.phase === 'live') return Math.max(s.endsAt - now, 0);
    if (s.phase === 'paused') return s.remaining;
    return 0;
  }

  // --- The money -------------------------------------------------------------

  function pot(s) {
    return s.lots.reduce((sum, l) => sum + (l.status === 'sold' ? l.price : 0), 0);
  }

  // Whole dollars per place. Rounding leftovers go to first place, so the
  // places always add up to exactly the pot. Each row also carries who finished
  // there and who owns them, once the director has said.
  function payouts(s) {
    const total = pot(s);
    const rows = SPLITS[s.config.split].shares.map((pct, i) => {
      const lot = s.lots.find((l) => l.id === s.finish[i + 1]) || null;
      return {
        place: i + 1,
        pct: pct,
        amount: Math.floor(total * pct / 100),
        lot: lot,
        owner: lot && lot.owner ? bidder(s, lot.owner) : null,
      };
    });
    rows[0].amount += total - rows.reduce((sum, r) => sum + r.amount, 0);
    return rows;
  }

  // Record who finished in a place. A player can only finish once.
  function setFinish(s, place, lotId) {
    Object.keys(s.finish).forEach((p) => { if (s.finish[p] === lotId) delete s.finish[p]; });
    if (lotId) s.finish[place] = lotId;
    else delete s.finish[place];
  }

  // Everyone who bought someone, biggest spender first.
  function owners(s) {
    return s.bidders.map((b) => {
      const lots = s.lots.filter((l) => l.status === 'sold' && l.owner === b.id);
      return { id: b.id, name: b.name, lots: lots, spent: lots.reduce((sum, l) => sum + l.price, 0) };
    }).filter((o) => o.lots.length).sort((a, b) => b.spent - a.spent);
  }

  // --- Words and numbers -----------------------------------------------------

  // Roughly how long the auction runs, in minutes. Each player takes a few
  // bids' worth of back and forth, one last clock that runs out, and the hammer.
  const BIDDING_SECS = 12;
  function minutes(count, config) {
    const c = tidy(config);
    return Math.max(1, Math.round(count * (BIDDING_SECS + c.clock + HAMMER_MS / 1000) / 60));
  }

  // How long the auction actually ran, pauses taken out.
  function ran(s) {
    return Math.max(s.endedAt - s.startedAt - s.pausedMs, 0);
  }

  function roomCode(random) {
    const letters = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // nothing that reads two ways
    let code = '';
    for (let i = 0; i < 4; i++) code += letters[Math.floor((random || Math.random)() * letters.length)];
    return code;
  }

  const money = (n) => '$' + Number(n).toLocaleString('en-US');
  const ordinal = (n) => n + (['th', 'st', 'nd', 'rd'][n % 100 > 10 && n % 100 < 14 ? 0 : n % 10] || 'th');
  const duration = (ms) => {
    const secs = Math.round(ms / 1000);
    return secs < 60 ? secs + 's' : Math.floor(secs / 60) + 'm ' + (secs % 60) + 's';
  };

  // The whole result as plain text, for the group chat.
  function summary(s) {
    const lines = [s.name + ' · Calcutta', 'Pot ' + money(pot(s)) + ' · ' + s.lots.length + ' players', '', 'Payouts'];
    payouts(s).forEach((r) => {
      const who = !r.lot ? '' : '  ' + r.lot.name + (r.owner ? ', owned by ' + r.owner.name : ', not sold');
      lines.push(ordinal(r.place) + '  ' + money(r.amount) + ' (' + r.pct + '%)' + who);
    });
    lines.push('', 'Sales');
    s.lots.forEach((l) => {
      const who = l.status === 'sold' ? money(l.price) + '  ' + bidder(s, l.owner).name : 'no sale';
      lines.push(l.name + (l.skill ? ' (SL ' + l.skill + ')' : '') + '  ' + who);
    });
    return lines.join('\n');
  }

  const Calcutta = {
    HAMMER_MS, STALL_MS, GRACE_MS, SPLITS, DEFAULTS,
    parseField, create, bidder, join,
    start, minBid, bid, tick, pause, resume, skip, left,
    pot, payouts, setFinish, owners,
    minutes, ran, roomCode, money, ordinal, duration, summary,
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = Calcutta;
  else root.Calcutta = Calcutta;
})(typeof self !== 'undefined' ? self : this);
