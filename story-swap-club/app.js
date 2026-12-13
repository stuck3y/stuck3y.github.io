// Story Swap Club — a play place lends story figures for a few days.
//
// Guests (no account) browse the shelf, reserve, then pay and pick up at the desk.
// Staff sign in by email link and run the desk: hand over, take returns, issue
// late fees, and manage figures, locations, the team and the rules.
//
// The page holds a snapshot of the data in S, draws it, and after every change
// writes to the database and takes a fresh snapshot. The database enforces who
// may do what (see supabase/migrations); this file never has to be trusted.

(() => {
  'use strict';

  const db = supabase.createClient(CONFIG.url, CONFIG.key);

  const $ = (s, r = document) => r.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const money = (n) => '$' + Number(n).toFixed(2);
  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const DAY = 864e5;
  const MAX_FIGURES = 4;

  // --- State -----------------------------------------------------------------

  let S = { settings: {}, locations: [], figures: [], rentals: [], payments: [], team: [] };
  let email = null;      // who is signed in, if anyone
  let me = null;         // their row on the team, if they are staff
  let tab = 'out';
  let cart = [];
  let flying = false;
  let checkoutStep = { step: 1, done: null, error: '' };
  let photoDraft = null; // { blob, url } while a figure form is open

  const inStaffArea = () => location.hash === '#staff';
  const isSuperuser = () => me?.role === 'superuser';

  // --- Data ------------------------------------------------------------------

  // Unwrap a query: its rows, or throw its error.
  const rows = async (query) => {
    const { data, error } = await query;
    if (error) throw error;
    return data;
  };

  async function load() {
    const staffOnly = (query) => (me ? rows(query) : []);
    const [settings, locations, figures, rentals, payments, team] = await Promise.all([
      rows(db.from('settings').select('*').single()),
      rows(db.from('locations').select('*').order('name')),
      rows(db.rpc('shelf')),
      staffOnly(db.from('rentals').select('*').is('returned_at', null).is('cancelled_at', null).order('due_at')),
      staffOnly(db.from('payments').select('*, rental:rentals(guest_name, code)').order('created_at', { ascending: false }).limit(200)),
      staffOnly(db.from('staff').select('*').order('name')),
    ]);
    S = { settings, locations, figures, rentals, payments, team };
    cart = cart.filter((id) => figure(id) && !figure(id).back_at);
  }

  async function whoAmI() {
    const { data } = await db.auth.getSession();
    email = data.session?.user.email ?? null;
    me = email ? (await rows(db.from('staff').select('*').eq('email', email.toLowerCase())))[0] ?? null : null;
  }

  const figure = (id) => S.figures.find((f) => f.id === id);
  const place = (id) => S.locations.find((l) => l.id === id) ?? { name: 'the front desk' };
  const lateFeeFor = (rental) => S.payments.find((p) => p.rental_id === rental.id && p.kind === 'late_fee');

  // --- Rules -----------------------------------------------------------------

  const holdMs = () => S.settings.hold_minutes * 60e3;
  const isHold = (r) => !r.picked_up_at;
  const holdExpired = (r) => isHold(r) && Date.now() > new Date(r.reserved_at).getTime() + holdMs();
  const msLate = (r) => Date.now() - new Date(r.due_at).getTime();
  const status = (r) => (msLate(r) > 0 ? 'late' : msLate(r) > -DAY ? 'soon' : 'out');
  const daysLate = (r) => Math.max(1, Math.ceil(msLate(r) / DAY));
  const feeOwed = (r) => daysLate(r) * S.settings.late_fee_per_day;

  const cartTotal = () => cart.reduce((sum, id) => sum + Number(figure(id).price), 0);
  const cartPlaces = () => [...new Set(cart.map((id) => place(figure(id).location_id).name))].join(' and ');

  // --- Words -----------------------------------------------------------------
  // Dates read in the play place's timezone, wherever the phone thinks it is.

  const inZone = (options) => ({ timeZone: S.settings.timezone, ...options });
  const dayWords = (t) => new Date(t).toLocaleDateString('en-US', inZone({ weekday: 'long', month: 'short', day: 'numeric' }));
  const shortDay = (t) => new Date(t).toLocaleDateString('en-US', inZone({ month: 'short', day: 'numeric' }));
  const weekday = (t) => new Date(t).toLocaleDateString('en-US', inZone({ weekday: 'long' }));
  const clock = (t) => new Date(t).toLocaleTimeString('en-US', inZone({ hour: 'numeric', minute: '2-digit' })).toLowerCase();
  const hourWords = (h) => `${h % 12 || 12} ${h < 12 ? 'am' : 'pm'}`;
  const dueWords = (t) => `${dayWords(t)} by ${hourWords(S.settings.due_hour)}`;
  const nextDue = () => dueWords(Date.now() + S.settings.rental_days * DAY);
  const holdWords = () => {
    const m = S.settings.hold_minutes;
    return m % 60 ? plural(m, 'minute') : plural(m / 60, 'hour');
  };

  const PAYMENT_LABEL = { due_at_desk: 'Due at desk', paid: 'Paid', late_fee_due: 'Late fee due', refunded: 'Refunded', void: 'Not collected' };

  // --- Pictures ----------------------------------------------------------------

  // A figure without a photo gets a friendly stand-in, the same one every time.
  function placeholder(f) {
    const colors = ['#b9775a', '#8fa9c4', '#6f9a6b', '#e0a23c', '#7d8794', '#d2683f', '#8a6f9a', '#c98aa0'];
    const ears = [
      '<circle cx="33" cy="24" r="9"/><circle cx="67" cy="24" r="9"/>',
      '<rect x="31" y="2" width="11" height="32" rx="5.5"/><rect x="58" y="2" width="11" height="32" rx="5.5"/>',
      '<path d="M28 34 31 12 46 24zM72 34 69 12 54 24z"/>',
      '<path d="M25 36 27 7 48 24zM75 36 73 7 52 24z"/>',
    ];
    const n = [...String(f.id)].reduce((sum, c) => sum + c.charCodeAt(0), 0);
    return `<svg viewBox="0 0 100 100" role="img" aria-label="${esc(f.name)}"><g fill="${colors[n % colors.length]}">${ears[n % ears.length]}<circle cx="50" cy="40" r="22"/><path d="M29 90c0-22 6-32 21-32s21 10 21 32z"/></g><ellipse cx="50" cy="91" rx="27" ry="6" fill="#2a2320"/><circle cx="42" cy="39" r="2.6" fill="#2a2320"/><circle cx="58" cy="39" r="2.6" fill="#2a2320"/></svg>`;
  }
  const picture = (f) => (f.photo_url ? `<img src="${esc(f.photo_url)}" alt="${esc(f.name)}">` : placeholder(f));

  // The box with the chosen figures standing on it.
  const box = (ids) => `
    <div class="tray${ids.length ? ' on' : ''}">
      <div class="onbox">${ids.map((id) => `<div class="mini">${picture(figure(id))}</div>`).join('')}</div>
      <div class="glow"></div><div class="box"></div>
    </div>`;

  const PILL = {
    avail: '<span class="pill p-avail">Available</span>',
    out: '<span class="pill p-out">Out</span>',
    soon: '<span class="pill p-out">Due soon</span>',
    late: '<span class="pill p-late">Late</span>',
    hold: '<span class="pill p-plain">Reserved</span>',
  };

  // --- Guest: the shelf --------------------------------------------------------

  function shelfView() {
    const cards = S.figures.map((f) => {
      const chosen = cart.includes(f.id);
      const foot = f.back_at
        ? `${PILL.out}<span class="caption">${new Date(f.back_at) < Date.now() ? 'Back soon' : 'Back ' + weekday(f.back_at)}</span>`
        : `${PILL.avail}<span class="caption">${chosen ? 'On the box' : money(f.price)}</span>`;
      return `
        <button class="card" data-act="pick" data-id="${f.id}" ${f.back_at ? 'aria-disabled="true"' : `aria-pressed="${chosen}"`}>
          <span class="frame">${picture(f)}</span>
          <span class="heading">${esc(f.name)}</span>
          <span class="card-foot">${foot}</span>
        </button>`;
    }).join('');

    const n = cart.length;
    return `
      <section class="wrap shelf-pad">
        <h1 class="display">Pick a story.</h1>
        <p class="muted">Tap a figure to set it on the box. Keep it for ${plural(S.settings.rental_days, 'day')}.</p>
        ${cards ? `<div class="grid">${cards}</div>` : '<p class="empty" style="margin-top:var(--s6)">The shelf is being restocked. Ask at the front desk.</p>'}
      </section>
      <div class="dock"><div class="dock-in">
        <div id="stage">${box(cart)}</div>
        <div class="dock-text">
          <div class="heading">${n ? `${n} on the box` : 'The box is empty'}</div>
          <div class="caption">${n ? `${money(cartTotal())}, due back ${nextDue()}` : 'Tap a figure above to rent it'}</div>
        </div>
        <button class="btn primary" data-act="checkout" ${n ? '' : 'disabled'}>Check out</button>
      </div></div>`;
  }

  // The chosen figure hops from its card onto the box.
  function fly(card, id, done) {
    const frame = card.querySelector('.frame'), target = $('#stage .box');
    if (!frame || !target || !frame.animate) return done();
    const a = frame.getBoundingClientRect(), b = target.getBoundingClientRect();
    const el = document.createElement('div');
    el.className = 'fly';
    el.style.cssText = `left:${a.left}px;top:${a.top}px;width:${a.width}px;height:${a.height}px`;
    el.innerHTML = picture(figure(id));
    document.body.appendChild(el);
    frame.style.visibility = 'hidden';
    const scale = 46 / (a.width - 32);
    const dx = b.left + b.width / 2 - (a.left + a.width / 2);
    const dy = b.top - 17 - (a.top + a.height / 2);
    const hop = el.animate([
      { transform: 'translate(0,0) scale(1.08)' },
      { transform: `translate(${dx * 0.55}px,${Math.min(dy * 0.25, 0) - 36}px) scale(${(1 + scale) / 2})`, offset: 0.45 },
      { transform: `translate(${dx}px,${dy}px) scale(${scale})` },
    ], { duration: 320, easing: 'cubic-bezier(.3,1.25,.6,1)', fill: 'forwards' });
    hop.onfinish = hop.oncancel = () => { el.remove(); done(); };
  }

  // --- Guest: checkout ---------------------------------------------------------

  function checkoutSheet() {
    const { step, done, error } = checkoutStep;

    if (step === 3) return `
      ${box(done.ids)}
      <h2 class="display" tabindex="-1">All yours.</h2>
      <p>Thanks, ${esc(done.name)}. Pay ${money(done.total)} and pick up at the ${esc(done.places.toLowerCase())}. We'll hold it for ${holdWords()}.</p>
      <dl class="facts">
        <div><dt>Bring it back by</dt><dd>${dueWords(done.due)}</dd></div>
        <div><dt>Return to</dt><dd>${esc(done.places)}</dd></div>
        <div><dt>To pay at the desk</dt><dd>${money(done.total)}</dd></div>
        <div><dt>Late fee after that</dt><dd>${money(S.settings.late_fee_per_day)} per day, per figure</dd></div>
        <div><dt>Rental</dt><dd>${done.codes.map(esc).join(', ')}</dd></div>
      </dl>
      <div class="stack"><button class="btn primary" data-act="close">Done</button></div>`;

    if (!cart.length) return `
      <h2 class="title" tabindex="-1">The box is empty</h2>
      <p>Pick a figure from the shelf to start a rental.</p>
      ${error && `<p class="error">${esc(error)}</p>`}
      <div class="stack"><button class="btn primary" data-act="close">See the shelf</button></div>`;

    const total = money(cartTotal());

    if (step === 2) return `
      <form data-form="reserve">
        <h2 class="title" tabindex="-1">Your details</h2>
        <p class="muted">${total}, paid at the desk when you pick up. Due back ${nextDue()}.</p>
        <label class="field label">Your name<input name="name" required maxlength="80" autocomplete="name"></label>
        <label class="field label">Mobile number<input name="phone" type="tel" required autocomplete="tel" inputmode="tel">
          <span class="caption">Only used if we need to reach you about this rental.</span></label>
        ${error && `<p class="error">${esc(error)}</p>`}
        <div class="stack">
          <button class="btn primary">Reserve and pay ${total} at the desk</button>
          <button type="button" class="btn secondary" data-act="co-back">Back</button>
        </div>
      </form>`;

    const lines = cart.map((id) => `
      <li>
        <span><span class="heading">${esc(figure(id).name)}</span><br>
          <span class="caption">${money(figure(id).price)} for ${plural(S.settings.rental_days, 'day')}</span></span>
        ${cart.length > 1 ? `<button class="btn secondary" data-act="co-remove" data-id="${id}">Remove</button>` : ''}
      </li>`).join('');

    return `
      ${box(cart)}
      <h2 class="title" tabindex="-1">Your rental</h2>
      <ul class="lines">${lines}</ul>
      <dl class="facts">
        <div><dt>Due back</dt><dd>${nextDue()}</dd></div>
        <div><dt>Pick up and return</dt><dd>${esc(cartPlaces())}</dd></div>
        <div><dt>Late fee</dt><dd>${money(S.settings.late_fee_per_day)} per day, per figure</dd></div>
        <div><dt>Total at the desk</dt><dd>${total}</dd></div>
      </dl>
      <div class="stack">
        <button class="btn primary" data-act="co-next">Continue</button>
        ${cart.length < MAX_FIGURES ? '<button class="btn secondary" data-act="co-add">Add another</button>' : ''}
      </div>`;
  }

  function openCheckout() {
    checkoutStep = { step: 1, done: null, error: '' };
    openSheet(checkoutSheet);
  }

  const messageSheet = (title, body, button = 'OK') => () => `
    <h2 class="title" tabindex="-1">${esc(title)}</h2>
    <p style="margin-top:var(--s2)">${esc(body)}</p>
    <div class="stack"><button class="btn primary" data-act="close">${esc(button)}</button></div>`;

  // A printed code on a figure opens the page with ?f=<id>: straight to checkout.
  function followScannedCode() {
    const id = new URLSearchParams(location.search).get('f');
    if (!id) return;
    history.replaceState(null, '', location.pathname + location.hash);
    const f = figure(id);
    if (!f) return openSheet(messageSheet('That figure has left the shelf', 'Pick another story from the shelf.', 'See the shelf'));
    if (f.back_at) return openSheet(messageSheet(`${f.name} is out right now`, 'Ask at the front desk and we will help you find another story for today.', 'See the shelf'));
    cart = [id];
    render();
    openCheckout();
  }

  // --- Staff: signing in -------------------------------------------------------

  const signInView = (sentTo, error) => `
    <section class="wrap signin">
      <div class="head"><div>
        <h1 class="title">Staff sign in</h1>
        <p class="muted">We'll email you a link. No password to remember.</p>
      </div></div>
      ${sentTo ? `<p class="empty">Check ${esc(sentTo)} for your sign-in link. You can close this tab.</p>` : `
      <form data-form="signin" class="empty">
        <label class="field label" style="margin-top:0">Email<input name="email" type="email" required autocomplete="email"></label>
        ${error ? `<p class="error">${esc(error)}</p>` : ''}
        <div class="stack"><button class="btn primary">Email me a link</button></div>
      </form>`}
    </section>`;

  const notOnTeamView = () => `
    <section class="wrap signin">
      <div class="head"><div>
        <h1 class="title">Not on the team yet</h1>
        <p class="muted">${esc(email)} is signed in but hasn't been added as staff. Ask an admin to add this email on the Team tab.</p>
      </div></div>
      <button class="btn secondary" data-act="signout">Sign out</button>
    </section>`;

  // --- Staff: the desk ---------------------------------------------------------

  const head = (title, sub, action = '') => `
    <div class="head"><div><h1 class="title">${title}</h1>${sub ? `<p class="muted">${sub}</p>` : ''}</div>${action}</div>`;

  function staffView() {
    if (tab === 'settings' && !isSuperuser()) tab = 'out';
    const tabs = [['out', 'Out now'], ['figures', 'Figures'], ['billing', 'Billing'], ['locations', 'Locations'], ['team', 'Team'],
      ...(isSuperuser() ? [['settings', 'Settings']] : [])];
    const views = { out: outNowTab, figures: figuresTab, billing: billingTab, locations: locationsTab, team: teamTab, settings: settingsTab };
    return `
      <section class="wrap">
        <nav class="tabs" aria-label="Staff sections">
          ${tabs.map(([id, label]) => `<button class="btn" data-act="tab" data-tab="${id}" ${tab === id ? 'aria-current="page"' : ''}>${label}</button>`).join('')}
        </nav>
        ${views[tab]()}
      </section>`;
  }

  function rentalRow(r, { caption, notice = '', pill, actions }) {
    const f = figure(r.figure_id) ?? { id: r.figure_id, name: 'Removed figure' };
    return `
      <li class="row">
        <div class="thumb">${picture(f)}</div>
        <div class="row-body">
          <div class="heading">${esc(f.name)}</div>
          <div>${esc(r.guest_name)}, ${esc(r.guest_phone)}</div>
          <div class="caption">${esc(r.code)}. ${caption}</div>
          ${notice}
        </div>
        ${pill}
        <div class="row-act">${actions}</div>
      </li>`;
  }

  function outNowTab() {
    const holds = S.rentals.filter((r) => isHold(r) && !holdExpired(r));
    const out = S.rentals.filter((r) => !isHold(r));
    const late = out.filter((r) => status(r) === 'late');

    const holdRows = holds.map((r) => rentalRow(r, {
      caption: `Reserved at ${clock(r.reserved_at)}, held until ${clock(new Date(r.reserved_at).getTime() + holdMs())}. ${money(figure(r.figure_id)?.price ?? 0)} to collect.`,
      pill: PILL.hold,
      actions: `<button class="btn secondary" data-act="handover" data-id="${r.id}">Paid, hand it over</button>
                <button class="btn secondary" data-act="cancel-hold" data-id="${r.id}">Cancel</button>`,
    })).join('');

    const outRows = out.map((r) => {
      const st = status(r), fee = lateFeeFor(r);
      return rentalRow(r, {
        caption: `Out since ${shortDay(r.picked_up_at)}. Due ${dueWords(r.due_at)}. Return to ${esc(place(figure(r.figure_id)?.location_id).name)}.`,
        notice: st !== 'late' ? '' : `<div class="notice">${fee ? `Late fee issued: ${money(fee.amount)}` : `Late fee: ${money(feeOwed(r))} (${plural(daysLate(r), 'day')})`}</div>`,
        pill: PILL[st],
        actions: `<button class="btn secondary" data-act="return" data-id="${r.id}">Confirm return</button>
                  ${st === 'late' && !fee ? `<button class="btn secondary" data-act="fee" data-id="${r.id}">Issue late fee</button>` : ''}`,
      });
    }).join('');

    return `
      ${head('Out now', `${out.length} out, ${late.length} late${holds.length ? `, ${holds.length} waiting for pickup` : ''}`)}
      ${holdRows ? `<h2 class="heading section">Waiting for pickup</h2><ul class="rows">${holdRows}</ul><h2 class="heading section">With guests</h2>` : ''}
      ${outRows ? `<ul class="rows">${outRows}</ul>` : '<p class="empty">Every figure is on the shelf.</p>'}`;
  }

  function figuresTab() {
    const rentalOf = (f) => S.rentals.find((r) => r.figure_id === f.id && !holdExpired(r));
    const rowsHtml = S.figures.map((f) => {
      const r = rentalOf(f);
      return `
        <li class="row">
          <div class="thumb">${picture(f)}</div>
          <div class="row-body">
            <div class="heading">${esc(f.name)}</div>
            <div class="caption">${money(f.price)} per rental. ${esc(place(f.location_id).name)}.${r ? ` ${isHold(r) ? 'Reserved by' : 'With'} ${esc(r.guest_name)}.` : ''}</div>
          </div>
          ${PILL[!r ? 'avail' : isHold(r) ? 'hold' : status(r)]}
          <div class="row-act">
            <button class="btn secondary" data-act="fig-edit" data-id="${f.id}">Edit</button>
            <button class="btn secondary" data-act="fig-code" data-id="${f.id}">Show code</button>
            <button class="btn secondary" data-act="fig-remove" data-id="${f.id}" ${r ? 'disabled' : ''}>Remove</button>
          </div>
        </li>`;
    }).join('');
    const free = S.figures.filter((f) => !f.back_at).length;
    const canAdd = S.locations.length > 0;
    return `
      ${head('Figures', `${plural(S.figures.length, 'figure')}, ${free} available`, `<button class="btn primary" data-act="fig-add" ${canAdd ? '' : 'disabled'}>Add a figure</button>`)}
      ${rowsHtml ? `<ul class="rows">${rowsHtml}</ul>` : `<p class="empty">${canAdd ? 'No figures yet. Add the first one.' : 'Add a location first, then your figures.'}</p>`}`;
  }

  const figureForm = (f) => () => `
    <form data-form="figure">
      <input type="hidden" name="id" value="${f?.id ?? ''}">
      <h2 class="title" tabindex="-1">${f ? 'Edit figure' : 'Add a figure'}</h2>
      <label class="field label">Name<input name="name" required maxlength="80" value="${esc(f?.name)}"></label>
      <label class="field label">Photo<input type="file" accept="image/*" data-photo>
        <span class="caption">Take a photo or choose one. It is shown uncropped.</span></label>
      <div class="thumb prev" id="prev">${photoDraft ? `<img src="${photoDraft.url}" alt="">` : f ? picture(f) : ''}</div>
      <label class="field label">Price per rental<input name="price" type="number" min="0" step="0.5" required inputmode="decimal" value="${f?.price ?? S.settings.default_price}"></label>
      <label class="field label">Location<select name="location_id">
        ${S.locations.map((l) => `<option value="${l.id}" ${f?.location_id === l.id ? 'selected' : ''}>${esc(l.name)}</option>`).join('')}
      </select></label>
      <div class="stack"><button class="btn primary">Save</button><button type="button" class="btn secondary" data-act="close">Cancel</button></div>
    </form>`;

  const scanUrl = (f) => `${location.origin}${location.pathname}?f=${f.id}`;

  function codeSheet(f) {
    let svg = '';
    try {
      const q = qrcode(0, 'M');
      q.addData(scanUrl(f));
      q.make();
      svg = q.createSvgTag({ cellSize: 6, margin: 2, scalable: true });
    } catch (e) { /* the library didn't load; the link below still works */ }
    return () => `
      <h2 class="title" tabindex="-1">Code for ${esc(f.name)}</h2>
      <p class="muted">Print this and attach it to the figure or its shelf spot. Scanning it opens checkout with this figure on the box.</p>
      ${svg ? `<div class="qr">${svg}</div>` : ''}
      <p class="caption" style="text-align:center;overflow-wrap:anywhere">${esc(scanUrl(f))}</p>
      <div class="stack">
        ${svg ? '<button class="btn primary" data-act="print">Print</button>' : ''}
        <button class="btn secondary" data-act="close">Close</button>
      </div>`;
  }

  function billingTab() {
    // A reservation nobody collected is no longer money anyone owes.
    const lapsed = (p) => p.status === 'void' || (p.status === 'due_at_desk' && !S.rentals.some((r) => r.id === p.rental_id && !holdExpired(r)));
    const live = S.payments.filter((p) => !lapsed(p));
    const total = (st) => live.filter((p) => p.status === st).reduce((sum, p) => sum + Number(p.amount), 0);
    const tile = (label, value) => `<div class="sum"><div class="caption">${label}</div><div class="title">${money(value)}</div></div>`;
    const rowsHtml = live.map((p) => `
      <li class="row">
        <div class="row-body">
          <div class="heading">${esc(p.description)}</div>
          <div class="caption">${esc(p.rental?.guest_name)}. ${esc(p.rental?.code)}. ${shortDay(p.created_at)}.</div>
        </div>
        <div class="heading">${money(p.amount)}</div>
        <span class="pill p-plain">${PAYMENT_LABEL[p.status]}</span>
        <div class="row-act">${
          p.status === 'paid' ? `<button class="btn secondary" data-act="refund" data-id="${p.id}">Refund</button>`
          : p.status === 'late_fee_due' ? `<button class="btn secondary" data-act="markpaid" data-id="${p.id}">Mark paid</button>`
          : ''}</div>
      </li>`).join('');
    return `
      ${head('Billing', 'Money taken at the desk. Nothing is charged online.')}
      <div class="sums">${tile('Collected', total('paid'))}${tile('Late fees due', total('late_fee_due'))}${tile('Due at desk', total('due_at_desk'))}${tile('Refunded', total('refunded'))}</div>
      ${rowsHtml ? `<ul class="rows">${rowsHtml}</ul>` : '<p class="empty">No payments yet.</p>'}`;
  }

  function locationsTab() {
    const rowsHtml = S.locations.map((l) => {
      const n = S.figures.filter((f) => f.location_id === l.id).length;
      return `
        <li class="row">
          <div class="row-body">
            <div class="heading">${esc(l.name)}</div>
            <div class="caption">${l.note ? esc(l.note) + '. ' : ''}${plural(n, 'figure')} kept here.</div>
          </div>
          <div class="row-act">
            <button class="btn secondary" data-act="loc-edit" data-id="${l.id}">Edit</button>
            <button class="btn secondary" data-act="loc-remove" data-id="${l.id}" ${n ? 'disabled' : ''}>Remove</button>
          </div>
        </li>`;
    }).join('');
    return `
      ${head('Locations', 'Where figures are picked up and returned. A location with figures cannot be removed.', '<button class="btn primary" data-act="loc-add">Add a location</button>')}
      ${rowsHtml ? `<ul class="rows">${rowsHtml}</ul>` : '<p class="empty">No locations yet. Add the front desk to get started.</p>'}`;
  }

  const locationForm = (l) => () => `
    <form data-form="location">
      <input type="hidden" name="id" value="${l?.id ?? ''}">
      <h2 class="title" tabindex="-1">${l ? 'Edit location' : 'Add a location'}</h2>
      <label class="field label">Name<input name="name" required maxlength="60" value="${esc(l?.name)}"></label>
      <label class="field label">Note for guests<input name="note" maxlength="120" value="${esc(l?.note)}">
        <span class="caption">For example, opening hours or where to find it.</span></label>
      <div class="stack"><button class="btn primary">Save</button><button type="button" class="btn secondary" data-act="close">Cancel</button></div>
    </form>`;

  function teamTab() {
    const rowsHtml = S.team.map((u) => {
      const isMe = u.email === me.email;
      const canRemove = !isMe && (isSuperuser() || u.role !== 'superuser');
      return `
        <li class="row">
          <div class="row-body">
            <div class="heading">${esc(u.name)}${isMe ? ' (you)' : ''}</div>
            <div class="caption">${esc(u.email)}</div>
          </div>
          <span class="pill p-plain">${u.role === 'superuser' ? 'Superuser' : 'Admin'}</span>
          <div class="row-act">
            ${isSuperuser() && !isMe ? `<button class="btn secondary" data-act="role" data-email="${esc(u.email)}">${u.role === 'admin' ? 'Make superuser' : 'Make admin'}</button>` : ''}
            <button class="btn secondary" data-act="team-remove" data-email="${esc(u.email)}" ${canRemove ? '' : 'disabled'}>Remove</button>
          </div>
        </li>`;
    }).join('');
    return `
      ${head('Team', isSuperuser() ? 'Superusers can change roles and settings.' : 'Admins manage figures, rentals, billing and locations.', '<button class="btn primary" data-act="team-add">Add an admin</button>')}
      <ul class="rows">${rowsHtml}</ul>`;
  }

  const teamForm = () => `
    <form data-form="team">
      <h2 class="title" tabindex="-1">Add an admin</h2>
      <label class="field label">Name<input name="name" required maxlength="60"></label>
      <label class="field label">Email<input name="email" type="email" required>
        <span class="caption">They sign in at this page with this email. No invitation is sent.</span></label>
      <div class="stack"><button class="btn primary">Add admin</button><button type="button" class="btn secondary" data-act="close">Cancel</button></div>
    </form>`;

  function settingsTab() {
    const s = S.settings;
    const hours = [12, 13, 14, 15, 16, 17, 18, 19, 20].map((h) => `<option value="${h}" ${s.due_hour === h ? 'selected' : ''}>${hourWords(h)}</option>`).join('');
    return `
      ${head('Settings', 'Superusers only. These rules apply to every new rental.')}
      <form data-form="settings" class="empty" style="max-width:520px">
        <label class="field label" style="margin-top:0">Rental length in days<input name="rental_days" type="number" min="1" max="30" required value="${s.rental_days}"></label>
        <label class="field label">Due by<select name="due_hour">${hours}</select></label>
        <label class="field label">Late fee per day<input name="late_fee_per_day" type="number" min="0" step="0.5" required value="${s.late_fee_per_day}"></label>
        <label class="field label">Default price for a new figure<input name="default_price" type="number" min="0" step="0.5" required value="${s.default_price}"></label>
        <label class="field label">Hold a reservation for (minutes)<input name="hold_minutes" type="number" min="15" step="15" required value="${s.hold_minutes}">
          <span class="caption">A reserved figure nobody collects goes back on the shelf after this.</span></label>
        <div class="stack"><button class="btn primary">Save settings</button></div>
      </form>`;
  }

  // --- Sheet -------------------------------------------------------------------

  const sheet = $('#sheet'), scrim = $('#scrim'), app = $('#app');
  let sheetView = null, pendingConfirm = null;

  function drawSheet(focus) {
    if (!sheetView) return;
    sheet.innerHTML = sheetView();
    if (focus) { $('[tabindex="-1"]', sheet)?.focus({ preventScroll: true }); sheet.scrollTop = 0; }
  }
  function openSheet(view) {
    sheetView = view;
    sheet.hidden = scrim.hidden = false;
    drawSheet(true);
    requestAnimationFrame(() => requestAnimationFrame(() => sheet.classList.add('open')));
  }
  function closeSheet() {
    if (!sheetView) return;
    if (photoDraft) URL.revokeObjectURL(photoDraft.url);
    sheetView = pendingConfirm = photoDraft = null;
    sheet.classList.remove('open');
    scrim.hidden = true;
    setTimeout(() => { if (!sheetView) { sheet.hidden = true; sheet.innerHTML = ''; } }, reducedMotion ? 0 : 280);
  }
  // Ask before anything that takes something away or moves money.
  function confirmSheet(title, body, label, action) {
    pendingConfirm = action;
    openSheet(() => `
      <h2 class="title" tabindex="-1">${esc(title)}</h2>
      <p style="margin-top:var(--s2)">${esc(body)}</p>
      <div class="stack"><button class="btn primary" data-act="confirm">${esc(label)}</button><button class="btn secondary" data-act="close">Cancel</button></div>`);
  }

  // --- Drawing -----------------------------------------------------------------

  let signInState = { sentTo: null, error: '' };

  function render() {
    const staff = inStaffArea();
    $('#nav').innerHTML = staff
      ? `<a class="btn" href="#shelf">Shelf</a>${email ? '<button class="btn" data-act="signout">Sign out</button>' : ''}`
      : '<a class="btn" href="#staff">Staff</a>';
    app.innerHTML = !staff ? shelfView()
      : !email ? signInView(signInState.sentTo, signInState.error)
      : !me ? notOnTeamView()
      : staffView();
  }

  async function refresh() {
    await load();
    render();
  }

  // --- What staff and guests can do ----------------------------------------------

  const rental = (id) => S.rentals.find((r) => r.id === id);
  const now = () => new Date().toISOString();
  const write = (query) => rows(query).then(refresh);

  const acts = {
    close: () => { closeSheet(); render(); },
    confirm: async () => { const action = pendingConfirm; closeSheet(); await action?.(); },
    tab: (d) => { tab = d.tab; render(); },
    print: () => window.print(),

    pick(d, el) {
      if (flying || el.getAttribute('aria-disabled') === 'true') return;
      if (cart.includes(d.id)) { cart = cart.filter((id) => id !== d.id); return render(); }
      if (cart.length >= MAX_FIGURES) return openSheet(messageSheet('The box is full', `You can take up to ${MAX_FIGURES} figures at a time.`));
      const land = () => { cart.push(d.id); render(); };
      if (cart.length || reducedMotion) { land(); return openCheckout(); }
      flying = true;
      fly(el, d.id, () => {
        land();
        $('#stage .tray')?.classList.add('land');
        setTimeout(() => { flying = false; openCheckout(); }, 300);
      });
    },
    checkout: openCheckout,
    'co-next': () => { checkoutStep.step = 2; drawSheet(true); },
    'co-back': () => { checkoutStep = { step: 1, done: null, error: '' }; drawSheet(true); },
    'co-add': () => { closeSheet(); render(); },
    'co-remove': (d) => { cart = cart.filter((id) => id !== d.id); drawSheet(); render(); },

    signout: async () => { await db.auth.signOut(); email = me = null; signInState = { sentTo: null, error: '' }; await refresh(); },

    async handover(d) {
      await rows(db.from('rentals').update({ picked_up_at: now() }).eq('id', d.id));
      await write(db.from('payments').update({ status: 'paid' }).eq('rental_id', d.id).eq('status', 'due_at_desk'));
    },
    'cancel-hold'(d) {
      const r = rental(d.id);
      confirmSheet('Cancel reservation', `${figure(r.figure_id)?.name} goes back on the shelf. ${r.guest_name} is not charged.`, 'Cancel reservation', async () => {
        await rows(db.from('rentals').update({ cancelled_at: now() }).eq('id', r.id));
        await write(db.from('payments').update({ status: 'void' }).eq('rental_id', r.id).eq('status', 'due_at_desk'));
      });
    },
    return(d) {
      const r = rental(d.id), f = figure(r.figure_id);
      const unbilled = status(r) === 'late' && !lateFeeFor(r) ? ' No late fee has been issued.' : '';
      confirmSheet('Confirm return', `${f?.name} from ${r.guest_name}. It goes back on the shelf at ${place(f?.location_id).name} as available.${unbilled}`, 'Confirm return',
        () => write(db.from('rentals').update({ returned_at: now() }).eq('id', r.id)));
    },
    fee(d) {
      const r = rental(d.id), f = figure(r.figure_id), amount = feeOwed(r);
      confirmSheet('Issue late fee', `Late fee: ${money(amount)} (${plural(daysLate(r), 'day')}) for ${f?.name}. ${r.guest_name}, ${r.guest_phone}, pays it at the desk.`, `Issue ${money(amount)} late fee`,
        () => write(db.from('payments').insert({ rental_id: r.id, kind: 'late_fee', description: `Late fee: ${f?.name}`, amount, status: 'late_fee_due' })));
    },
    refund(d) {
      const p = S.payments.find((x) => x.id === d.id);
      confirmSheet('Refund payment', `Record a ${money(p.amount)} refund to ${p.rental?.guest_name} for "${p.description}". Hand the money back at the desk.`, `Refund ${money(p.amount)}`,
        () => write(db.from('payments').update({ status: 'refunded' }).eq('id', p.id)));
    },
    markpaid: (d) => write(db.from('payments').update({ status: 'paid' }).eq('id', d.id)),

    'fig-add': () => openSheet(figureForm(null)),
    'fig-edit': (d) => openSheet(figureForm(figure(d.id))),
    'fig-code': (d) => openSheet(codeSheet(figure(d.id))),
    'fig-remove'(d) {
      const f = figure(d.id);
      confirmSheet('Remove figure', `${f.name} will leave the shelf. Past rentals and payments stay on record.`, 'Remove figure',
        () => write(db.from('figures').update({ retired: true }).eq('id', f.id)));
    },

    'loc-add': () => openSheet(locationForm(null)),
    'loc-edit': (d) => openSheet(locationForm(S.locations.find((l) => l.id === d.id))),
    'loc-remove'(d) {
      const l = S.locations.find((x) => x.id === d.id);
      confirmSheet('Remove location', `${l.name} will no longer be offered for pickup or return.`, 'Remove location',
        () => write(db.from('locations').delete().eq('id', l.id)));
    },

    'team-add': () => openSheet(teamForm),
    'team-remove'(d) {
      const u = S.team.find((x) => x.email === d.email);
      confirmSheet('Remove from the team', `${u.name} (${u.email}) will lose access to the staff screens.`, `Remove ${u.name}`,
        () => write(db.from('staff').delete().eq('email', u.email)));
    },
    role(d) {
      const u = S.team.find((x) => x.email === d.email);
      return write(db.from('staff').update({ role: u.role === 'admin' ? 'superuser' : 'admin' }).eq('email', u.email));
    },
  };

  const forms = {
    async reserve(v) {
      const ids = [...cart], total = cartTotal(), places = cartPlaces();
      const { data, error } = await db.rpc('checkout', { figure_ids: ids, guest_name: v.name, guest_phone: v.phone });
      if (error) {
        await load(); // someone may have beaten them to it; show the shelf as it is now
        checkoutStep = { step: cart.length ? 2 : 1, done: null, error: error.message };
        drawSheet(true);
        return render();
      }
      checkoutStep = { step: 3, done: { ids, total, places, name: v.name.trim(), due: data[0].due_at, codes: data.map((r) => r.code) } };
      cart = [];
      drawSheet(true);
      // Keep the reserved figures drawable on the confirmation, then catch up.
      const reserved = ids.map(figure);
      await load();
      S.figures = [...S.figures, ...reserved.filter((f) => !figure(f.id))];
      render();
    },

    async signin(v) {
      const { error } = await db.auth.signInWithOtp({ email: v.email.trim(), options: { emailRedirectTo: `${location.origin}${location.pathname}?staff` } });
      signInState = error ? { sentTo: null, error: error.message } : { sentTo: v.email.trim(), error: '' };
      render();
    },

    async figure(v) {
      const data = { name: v.name.trim(), price: Math.max(0, Number(v.price) || 0), location_id: v.location_id };
      if (photoDraft) data.photo_url = await uploadPhoto(photoDraft.blob);
      closeSheet();
      await write(v.id ? db.from('figures').update(data).eq('id', v.id) : db.from('figures').insert(data));
    },
    async location(v) {
      const data = { name: v.name.trim(), note: v.note.trim() };
      closeSheet();
      await write(v.id ? db.from('locations').update(data).eq('id', v.id) : db.from('locations').insert(data));
    },
    async team(v) {
      closeSheet();
      await write(db.from('staff').insert({ name: v.name.trim(), email: v.email.trim().toLowerCase(), role: 'admin' }));
    },
    async settings(v) {
      await write(db.from('settings').update({
        rental_days: Number(v.rental_days), due_hour: Number(v.due_hour),
        late_fee_per_day: Number(v.late_fee_per_day), default_price: Number(v.default_price), hold_minutes: Number(v.hold_minutes),
      }).eq('id', true));
      const saved = $('[data-form=settings] .primary');
      if (saved) saved.textContent = 'Saved';
    },
  };

  // --- Photos --------------------------------------------------------------------

  // Phone photos are huge; shrink to a web-sized JPEG before keeping it.
  async function shrink(file, edge = 900) {
    const image = await createImageBitmap(file);
    const scale = Math.min(1, edge / Math.max(image.width, image.height));
    const canvas = Object.assign(document.createElement('canvas'), { width: Math.round(image.width * scale), height: Math.round(image.height * scale) });
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff'; // the card it sits on is white
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    return new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85));
  }

  async function uploadPhoto(blob) {
    const path = `${crypto.randomUUID()}.jpg`;
    const { error } = await db.storage.from('figures').upload(path, blob, { contentType: 'image/jpeg' });
    if (error) throw error;
    return db.storage.from('figures').getPublicUrl(path).data.publicUrl;
  }

  // --- Wiring --------------------------------------------------------------------

  // One thing at a time: a second tap while the first is saving does nothing.
  let busy = false;
  async function run(work) {
    if (busy) return;
    busy = true;
    document.body.dataset.busy = '';
    try { await work(); }
    catch (e) {
      console.error(e);
      openSheet(messageSheet("That didn't save", e.message || 'Check your connection and try again.'));
      load().then(render).catch(() => {});
    }
    finally { busy = false; delete document.body.dataset.busy; }
  }

  document.addEventListener('click', (e) => {
    const el = e.target.closest('[data-act]');
    if (el && !el.disabled && acts[el.dataset.act]) run(() => acts[el.dataset.act](el.dataset, el));
  });
  document.addEventListener('submit', (e) => {
    e.preventDefault();
    const handler = forms[e.target.dataset.form];
    if (handler) run(() => handler(Object.fromEntries(new FormData(e.target)), e.target));
  });
  document.addEventListener('change', (e) => {
    const file = e.target.matches('[data-photo]') && e.target.files[0];
    if (file) run(async () => {
      const blob = await shrink(file);
      photoDraft = { blob, url: URL.createObjectURL(blob) };
      $('#prev').innerHTML = `<img src="${photoDraft.url}" alt="">`;
    });
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && sheetView) acts.close(); });

  window.addEventListener('hashchange', () => { closeSheet(); render(); window.scrollTo(0, 0); });

  // The desk and the shelf stay current without anyone reloading.
  const quietRefresh = () => { if (!document.hidden && !busy && !sheetView && !flying) refresh().catch(() => {}); };
  document.addEventListener('visibilitychange', quietRefresh);
  setInterval(quietRefresh, 60e3);

  db.auth.onAuthStateChange((event) => {
    if (event === 'SIGNED_OUT') { email = me = null; render(); }
  });

  (async function start() {
    try {
      // A sign-in link lands on ?staff; send it to the staff area.
      if (new URLSearchParams(location.search).has('staff')) {
        await db.auth.getSession(); // let the link's token be read from the address first
        history.replaceState(null, '', location.pathname + '#staff');
      }
      await whoAmI();
      await refresh();
      followScannedCode();
    } catch (e) {
      console.error(e);
      app.innerHTML = '<section class="wrap"><p class="empty">The shelf couldn\'t be reached. Check your connection and reload.</p></section>';
    }
  })();
})();
