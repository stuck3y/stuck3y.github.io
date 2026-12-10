// Tests for the Calcutta auction engine.  Run:  node apps/calcutta/test.js
'use strict';

const E = require('./engine.js');

let passed = 0;
const failures = [];

function test(name, fn) {
  try { fn(); passed++; }
  catch (e) { failures.push(name + '\n    ' + String(e.message).split('\n').join('\n    ')); }
}

function same(got, want) {
  const a = JSON.stringify(got), b = JSON.stringify(want);
  if (a !== b) throw new Error('got  ' + a + '\nwant ' + b);
}

const SEC = 1000;

// A three-player room with two bidders, opened at t = 0 on a 10 second clock.
function room(config) {
  const s = E.create({
    room: 'TEST', name: 'Test Open', hostId: 'ann',
    players: E.parseField('Marcus Bell, 7\nCody Marsh, 4\nTrina Boone'),
    config: Object.assign({ openingBid: 20, increment: 10, clock: 10, split: 'top3' }, config),
  });
  E.join(s, { id: 'ann', name: 'Ann' });
  E.join(s, { id: 'bo', name: 'Bo' });
  E.start(s, 0);
  return s;
}

// Bid on whoever is on the block.
function bid(s, who, amount, now) {
  return E.bid(s, { bidder: who, lot: s.current + 1, amount: amount }, now);
}

// Tick once a second from `from` up to and including `to`, collecting what happened.
function run(s, from, to) {
  const events = [];
  for (let t = from; t <= to; t += SEC) {
    const e = E.tick(s, t);
    if (e) events.push(e + '@' + t / SEC);
  }
  return events;
}

// --- Reading the field ---

test('a field reads names and optional skill levels', () => {
  same(E.parseField('Marcus Bell, 7\n\n  Cody Marsh 4 \nJo Beth Sims (SL 5)\nTrina Boone\nRay - 6'), [
    { name: 'Marcus Bell', skill: 7 },
    { name: 'Cody Marsh', skill: 4 },
    { name: 'Jo Beth Sims', skill: 5 },
    { name: 'Trina Boone', skill: null },
    { name: 'Ray', skill: 6 },
  ]);
});

test('a number that is part of the name is not a skill level', () => {
  same(E.parseField('Player 12\nTable 10'), [
    { name: 'Player 12', skill: null },
    { name: 'Table 10', skill: null },
  ]);
});

test('bad settings fall back to something playable', () => {
  const s = E.create({ room: 'X', name: 'X', hostId: 'a', players: [], config: { openingBid: '', increment: -5, clock: 1, split: 'nope' } });
  same(s.config, { openingBid: 1, increment: 1, clock: 5, split: 'top4' });
});

// --- Bidding ---

test('the first player comes up when the auction starts', () => {
  const s = room();
  same([s.phase, s.lots[0].status, E.minBid(s), E.left(s, 0)], ['live', 'live', 20, 10 * SEC]);
});

test('an auction with nobody in it does not start', () => {
  const s = E.create({ room: 'X', name: 'X', hostId: 'a', players: [], config: {} });
  same(E.start(s, 0), { ok: false, why: 'closed' });
});

test('each bid raises the ask and restarts the clock', () => {
  const s = room();
  same(bid(s, 'ann', 20, 4 * SEC), { ok: true });
  same([E.minBid(s), E.left(s, 4 * SEC)], [30, 10 * SEC]);
  same(bid(s, 'bo', 30, 9 * SEC), { ok: true });
  same([s.high, E.minBid(s), E.left(s, 9 * SEC)], [{ bidder: 'bo', amount: 30 }, 40, 10 * SEC]);
});

test('a jump bid is allowed', () => {
  const s = room();
  same(bid(s, 'ann', 100, SEC), { ok: true });
  same(E.minBid(s), 110);
});

test('bids that should not count are turned away with a reason', () => {
  const s = room();
  same(bid(s, 'ann', 10, SEC).why, 'low');
  same(bid(s, 'ann', 20.5, SEC).why, 'low');
  same(bid(s, 'nobody', 20, SEC).why, 'unknown');
  bid(s, 'ann', 20, SEC);
  same(bid(s, 'ann', 30, SEC).why, 'leading');
  same(bid(s, 'bo', 20, SEC).why, 'low'); // Bo tapped "Bid $20" a moment too late
  E.pause(s, 2 * SEC);
  same(bid(s, 'bo', 30, 2 * SEC).why, 'closed');
});

test('a bid for a player who has left the block does not land on the next one', () => {
  const s = room();
  run(s, SEC, 13 * SEC); // Marcus passes, Cody comes up at the same opening bid
  same(s.current, 1);
  same(E.bid(s, { bidder: 'ann', lot: 1, amount: 20 }, 13 * SEC).why, 'closed');
  same(s.high, null);
});

// --- The clock ---

test('the high bidder buys the player when the clock runs out', () => {
  const s = room();
  run(s, SEC, 3 * SEC);
  bid(s, 'bo', 20, 3 * SEC);
  same(run(s, 4 * SEC, 13 * SEC), ['sold@13']);
  same([s.phase, s.lots[0].status, s.lots[0].price, s.lots[0].owner], ['hammer', 'sold', 20, 'bo']);
});

test('a player nobody bids on is passed, not sold', () => {
  const s = room();
  same(run(s, SEC, 10 * SEC), ['passed@10']);
  same([s.lots[0].status, E.pot(s)], ['passed', 0]);
});

test('the next player comes up after the hammer, with a fresh clock and no bids', () => {
  const s = room();
  bid(s, 'bo', 20, SEC);
  same(run(s, 2 * SEC, 14 * SEC), ['sold@11', 'open@14']);
  same([s.current, s.high, E.minBid(s), E.left(s, 14 * SEC)], [1, null, 20, 10 * SEC]);
});

test('no bid is taken during the hammer', () => {
  const s = room();
  run(s, SEC, 10 * SEC);
  same(bid(s, 'ann', 20, 11 * SEC).why, 'closed');
});

test('the auction ends after the last player and reports how long it ran', () => {
  const s = room();
  const events = run(s, SEC, 60 * SEC);
  same(events, ['passed@10', 'open@13', 'passed@23', 'open@26', 'passed@36', 'done@39']);
  same([s.phase, s.current, E.duration(E.ran(s))], ['done', -1, '39s']);
});

// --- Pausing ---

test('a pause holds the clock and a resume gives back what was left', () => {
  const s = room();
  run(s, SEC, 2 * SEC);
  E.pause(s, 2 * SEC);
  same(run(s, 3 * SEC, 300 * SEC), []);
  same(E.left(s, 300 * SEC), 8 * SEC);
  E.resume(s, 300 * SEC);
  same(run(s, 301 * SEC, 308 * SEC), ['passed@308']);
});

test('resuming late in a lot gives bidders a few seconds to find their feet', () => {
  const s = room();
  run(s, SEC, 9 * SEC);
  E.pause(s, 9.5 * SEC);
  same(E.left(s, 9.5 * SEC), E.GRACE_MS);
});

test('paused time does not count toward how long the auction ran', () => {
  const s = room();
  run(s, SEC, 2 * SEC);
  E.pause(s, 2 * SEC);
  E.resume(s, 1000 * SEC);
  run(s, 1001 * SEC, 1100 * SEC);
  same(E.duration(E.ran(s)), '39s');
});

test('if the host sleeps mid-lot the clock stops instead of selling', () => {
  const s = room();
  bid(s, 'ann', 20, SEC);
  run(s, 2 * SEC, 4 * SEC);            // clock would run out at 11s
  same(E.tick(s, 600 * SEC), 'stalled'); // the phone was locked for ten minutes
  same([s.phase, s.lots[0].status, E.left(s, 600 * SEC)], ['paused', 'live', 7 * SEC]);
  E.resume(s, 601 * SEC);
  same(run(s, 602 * SEC, 608 * SEC), ['sold@608']);
  same(s.lots[0].owner, 'ann');
});

test('a stall never hands back more than a full clock', () => {
  const s = room();
  run(s, SEC, 2 * SEC);
  bid(s, 'ann', 20, 900 * SEC); // a bid lands just as the host wakes, before its next tick
  same(E.tick(s, 900 * SEC), 'stalled');
  same(E.left(s, 900 * SEC), 10 * SEC);
});

test('skipping pulls the player with no sale, even if there were bids', () => {
  const s = room();
  bid(s, 'ann', 50, SEC);
  same(E.skip(s, 2 * SEC).why, 'closed'); // only from a pause
  E.pause(s, 2 * SEC);
  same(E.skip(s, 3 * SEC), { ok: true });
  same([s.phase, s.lots[0].status, s.lots[0].owner, E.pot(s)], ['hammer', 'passed', null, 0]);
  same(run(s, 4 * SEC, 6 * SEC), ['open@6']);
});

// --- The money ---

// Sell all three players: Marcus to Ann for $120, Cody to Bo for $40, Trina to Ann for $20.
function sold() {
  const s = room();
  bid(s, 'ann', 120, SEC);
  run(s, 2 * SEC, 14 * SEC);
  bid(s, 'bo', 40, 15 * SEC);
  run(s, 16 * SEC, 28 * SEC);
  bid(s, 'ann', 20, 29 * SEC);
  run(s, 30 * SEC, 45 * SEC);
  return s;
}

test('the pot is what was paid for every player sold', () => {
  const s = sold();
  same([s.phase, E.pot(s)], ['done', 180]);
});

test('payouts follow the split', () => {
  same(E.payouts(sold()).map((r) => [r.place, r.pct, r.amount]), [[1, 60, 108], [2, 30, 54], [3, 10, 18]]);
});

test('payouts always add up to the pot, with the odd dollars going to first', () => {
  Object.keys(E.SPLITS).forEach((split) => {
    for (let price = 1; price <= 500; price++) {
      const s = room({ split: split });
      bid(s, 'ann', price < 20 ? 20 + price : price, SEC);
      run(s, 2 * SEC, 12 * SEC);
      const rows = E.payouts(s);
      const total = rows.reduce((sum, r) => sum + r.amount, 0);
      if (total !== E.pot(s)) throw new Error(split + ' pays ' + total + ' from a pot of ' + E.pot(s));
      if (rows.some((r, i) => i && r.amount > rows[i - 1].amount)) throw new Error(split + ' pays a lower place more at ' + E.pot(s));
    }
  });
});

test('owners are listed with what they bought, biggest spender first', () => {
  same(E.owners(sold()).map((o) => [o.name, o.spent, o.lots.map((l) => l.name)]), [
    ['Ann', 140, ['Marcus Bell', 'Trina Boone']],
    ['Bo', 40, ['Cody Marsh']],
  ]);
});

test('naming the finishers shows who gets paid', () => {
  const s = sold();
  E.setFinish(s, 1, 2); // Cody wins it
  E.setFinish(s, 2, 1);
  same(E.payouts(s).map((r) => [r.amount, r.lot && r.lot.name, r.owner && r.owner.name]), [
    [108, 'Cody Marsh', 'Bo'],
    [54, 'Marcus Bell', 'Ann'],
    [18, null, null],
  ]);
});

test('a player can only finish in one place', () => {
  const s = sold();
  E.setFinish(s, 1, 2);
  E.setFinish(s, 3, 2);
  same(s.finish, { 3: 2 });
  E.setFinish(s, 3, 0);
  same(s.finish, {});
});

test('a finisher nobody bought has no owner to pay', () => {
  const s = room();
  run(s, SEC, 10 * SEC);
  E.setFinish(s, 1, 1);
  const first = E.payouts(s)[0];
  same([first.lot.name, first.owner], ['Marcus Bell', null]);
});

// --- Odds and ends ---

test('joining again updates the name instead of adding a second bidder', () => {
  const s = room();
  E.join(s, { id: 'bo', name: '  Bo Jackson  ' });
  same(s.bidders.map((b) => b.name), ['Ann', 'Bo Jackson']);
});

test('the summary reads as plain text', () => {
  const s = sold();
  E.setFinish(s, 1, 1);
  same(E.summary(s).split('\n'), [
    'Test Open · Calcutta',
    'Pot $180 · 3 players',
    '',
    'Payouts',
    '1st  $108 (60%)  Marcus Bell, owned by Ann',
    '2nd  $54 (30%)',
    '3rd  $18 (10%)',
    '',
    'Sales',
    'Marcus Bell (SL 7)  $120  Ann',
    'Cody Marsh (SL 4)  $40  Bo',
    'Trina Boone  $20  Ann',
  ]);
});

test('ordinals, money and durations format the way people say them', () => {
  same([1, 2, 3, 4, 11, 12, 13, 21, 22].map(E.ordinal), ['1st', '2nd', '3rd', '4th', '11th', '12th', '13th', '21st', '22nd']);
  same([E.money(25000), E.duration(252 * SEC), E.duration(41 * SEC)], ['$25,000', '4m 12s', '41s']);
});

test('a hundred players on a ten second clock is about forty minutes', () => {
  same(E.minutes(100, { clock: 10 }), 41);
});

test('room codes are four characters that cannot be misread', () => {
  for (let i = 0; i < 200; i++) {
    const code = E.roomCode();
    if (!/^[A-HJ-NP-Z2-9]{4}$/.test(code)) throw new Error('bad code ' + code);
  }
});

if (failures.length) {
  console.log(failures.map((f) => '✗ ' + f).join('\n\n'));
  console.log('\n' + passed + ' passed, ' + failures.length + ' failed');
  process.exit(1);
}
console.log(passed + ' passed');
