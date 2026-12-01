import * as M from './money.js';

// ================= state =================
const LS = localStorage;
const S = {
  key: LS.getItem('accessKey') || '',
  adminKey: LS.getItem('adminKey') || '',
  actor: LS.getItem('actor') || '',
  data: null,
  weekOffset: 0,
  // Main page "This week" filters: a character's IGN and a party id, '' = all. Kept per device.
  weekFilter: { char: LS.getItem('weekChar') || '', party: LS.getItem('weekParty') || '' },
  authError: '',
};
let D = {}; // indexes built from S.data

const $app = document.getElementById('app');
const $nav = document.getElementById('nav');
const $modal = document.getElementById('modal');
const $modalForm = document.getElementById('modal-form');

// ================= utils =================
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const byId = (arr) => new Map(arr.map((x) => [x.id, x]));
const group = (arr, key) => {
  const m = new Map();
  for (const x of arr) { const k = key(x); if (!m.has(k)) m.set(k, []); m.get(k).push(x); }
  return m;
};
const fmtDate = (iso) => new Date(iso).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
const fmtDateTime = (iso) => new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const toLocalInput = (d) => { const x = new Date(d); x.setMinutes(x.getMinutes() - x.getTimezoneOffset()); return x.toISOString().slice(0, 16); };
const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

let toastTimer;
function toast(msg, err = false) {
  const t = document.getElementById('toast');
  t.textContent = msg; t.className = 'show' + (err ? ' err' : '');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => (t.className = ''), err ? 4000 : 2000);
}

/** Amount with tap-to-see-exact and a copy button. */
function amt(n, currency, { copy = true } = {}) {
  const short = M.fmtShort(n, currency), exact = M.fmtExact(n, currency);
  const raw = currency === 'SGD' ? (n / 100).toFixed(2) : String(n);
  return `<span class="amt" data-act="amt" data-short="${esc(short)}" data-exact="${esc(exact)}" title="${esc(exact)}">${esc(short)}</span>` +
    (copy ? `<button type="button" class="copy" data-act="copy" data-v="${esc(raw)}" title="Copy exact">📋</button>` : '');
}

// ================= api =================
async function api(method, path, body) {
  const headers = { 'content-type': 'application/json', 'x-actor': encodeURIComponent(S.actor) };
  if (S.key) headers['x-access-key'] = S.key;
  if (S.adminKey) headers['x-admin-key'] = S.adminKey;
  const res = await fetch('/api' + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const e = new Error(json.error || `${res.status} ${res.statusText}`); e.status = res.status; throw e;
  }
  return json;
}

async function reload() {
  S.data = await api('GET', '/data');
  const d = S.data;
  D = {
    persons: byId(d.persons), chars: byId(d.characters), bosses: byId(d.bosses), parties: byId(d.parties),
    clears: byId(d.clears), drops: byId(d.drops),
    charsByPerson: group(d.characters, (c) => c.person_id),
    membersByParty: group(d.party_members, (m) => m.party_id),
    bossesByParty: group(d.party_bosses, (b) => b.party_id),
    clearsByParty: group(d.clears, (c) => c.party_id),
    membersByClear: group(d.clear_members, (m) => m.clear_id),
    dropsByClear: group(d.drops, (x) => x.clear_id),
    paid: new Map(d.payouts.map((p) => [`${p.drop_id}:${p.person_id}`, p])),
    fee: Number(d.settings.fee_pct ?? 0),
    resetDow: Number(d.settings.reset_dow ?? 4),
    resetHour: Number(d.settings.reset_hour_utc ?? 0),
  };
}

/** Run a mutation, reload data, re-render. Returns true on success. */
async function run(fn, okMsg) {
  try {
    await fn();
    await reload();
    if (okMsg) toast(okMsg);
    render();
    return true;
  } catch (e) {
    toast(e.message, true);
    if (e.status === 401) { S.authError = e.message; render(); }
    return false;
  }
}

// ================= derived data =================
const personName = (id) => D.persons.get(id)?.name ?? `#${id}`;
const charIgn = (id) => (id ? D.chars.get(id)?.ign : '') || '';
/** Newest/hardest first (Extreme -> Easy within a boss); custom bosses last. Server sends bosses in this order too. */
const bossOrder = (a, b) => (a.custom || 0) - (b.custom || 0) || (b.sort ?? 0) - (a.sort ?? 0);
const bossLabel = (id) => { const b = D.bosses.get(id); return b ? b.name + (b.difficulty ? ` · ${b.difficulty}` : '') : `#${id}`; };
const who = (pid, cid) => esc(personName(pid)) + (cid && charIgn(cid) ? ` <span class="muted">— ${esc(charIgn(cid))}</span>` : '');
/** Sectors (BMF) are run for EXP, not loot: no drops anywhere in the UI. Rows predating `kind` read as bosses. */
const isSector = (b) => (b?.kind || 'boss') === 'sector';
const clearMembers = (clearId) => D.membersByClear.get(clearId) || [];
const clearDrops = (clearId) => D.dropsByClear.get(clearId) || [];
const isPaid = (dropId, pid) => D.paid.has(`${dropId}:${pid}`);
const dropSplit = (drop) => M.splitDrop(drop, clearMembers(drop.clear_id));
const myPerson = () => S.data.persons.find((p) => p.name.toLowerCase() === S.actor.toLowerCase());
const curWeekStart = (offset = 0) => {
  const s = M.weekStart(new Date(), D.resetDow, D.resetHour);
  s.setUTCDate(s.getUTCDate() + offset * 7);
  return s;
};
const weekKey = (iso) => M.weekStart(iso, D.resetDow, D.resetHour).toISOString();
/**
 * Who actually turned up, per boss, in one week: boss_id -> Set(person_id).
 * A boss with a clear but no members yields an empty Set, so `has(bossId)` still
 * means "the party did it" while the Set stays the per-person answer.
 */
function weekAttendance(partyId, weekIso) {
  const out = new Map();
  for (const c of D.clearsByParty.get(partyId) || []) {
    if (weekKey(c.cleared_at) !== weekIso) continue;
    let s = out.get(c.boss_id);
    if (!s) out.set(c.boss_id, (s = new Set()));
    for (const m of clearMembers(c.id)) s.add(m.person_id);
  }
  return out;
}

/** All unpaid shares. Optionally limited to one party. */
function debts(partyId = null) {
  const out = [];
  for (const drop of S.data.drops) {
    const clear = D.clears.get(drop.clear_id);
    if (!clear || (partyId !== null && clear.party_id !== partyId)) continue;
    const sp = dropSplit(drop);
    if (!sp) continue;
    for (const [pid, amount] of sp.perPerson) {
      if (pid === drop.holder_id || amount <= 0 || isPaid(drop.id, pid)) continue;
      out.push({ from: drop.holder_id, to: pid, amount, currency: drop.currency, drop, clear });
    }
  }
  return out;
}

/** person_id -> { MESO, SGD } earned (own share, paid or not). */
function earnings(clears) {
  const out = new Map();
  for (const c of clears) {
    for (const drop of clearDrops(c.id)) {
      const sp = dropSplit(drop); if (!sp) continue;
      for (const [pid, a] of sp.perPerson) {
        const e = out.get(pid) || { MESO: 0, SGD: 0, drops: 0 };
        e[drop.currency] += a; e.drops += 1; out.set(pid, e);
      }
    }
  }
  return out;
}

const sumByCur = (rows) => rows.reduce((t, r) => ((t[r.currency] = (t[r.currency] || 0) + r.amount), t), {});
const curTotals = (t) => ['MESO', 'SGD'].filter((c) => t[c]).map((c) => amt(t[c], c)).join(' + ') || '<span class="muted">0</span>';
/**
 * Flat "12.5b meso" / "S$4.00" / "12.5b meso + S$4.00" for places that cannot take
 * the interactive amt() widget. Meso and SGD stay separate -- they are never added.
 */
const debtLabel = (t) => ['MESO', 'SGD'].filter((c) => t[c])
  .map((c) => esc(M.fmtShort(t[c], c)) + (c === 'MESO' ? ' meso' : ''))
  .join(' + ');

// ================= routing =================
function route() {
  const parts = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  return { page: parts[0] || 'home', id: parts[1] ? Number(parts[1]) : null, tab: parts[2] || null };
}
window.addEventListener('hashchange', () => { S.weekOffset = 0; render(); window.scrollTo(0, 0); });

function render() {
  if (!S.key && !S.adminKey) return renderLogin();
  if (!S.data) return;
  const r = route();
  const navLink = (href, label, on) => `<a href="${href}" class="${on ? 'on' : ''}">${label}</a>`;
  $nav.innerHTML = navLink('#/', 'Main', r.page === 'home') +
    navLink('#/parties', 'Parties', ['parties', 'party', 'clear'].includes(r.page)) +
    navLink('#/people', 'People', r.page === 'people') +
    navLink('#/admin', S.data.admin ? 'Admin ✓' : 'Admin', r.page === 'admin') +
    `<button type="button" class="link" data-act="actor" title="Change who you are">👤 ${esc(S.actor || 'who are you?')}</button>` +
    `<button type="button" class="link" data-act="theme" title="Toggle theme">◐</button>`;
  const views = { home: viewMain, parties: viewParties, party: viewParty, clear: viewClear, people: viewPeople, admin: viewAdmin };
  $app.innerHTML = (views[r.page] || viewMain)(r);
}

// ================= login =================
function renderLogin() {
  $nav.innerHTML = '';
  $app.innerHTML = `
    <div class="panel" style="max-width:420px;margin:40px auto">
      <h1>Enter access key</h1>
      <p class="muted small">Ask the site owner for the key. It is saved on this device.</p>
      <form data-form="login" class="stack">
        <input name="key" type="password" autocomplete="current-password" placeholder="Access key" required autofocus style="width:100%">
        ${S.authError ? `<p class="bad small">${esc(S.authError)}</p>` : ''}
        <button class="primary" style="width:100%">Enter</button>
      </form>
    </div>`;
}

/**
 * Sector runs this week across every party: sector boss_id -> Map(person_id -> party_id).
 * Sectors cap per character, so a run with any party counts everywhere.
 */
function sectorRuns(ws) {
  const out = new Map();
  for (const p of S.data.parties) {
    for (const [bossId, people] of weekAttendance(p.id, ws)) {
      if (!isSector(D.bosses.get(bossId))) continue;
      let m = out.get(bossId);
      if (!m) out.set(bossId, (m = new Map()));
      for (const pid of people) if (!m.has(pid)) m.set(pid, p.id);
    }
  }
  return out;
}

/**
 * Every target in every party you are in this week -- done or not -- with counts on top.
 * Bosses: done = you attended a clear of it in that party this week, so the same boss in
 * two parties needs doing in each.
 * Sectors (BMF): done = you ran it with any party this week -- see sectorRuns().
 */
function weekList(me, ws) {
  if (!me) {
    return `<div class="panel"><h2>This week</h2>
      <p class="small"><button type="button" class="link" data-act="actor">Tell me who you are</button> <span class="muted">to see what you still need</span></p></div>`;
  }
  const runs = sectorRuns(ws);
  const bossRows = [], sectorRows = [];
  for (const p of S.data.parties) {
    const members = D.membersByParty.get(p.id) || [];
    if (!members.some((m) => m.person_id === me.id)) continue;
    const attended = weekAttendance(p.id, ws);
    for (const t of D.bossesByParty.get(p.id) || []) {
      const b = D.bosses.get(t.boss_id);
      if (!b) continue;
      if (isSector(b)) {
        const ran = runs.get(b.id) || new Map();
        sectorRows.push({ p, b, members, doneWith: ran.get(me.id) ?? null, didIt: (pid) => ran.has(pid) });
      } else {
        const went = attended.get(b.id);
        bossRows.push({ p, b, members, doneWith: went?.has(me.id) ? p.id : null, didIt: (pid) => !!went?.has(pid) });
      }
    }
  }
  if (!bossRows.length && !sectorRows.length) {
    return `<div class="panel"><h2>This week</h2><p class="muted small">None of your parties has targets yet. Add them on the party's Setup tab.</p></div>`;
  }
  // Grouped by the character you take (the one "You:" shows), then boss order, then party.
  // Rows without a character go last.
  const charOf = (r) => {
    const run = r.doneWith !== null && myRun(r.doneWith, r.b.id);
    const mine = run ? clearMembers(run.id).find((m) => m.person_id === me.id) : r.members.find((m) => m.person_id === me.id);
    return charIgn(run ? mine?.char_id : mine?.default_char_id);
  };
  const byOrder = (x, y) => {
    const cx = charOf(x), cy = charOf(y);
    return (!cx - !cy) || cx.localeCompare(cy, undefined, { sensitivity: 'base' })
      || bossOrder(x.b, y.b) || x.p.name.localeCompare(y.p.name);
  };
  // The clear you were in for this boss this week, in that party. Its members say which
  // character you took and who came along.
  const myRun = (partyId, bossId) => (D.clearsByParty.get(partyId) || [])
    .find((c) => c.boss_id === bossId && weekKey(c.cleared_at) === ws && clearMembers(c.id).some((m) => m.person_id === me.id));
  const named = (pid, cid) => esc(personName(pid)) + (charIgn(cid) ? ` (${esc(charIgn(cid))})` : '');
  /** "You: <char> · Team: …" -- from the clear once done, else from the party's default characters. */
  const crew = (rows, done) => {
    const mine = rows.find((m) => m.person_id === me.id);
    const team = rows.filter((m) => m.person_id !== me.id);
    const ign = charIgn(mine?.char_id ?? mine?.default_char_id);
    return `<div class="muted small">You: ${ign ? `<b>${esc(ign)}</b>` : 'no character set'}
      · Team: ${team.length ? team.map((m) => named(m.person_id, m.char_id ?? m.default_char_id) + (done(m.person_id) ? ' ✅' : '')).join(', ') : 'just you'}</div>`;
  };
  const row = ({ p, b, members, doneWith, didIt }) => {
    const tag = `<a class="tag" href="#/party/${p.id}">${esc(p.name)}</a>`;
    if (doneWith !== null) {
      // A sector run with another party is done here too; say where, and show that run's team.
      const where = doneWith === p.id ? '' : `<div class="muted small">ran with <a href="#/party/${doneWith}">${esc(D.parties.get(doneWith)?.name || 'party')}</a></div>`;
      const run = myRun(doneWith, b.id);
      return `<div class="check done"><span>✅</span>${bossIcon(b.id)}
        <span class="spacer">${esc(bossLabel(b.id))} ${tag}${where}${run ? crew(clearMembers(run.id), () => false) : ''}</span></div>`;
    }
    return `<div class="check"><span>⬜</span>${bossIcon(b.id)}
        <span class="spacer">${esc(bossLabel(b.id))} ${tag}${crew(members, didIt)}</span>
        <button class="icon primary" data-act="quick-clear" data-party="${p.id}" data-boss="${b.id}" title="Log clear now with the usual party">Clear</button>
        <button class="icon" data-act="new-clear" data-party="${p.id}" data-boss="${b.id}" title="Pick members, time, note">Log…</button>
      </div>`;
  };
  // Filters. Options come from the rows themselves; a saved choice that no longer
  // matches anything (character renamed, left the party) falls back to all.
  const all = [...bossRows, ...sectorRows];
  const charOpts = [...new Set(all.map(charOf).filter(Boolean))].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
  const partyOpts = [...new Map(all.map((r) => [String(r.p.id), r.p.name]))].sort((a, b) => a[1].localeCompare(b[1]));
  const fc = charOpts.includes(S.weekFilter.char) ? S.weekFilter.char : '';
  const fp = partyOpts.some(([id]) => id === S.weekFilter.party) ? S.weekFilter.party : '';
  const keep = (r) => (!fc || charOf(r) === fc) && (!fp || String(r.p.id) === fp);
  const bosses = bossRows.filter(keep), sectors = sectorRows.filter(keep);
  const select = (key, label, opts, val) => `<select data-change="week-filter" data-key="${key}" title="Filter by ${label.toLowerCase()}">
      <option value="">All ${label === 'Character' ? 'characters' : 'parties'}</option>
      ${opts.map(([v, t]) => `<option value="${esc(v)}" ${v === val ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select>`;
  const filters = `<div class="row" style="margin-top:6px">
      ${select('char', 'Character', charOpts.map((c) => [c, c]), fc)}${select('party', 'Party', partyOpts, fp)}</div>`;

  const count = (rows) => `${rows.filter((r) => r.doneWith !== null).length}/${rows.length}`;
  const group = (head, rows) => rows.length
    ? `<h3 class="group-head">${head}</h3><div class="stack">${rows.sort(byOrder).map(row).join('')}</div>` : '';
  const totals = [bosses.length && `Bosses (${count(bosses)})`, sectors.length && `BMF (${count(sectors)})`].filter(Boolean).join(' · ');
  return `<div class="panel"><div class="row between"><h2>This week</h2><span class="muted">${totals}</span></div>
    ${filters}
    ${bosses.length || sectors.length ? group('Bosses', bosses) + group('BMF', sectors) : '<p class="muted small">Nothing matches these filters.</p>'}</div>`;
}

// ================= main =================
function viewMain() {
  const me = myPerson();
  const all = debts();
  let mine = '';
  if (me) {
    const owe = all.filter((d) => d.from === me.id), owed = all.filter((d) => d.to === me.id);
    mine = `<div class="panel"><h2>Your balance, ${esc(me.name)}</h2>
      <div class="fields">
        <div><div class="muted small">Others owe you</div><div class="good">${curTotals(sumByCur(owed))}</div></div>
        <div><div class="muted small">You owe others</div><div class="bad">${curTotals(sumByCur(owe))}</div></div>
      </div></div>`;
  } else if (S.actor) {
    mine = `<p class="muted small">No person named “${esc(S.actor)}” yet. Add yourself in <a href="#/people">People</a> to see your balance.</p>`;
  }
  return mine + weekList(me, curWeekStart().toISOString());
}

// ================= parties =================
function viewParties() {
  const me = myPerson();
  const all = debts();
  const ws = curWeekStart().toISOString();
  const runs = sectorRuns(ws);
  const cards = S.data.parties.map((p) => {
    const members = D.membersByParty.get(p.id) || [];
    // Bosses and sectors (BMF) alike.
    const targets = (D.bossesByParty.get(p.id) || []).map((t) => D.bosses.get(t.boss_id))
      .filter(Boolean).sort(bossOrder);
    const attended = weekAttendance(p.id, ws);
    const meIn = !!me && members.some((m) => m.person_id === me.id);
    // Scoped to you in your own parties; anywhere else (or when we don't know who you are)
    // scoped to the party -- you can't owe a boss to a party you're not in. A sector you
    // ran with any party counts here too, as in weekList().
    const didIt = (b) => (!meIn ? attended.has(b.id)
      : isSector(b) ? !!runs.get(b.id)?.has(me.id) : !!attended.get(b.id)?.has(me.id));
    const todo = targets.filter((b) => !didIt(b));
    const owedSums = sumByCur(all.filter((d) => d.clear.party_id === p.id));

    const icons = targets.length
      ? `<div class="todo-icons">${targets.map((b) => `<span class="todo-ic ${didIt(b) ? 'done' : ''}" title="${esc(bossLabel(b.id))}${didIt(b) ? ' — done' : ''}">${bossIcon(b.id, 34)}</span>`).join('')}</div>`
      : '';
    const needWho = !me && targets.length
      ? '<div class="small" style="margin-top:6px"><button type="button" class="link" data-act="actor">Tell me who you are</button> <span class="muted">to see what you still need</span></div>'
      : '';

    // Red while anything is outstanding, green once the week is done. A party with no
    // targets is neither -- it is unconfigured, not finished.
    const edge = !targets.length ? '' : todo.length ? ' week-todo' : ' week-done';

    return { meIn, html: `<a class="panel${edge}" href="#/party/${p.id}" style="display:block;color:inherit;text-decoration:none">
      <div class="row between"><h2>${esc(p.name)}</h2>${meIn ? '<span class="chip me">you</span>' : ''}</div>
      <div class="muted small">${members.length} members · ${targets.length
        ? `${targets.length - todo.length}/${targets.length}${meIn ? ' by you' : ''} this week`
        : 'no targets'}</div>
      ${icons}${needWho}
      <!-- Money, not bosses. Plain text, not amt(): the card is one big <a>, so an
           interactive amount inside it would navigate instead of expanding. -->
      <div class="small" style="margin-top:6px">${debtLabel(owedSums)
        ? `<span class="warn">${debtLabel(owedSums)} in debt</span>`
        : '<span class="good">No meso in debt</span>'}</div>
    </a>` };
  });
  const grid = (cs, empty) => `<div class="grid" style="margin-top:10px">${cs.map((c) => c.html).join('') || `<p class="muted">${empty}</p>`}</div>`;
  // Yours first, then everyone else's. Without knowing who you are there is no split to make.
  const sections = me
    ? `<h2 style="margin-top:14px">Your parties</h2>${grid(cards.filter((c) => c.meIn), 'You are not in any party yet.')}
      <h2 style="margin-top:18px">Other parties</h2>${grid(cards.filter((c) => !c.meIn), 'No other parties.')}`
    : grid(cards, 'No parties yet.');
  return `
    <div class="row between"><h1>Parties</h1></div>
    <div class="panel" style="margin-top:10px">
      <form data-form="new-party" class="row">
        <input name="name" placeholder="New party name" required maxlength="40" class="spacer">
        <button class="primary">Create party</button>
      </form>
    </div>
    ${sections}`;
}

// ================= party =================
function viewParty(r) {
  const p = D.parties.get(r.id);
  if (!p) return '<p>Party not found. <a href="#/parties">Back</a></p>';
  const tab = r.tab || 'week';
  const tabs = [['week', 'This week'], ['clears', 'Clears'], ['owed', 'Who owes'], ['stats', 'Stats'], ['setup', 'Setup']];
  const body = { owed: partyOwed, week: partyWeek, clears: partyClears, stats: partyStats, setup: partySetup }[tab] || partyWeek;
  return `<div class="row between"><h1>${esc(p.name)}</h1>
      <button class="primary" data-act="new-clear" data-party="${p.id}">+ Log clear</button></div>
    <nav class="tabs">${tabs.map(([k, l]) => `<a href="#/party/${p.id}/${k}" class="${k === tab ? 'on' : ''}">${l}</a>`).join('')}</nav>
    ${body(p)}`;
}

function partyOwed(p) {
  const me = myPerson();
  const list = debts(p.id);
  const groups = group(list, (d) => `${d.from}>${d.to}>${d.currency}`);
  const cards = [...groups.values()].sort((a, b) => (b[0].from === me?.id || b[0].to === me?.id) - (a[0].from === me?.id || a[0].to === me?.id))
    .map((rows) => {
      const { from, to, currency } = rows[0];
      const total = rows.reduce((s, r) => s + r.amount, 0);
      const mine = me && (from === me.id || to === me.id);
      const keys = rows.map((r) => `${r.drop.id}:${r.to}`).join(',');
      return `<div class="panel debt ${mine ? 'mine' : ''}">
        <div class="row between">
          <div><b>${esc(personName(from))}</b> <span class="muted">pays</span> <b>${esc(personName(to))}</b></div>
          <div class="row">${amt(total, currency)}<button class="icon" data-act="pay-many" data-keys="${keys}">Mark all paid</button></div>
        </div>
        <table class="small" style="margin-top:6px"><tbody>
          ${rows.map((r) => `<tr>
            <td><a href="#/clear/${r.clear.id}">${esc(r.drop.item)}</a><div class="muted">${esc(bossLabel(r.clear.boss_id))} · ${fmtDate(r.clear.cleared_at)}</div></td>
            <td class="num">${amt(r.amount, currency)}</td>
            <td class="num"><button class="icon" data-act="pay-many" data-keys="${r.drop.id}:${r.to}">Paid</button></td>
          </tr>`).join('')}
        </tbody></table>
      </div>`;
    }).join('');

  const pending = (D.clearsByParty.get(p.id) || []).flatMap((c) => clearDrops(c.id).filter((d) => d.status !== 'sold').map((d) => ({ d, c })));
  return `${cards || '<div class="panel"><span class="good">Nobody owes anything. 🎉</span></div>'}
    <div class="panel"><h2>Not sold yet</h2>
      ${pending.length ? `<table class="small"><tbody>${pending.map(({ d, c }) => `<tr>
        <td><a href="#/clear/${c.id}">${esc(d.item)}</a><div class="muted">${esc(bossLabel(c.boss_id))} · ${fmtDate(c.cleared_at)}</div></td>
        <td>${d.holder_id ? `held by ${esc(personName(d.holder_id))}` : '<span class="warn">no holder</span>'}</td>
        <td class="num"><button class="icon" data-act="edit-drop" data-id="${d.id}">Sold?</button></td></tr>`).join('')}</tbody></table>`
        : '<span class="muted small">Nothing pending.</span>'}
    </div>`;
}

function partyWeek(p) {
  const start = curWeekStart(S.weekOffset);
  const end = new Date(start); end.setUTCDate(end.getUTCDate() + 7);
  const clears = (D.clearsByParty.get(p.id) || []).filter((c) => weekKey(c.cleared_at) === start.toISOString());
  const byBoss = group(clears, (c) => c.boss_id);
  const targets = (D.bossesByParty.get(p.id) || []).map((t) => D.bosses.get(t.boss_id)).filter(Boolean).sort(bossOrder);
  const extra = [...byBoss.keys()].filter((b) => !targets.some((t) => t.id === b));
  const line = (b, isTarget) => {
    const cs = byBoss.get(b.id) || [];
    return `<div class="check ${cs.length ? 'done' : ''}">
      <span>${cs.length ? '✅' : '⬜'}</span>${bossIcon(b.id)}
      <span class="spacer">${esc(bossLabel(b.id))}${isTarget ? '' : ' <span class="tag">extra</span>'}</span>
      ${cs.map((c) => `<a class="small" href="#/clear/${c.id}">${fmtDateTime(c.cleared_at)}</a>`).join(' ')}
      ${cs.length ? '' : (S.weekOffset === 0 ? `<button class="icon primary" data-act="quick-clear" data-party="${p.id}" data-boss="${b.id}" title="Log clear now with the usual party">Clear</button>` : '') +
        `<button class="icon" data-act="new-clear" data-party="${p.id}" data-boss="${b.id}" title="Pick members, time, note">Log…</button>`}
    </div>`;
  };
  const bossTargets = targets.filter((b) => !isSector(b));
  const sectorTargets = targets.filter(isSector);
  const done = bossTargets.filter((t) => byBoss.has(t.id)).length;
  const members = D.membersByParty.get(p.id) || [];
  const attended = weekAttendance(p.id, start.toISOString());

  /** BMF caps per character, so the useful question is who still owes a run -- not what dropped. */
  const sectorSummary = (b) => {
    const went = attended.get(b.id) || new Set();
    return `<div class="sector-who">${members.length
      ? members.map((m) => `<span class="chip ${went.has(m.person_id) ? 'ran' : 'not-ran'}">${went.has(m.person_id) ? '✅' : '⬜'} ${esc(personName(m.person_id))}${charIgn(m.default_char_id) ? ` <span class="muted">${esc(charIgn(m.default_char_id))}</span>` : ''}</span>`).join('')
      : '<span class="muted small">No members yet.</span>'}</div>`;
  };

  return `<div class="panel">
    <div class="row between">
      <button class="icon" data-act="week" data-d="-1">◀</button>
      <div style="text-align:center"><b>${S.weekOffset === 0 ? 'This week' : 'Week of'}</b>
        <div class="muted small">${fmtDateTime(start.toISOString())} → ${fmtDateTime(end.toISOString())}</div></div>
      <button class="icon" data-act="week" data-d="1" ${S.weekOffset >= 0 ? 'disabled' : ''}>▶</button>
    </div>
    <p class="small muted">${bossTargets.length ? `${done}/${bossTargets.length} target bosses cleared` : 'No target bosses. Add them in <a href="#/party/' + p.id + '/setup">Setup</a>.'}</p>
    <div class="stack">${bossTargets.map((b) => line(b, true)).join('')}${extra.map((id) => line(D.bosses.get(id), false)).join('')}</div>
    ${sectorTargets.length ? `<h3 class="group-head">Sectors</h3>
      <div class="stack">${sectorTargets.map((b) => `${line(b, true)}${sectorSummary(b)}`).join('')}</div>` : ''}
  </div>`;
}

function clearCard(c) {
  const ms = clearMembers(c.id), ds = clearDrops(c.id);
  return `<a class="panel" href="#/clear/${c.id}" style="display:block;color:inherit;text-decoration:none">
    <div class="row between"><span class="row">${bossIcon(c.boss_id)}<b>${esc(bossLabel(c.boss_id))}</b></span><span class="muted small">${fmtDateTime(c.cleared_at)}</span></div>
    <div class="small muted">${ms.map((m) => esc(personName(m.person_id))).join(', ')}</div>
    ${ds.length ? `<div class="row small" style="margin-top:6px">${ds.map((d) => `<span class="chip">${esc(d.item)} <span class="tag ${d.status}">${d.status === 'sold' ? M.fmtShort(d.price, d.currency) : 'pending'}</span></span>`).join('')}</div>` : ''}
  </a>`;
}

function partyClears(p) {
  const clears = D.clearsByParty.get(p.id) || [];
  if (!clears.length) return '<div class="panel muted">No clears logged yet. Tap “+ Log clear”.</div>';
  const weeks = group(clears, (c) => weekKey(c.cleared_at));
  return [...weeks.entries()].map(([wk, cs]) => `<h3 style="margin-top:14px">Week of ${fmtDate(wk)}</h3>${cs.map(clearCard).join('')}`).join('');
}

function partyStats(p) {
  const clears = D.clearsByParty.get(p.id) || [];
  const earn = earnings(clears);
  const attended = new Map();
  for (const c of clears) for (const m of clearMembers(c.id)) attended.set(m.person_id, (attended.get(m.person_id) || 0) + 1);
  const people = [...attended.keys()].sort((a, b) => (earn.get(b)?.MESO || 0) - (earn.get(a)?.MESO || 0));
  const personRows = people.map((pid) => {
    const e = earn.get(pid) || { MESO: 0, SGD: 0 };
    return `<tr><td>${esc(personName(pid))}</td><td class="num">${attended.get(pid)}</td>
      <td class="num">${amt(e.MESO, 'MESO', { copy: false })}</td><td class="num">${e.SGD ? amt(e.SGD, 'SGD', { copy: false }) : '<span class="muted">–</span>'}</td></tr>`;
  }).join('');

  const byBoss = group(clears, (c) => c.boss_id);
  const bossRows = [...byBoss.entries()].sort((a, b) => bossOrder(D.bosses.get(a[0]) || {}, D.bosses.get(b[0]) || {})).map(([bid, cs]) => {
    const ds = cs.flatMap((c) => clearDrops(c.id).map((d) => ({ d, c })));
    const sold = ds.filter(({ d }) => d.status === 'sold');
    const gross = sumByCur(sold.map(({ d }) => ({ currency: d.currency, amount: d.price })));
    return `<details class="panel"><summary>${bossIcon(bid, 24)} <b>${esc(bossLabel(bid))}</b> — ${cs.length} clear${cs.length > 1 ? 's' : ''}, ${ds.length} drop${ds.length !== 1 ? 's' : ''}, sold ${curTotals(gross)}</summary>
      ${ds.length ? `<table class="small"><tbody>${ds.map(({ d, c }) => `<tr><td><a href="#/clear/${c.id}">${esc(d.item)}</a></td>
        <td class="muted">${fmtDate(c.cleared_at)}</td><td>${d.holder_id ? esc(personName(d.holder_id)) : ''}</td>
        <td class="num">${d.status === 'sold' ? amt(d.price, d.currency, { copy: false }) : '<span class="tag pending">pending</span>'}</td></tr>`).join('')}</tbody></table>` : '<p class="muted small">No drops.</p>'}
    </details>`;
  }).join('');

  return `<div class="panel"><h2>Per person</h2><p class="muted small">Share of sold drops after fee, paid or not.</p>
      <div class="scroll"><table><thead><tr><th>Person</th><th class="num">Clears</th><th class="num">Meso</th><th class="num">SGD</th></tr></thead>
      <tbody>${personRows || '<tr><td colspan="4" class="muted">No data</td></tr>'}</tbody></table></div></div>
    <h2 style="margin-top:14px">Per boss</h2>${bossRows || '<p class="muted">No clears yet.</p>'}`;
}

// ---- boss pictures: public/bosses/<slug>.png|webp|jpg, one per boss name (all difficulties share it) ----
const IMG_EXT = ['png', 'webp', 'jpg'];
const bossSlug = (name) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
/** Boss picture with letter fallback. Missing file -> next extension -> letter badge (see 'error' listener). */
function bossIcon(id, size = 28) {
  const b = D.bosses.get(id);
  if (!b) return '';
  return `<span class="boss-ic" style="width:${size}px;height:${size}px;font-size:${Math.round(size * 0.45)}px">` +
    `<span class="boss-letter">${esc(b.name.slice(0, 1).toUpperCase())}</span>` +
    `<img class="boss-img" alt="" loading="lazy" data-slug="${esc(bossSlug(b.name))}" data-try="0" src="bosses/${esc(bossSlug(b.name))}.${IMG_EXT[0]}"></span>`;
}
document.addEventListener('error', (e) => {
  const img = e.target;
  if (!(img instanceof HTMLImageElement) || !img.classList.contains('boss-img')) return;
  const next = Number(img.dataset.try) + 1;
  if (next < IMG_EXT.length) { img.dataset.try = next; img.src = `bosses/${img.dataset.slug}.${IMG_EXT[next]}`; }
  else img.remove();
}, true);

/** One boss tile: picture, name, difficulty. */
const bossTileInner = (b) => `${bossIcon(b.id, 44)}<span class="boss-name">${esc(b.name)}</span>` +
  `<span class="boss-diff diff-${esc(bossSlug(b.difficulty || 'none'))}">${esc(b.difficulty || '—')}${b.custom ? ' ·custom' : ''}</span>`;

/** Radio grid for a form field `boss_id`. Party targets first; others folded unless the selected boss is there. */
function bossPicker(selected, preferIds = []) {
  const prefer = new Set(preferIds);
  const tile = (b) => `<label class="boss-tile"><input type="radio" name="boss_id" value="${b.id}" required ${b.id === selected ? 'checked' : ''}>${bossTileInner(b)}</label>`;
  const top = S.data.bosses.filter((b) => prefer.has(b.id));
  const rest = S.data.bosses.filter((b) => !prefer.has(b.id));
  if (!top.length) return `<div class="boss-grid">${rest.map(tile).join('')}</div>`;
  const openRest = rest.some((b) => b.id === selected);
  return `<div class="boss-grid">${top.map(tile).join('')}</div>
    <details ${openRest ? 'open' : ''}><summary>Other bosses</summary><div class="boss-grid">${rest.map(tile).join('')}</div></details>`;
}
function charOptions(pid, selected, emptyLabel = '— no character —') {
  return `<option value="">${emptyLabel}</option>` +
    (D.charsByPerson.get(pid) || []).map((c) => `<option value="${c.id}" ${c.id === selected ? 'selected' : ''}>${esc(c.ign)}${c.job ? ` (${esc(c.job)})` : ''}</option>`).join('');
}

function partySetup(p) {
  const members = D.membersByParty.get(p.id) || [];
  const inParty = new Set(members.map((m) => m.person_id));
  const others = S.data.persons.filter((x) => !inParty.has(x.id));
  const targets = (D.bossesByParty.get(p.id) || []).map((t) => D.bosses.get(t.boss_id)).filter(Boolean).sort(bossOrder);
  return `<div class="panel"><h2>Members</h2>
      <div class="scroll"><table><thead><tr><th>Person</th><th>Default character (IGN)</th><th></th></tr></thead><tbody>
      ${members.map((m) => `<tr><td>${esc(personName(m.person_id))}</td>
        <td><select data-change="default-char" data-party="${p.id}" data-person="${m.person_id}">${charOptions(m.person_id, m.default_char_id)}</select></td>
        <td class="num"><button class="icon danger" data-act="rm-member" data-party="${p.id}" data-person="${m.person_id}">Remove</button></td></tr>`).join('')
        || '<tr><td colspan="3" class="muted">No members yet.</td></tr>'}
      </tbody></table></div>
      <form data-form="add-member" data-party="${p.id}" class="row" style="margin-top:10px">
        <select name="person_id" required class="spacer"><option value="">Add person…</option>${others.map((x) => `<option value="${x.id}">${esc(x.name)}</option>`).join('')}</select>
        <button class="primary">Add</button>
      </form>
      <p class="muted small">Person not in the list? Add them and their characters in <a href="#/people">People</a> first.</p>
    </div>
    <div class="panel"><h2>Target bosses</h2>
      ${[['', targets.filter((b) => !isSector(b))], ['Sectors', targets.filter(isSector)]]
        .filter(([, list], i) => list.length || i === 0)
        .map(([head, list]) => `${head ? `<h3 class="group-head">${head}</h3>` : ''}
          <div class="boss-grid">${list.map((b) => `<div class="boss-tile on">${bossTileInner(b)}<button class="link boss-x" data-act="rm-boss" data-party="${p.id}" data-boss="${b.id}" title="Remove">✕</button></div>`).join('') || '<span class="muted small">None yet.</span>'}</div>`).join('')}
      <details style="margin-top:10px" ${targets.length ? '' : 'open'}><summary>Add target boss (tap to add)</summary>
        ${[['', 'boss'], ['Sectors', 'sector']].map(([head, kind]) => {
          const list = S.data.bosses.filter((b) => !targets.includes(b) && (kind === 'sector') === isSector(b));
          return list.length ? `${head ? `<h3 class="group-head">${head}</h3>` : ''}
            <div class="boss-grid">${list.map((b) =>
              `<button type="button" class="boss-tile" data-act="add-target" data-party="${p.id}" data-boss="${b.id}">${bossTileInner(b)}</button>`).join('')}</div>` : '';
        }).join('')}
      </details>
      <details style="margin-top:8px"><summary>Boss missing? Add custom boss</summary>
        <form data-form="custom-boss" data-party="${p.id}" class="row" style="margin-top:6px">
          <input name="name" placeholder="Boss name" required maxlength="40" class="spacer">
          <input name="difficulty" placeholder="Difficulty" maxlength="20" style="width:120px">
          <button>Add</button>
        </form>
      </details>
    </div>
    <div class="panel"><h2>Party name</h2>
      <form data-form="rename-party" data-party="${p.id}" class="row">
        <input name="name" value="${esc(p.name)}" required maxlength="40" class="spacer"><button>Rename</button>
      </form>
      <div class="row between" style="margin-top:12px">
        ${S.data.admin
          ? `<button class="icon danger" data-act="del-party" data-id="${p.id}" data-back="1">Delete this party</button>
             <span class="muted small">Soft delete — restore it from <a href="#/admin">Admin</a>.</span>`
          : `<span class="muted small">Deleting a party needs the admin key. Unlock it in <a href="#/admin">Admin</a>.</span>`}
      </div>
    </div>`;
}

// ================= clear detail =================
function viewClear(r) {
  const c = D.clears.get(r.id);
  if (!c) return '<p>Clear not found (maybe deleted). <a href="#/parties">Back</a></p>';
  const ms = clearMembers(c.id);
  const ds = clearDrops(c.id);
  const totalShares = ms.reduce((s, m) => s + (m.shares || 1), 0);
  const dropHtml = ds.map((d) => {
    const sp = dropSplit(d);
    const feeTxt = d.status === 'sold' ? `fee ${d.fee_applied}%` : d.fee_mode === 'none' ? 'no fee' : d.fee_mode === 'custom' ? `fee ${d.fee_pct}%` : `fee ${D.fee}% (global)`;
    return `<div class="panel">
      <div class="row between">
        <div><b>${esc(d.item)}</b> <span class="tag ${d.status}">${d.status}</span>${d.currency === 'SGD' ? ' <span class="tag">SGD</span>' : ''}</div>
        <div class="row"><button class="icon" data-act="edit-drop" data-id="${d.id}">Edit</button><button class="icon danger" data-act="del-drop" data-id="${d.id}">Delete</button></div>
      </div>
      <div class="small muted">Holder: ${d.holder_id ? esc(personName(d.holder_id)) : '<span class="warn">not set</span>'} · ${feeTxt}${d.created_by ? ` · logged by ${esc(d.created_by)}` : ''}</div>
      ${d.remark ? `<div class="small" style="margin-top:4px">📝 ${esc(d.remark)}</div>` : ''}
      ${sp ? `<div class="small" style="margin-top:6px">Sold ${amt(d.price, d.currency)} → after fee ${amt(sp.net, d.currency)}</div>
        <div class="scroll"><table class="small" style="margin-top:6px"><thead><tr><th>Member</th><th class="num">Share</th><th class="num">Paid</th></tr></thead><tbody>
        ${ms.map((m) => {
          const a = sp.perPerson.get(m.person_id) || 0;
          const holder = m.person_id === d.holder_id;
          const paid = D.paid.get(`${d.id}:${m.person_id}`);
          return `<tr><td>${who(m.person_id, m.char_id)}${m.shares > 1 ? ` <span class="tag">×${m.shares}</span>` : ''}</td><td class="num">${amt(a, d.currency)}</td>
            <td class="num">${holder ? '<span class="muted">holder keeps</span>' :
              `<label class="row" style="justify-content:flex-end" title="${paid ? esc(`by ${paid.paid_by || '?'} at ${fmtDateTime(paid.paid_at)}`) : ''}">
                <input type="checkbox" data-change="pay" data-drop="${d.id}" data-person="${m.person_id}" ${paid ? 'checked' : ''}>
                <span class="${paid ? 'good' : 'warn'}">${paid ? 'paid' : 'owed'}</span></label>`}</td></tr>`;
        }).join('')}</tbody></table></div>`
        : `<div class="small muted" style="margin-top:6px">${d.status === 'sold' ? 'Needs price and holder.' : 'Not sold yet — no one owes anything.'}</div>`}
    </div>`;
  }).join('');
  return `<p class="small"><a href="#/party/${c.party_id}/clears">← ${esc(D.parties.get(c.party_id)?.name || 'party')}</a></p>
    <div class="panel">
      <div class="row between"><h1 class="row">${bossIcon(c.boss_id, 40)}${esc(bossLabel(c.boss_id))}</h1>
        <div class="row"><button class="icon" data-act="edit-clear" data-id="${c.id}">Edit</button><button class="icon danger" data-act="del-clear" data-id="${c.id}">Delete</button></div></div>
      <div class="muted small">${fmtDateTime(c.cleared_at)}${c.created_by ? ` · logged by ${esc(c.created_by)}` : ''} · ${totalShares} share${totalShares > 1 ? 's' : ''}</div>
      ${c.note ? `<p class="small">📝 ${esc(c.note)}</p>` : ''}
      <div class="row" style="margin-top:8px">${ms.map((m) => `<span class="chip">${who(m.person_id, m.char_id)}${m.shares > 1 ? ` ×${m.shares}` : ''}</span>`).join('')}</div>
    </div>
    ${isSector(D.bosses.get(c.boss_id)) ? '' : `
    <div class="row between" style="margin:14px 0 8px"><h2>Drops</h2><button class="primary" data-act="new-drop" data-id="${c.id}">+ Add drop</button></div>
    ${dropHtml || '<div class="panel muted">No drops yet.</div>'}`}`;
}

// ================= people =================
function viewPeople() {
  const earn = earnings(S.data.clears);
  const rows = S.data.persons.map((p) => {
    const chars = D.charsByPerson.get(p.id) || [];
    const e = earn.get(p.id);
    const parties = S.data.party_members.filter((m) => m.person_id === p.id).map((m) => D.parties.get(m.party_id)?.name).filter(Boolean);
    return `<div class="panel">
      <div class="row between"><h2>${esc(p.name)}</h2>
        <div class="row"><button class="icon" data-act="rename-person" data-id="${p.id}">Rename</button>
        ${S.data.admin ? `<button class="icon danger" data-act="del-person" data-id="${p.id}">Delete</button>` : ''}</div></div>
      <div class="small muted">${parties.length ? 'Parties: ' + parties.map(esc).join(', ') : 'Not in any party'}</div>
      <div class="small" style="margin-top:4px">Earned all time: ${e ? curTotals({ MESO: e.MESO, SGD: e.SGD }) : '<span class="muted">0</span>'}</div>
      <div class="row" style="margin-top:8px">${chars.map((c) => `<span class="chip">${esc(c.ign)}${c.job ? ` <span class="muted">${esc(c.job)}</span>` : ''}
        <button class="link" data-act="edit-char" data-id="${c.id}" title="Edit">✎</button><button class="link" data-act="del-char" data-id="${c.id}" title="Remove">✕</button></span>`).join('') || '<span class="muted small">No characters.</span>'}</div>
      <form data-form="add-char" data-person="${p.id}" class="row" style="margin-top:8px">
        <input name="ign" placeholder="IGN" required maxlength="30" class="spacer"><input name="job" placeholder="Class (optional)" maxlength="30" style="width:150px">
        <button>Add char</button>
      </form>
    </div>`;
  }).join('');
  return `<h1>People</h1>
    <div class="panel"><form data-form="new-person" class="row">
      <input name="name" placeholder="Person name (e.g. Discord name)" required maxlength="40" class="spacer"><button class="primary">Add person</button>
    </form></div>${rows}`;
}

// ================= admin =================
let adminCache = null;
function viewAdmin() {
  if (!S.data.admin) {
    return `<div class="panel" style="max-width:460px"><h1>Admin</h1><p class="muted small">Global fee, weekly reset, restore, export. Admin key only.</p>
      <form data-form="admin-key" class="row"><input name="key" type="password" placeholder="Admin key" required class="spacer"><button class="primary">Unlock</button></form>
      <p class="small muted" style="margin-top:12px">Global fee now: <b>${D.fee}%</b> · reset ${DOW[D.resetDow]} ${String(D.resetHour).padStart(2, '0')}:00 UTC</p></div>`;
  }
  if (!adminCache) { loadAdmin(); return '<p class="muted">Loading admin…</p>'; }
  const { deleted, audit } = adminCache;
  const delRows = Object.entries(deleted).flatMap(([t, rows]) => rows.map((x) => `<tr><td>${t.replace(/s$/, '')}</td>
    <td>${esc(t === 'clears' ? fmtDateTime(x.label) : x.label)}</td><td class="muted small">${fmtDateTime(x.deleted_at)}</td>
    <td class="num"><button class="icon" data-act="restore" data-table="${t}" data-id="${x.id}">Restore</button></td></tr>`)).join('');
  return `<div class="row between"><h1>Admin</h1><button class="icon" data-act="admin-logout">Lock admin</button></div>
    <div class="panel"><h2>Settings</h2>
      <form data-form="settings" class="fields">
        <label class="field">Auction fee %<input name="fee_pct" type="number" step="0.01" min="0" max="100" value="${D.fee}" required></label>
        <label class="field">Weekly reset day<select name="reset_dow">${DOW.map((d, i) => `<option value="${i}" ${i === D.resetDow ? 'selected' : ''}>${d}</option>`).join('')}</select></label>
        <label class="field">Reset hour (UTC)<input name="reset_hour_utc" type="number" min="0" max="23" value="${D.resetHour}" required></label>
        <div class="row" style="align-items:flex-end"><button class="primary">Save</button></div>
      </form>
      <p class="small muted">Fee change applies to drops sold from now on. Already-sold drops keep the fee they were sold with.</p>
    </div>
    <div class="panel"><h2>Backup</h2><div class="row">
      <button data-act="export-json">Download full JSON</button><button data-act="export-csv">Download drops CSV</button></div>
      <p class="small muted">D1 also keeps 7 days of point-in-time restore (Time Travel).</p></div>
    <div class="panel"><h2>Parties</h2><table><tbody>${S.data.parties.map((p) => `<tr><td>${esc(p.name)}</td>
      <td class="num"><button class="icon danger" data-act="del-party" data-id="${p.id}">Delete</button></td></tr>`).join('')}</tbody></table></div>
    <div class="panel"><h2>Deleted (restore)</h2><div class="scroll"><table><tbody>${delRows || '<tr><td class="muted">Nothing deleted.</td></tr>'}</tbody></table></div></div>
    <div class="panel"><h2>Edit history</h2><div class="scroll" style="max-height:420px;overflow:auto"><table class="small">
      <thead><tr><th>When</th><th>Who</th><th>What</th><th class="hide-sm">Detail</th></tr></thead><tbody>
      ${audit.map((a) => `<tr><td class="muted">${fmtDateTime(a.at.replace(' ', 'T') + (a.at.endsWith('Z') ? '' : 'Z'))}</td><td>${esc(a.actor || '?')}</td>
        <td>${esc(a.action)} ${esc(a.entity)}${a.entity_id ? ' #' + a.entity_id : ''}</td>
        <td class="hide-sm muted" style="max-width:340px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(a.detail)}">${esc(a.detail)}</td></tr>`).join('')}
      </tbody></table></div></div>`;
}
async function loadAdmin() {
  try {
    const [deleted, audit] = await Promise.all([api('GET', '/admin/deleted'), api('GET', '/admin/audit')]);
    adminCache = { deleted, audit };
  } catch (e) { toast(e.message, true); adminCache = { deleted: {}, audit: [] }; }
  if (route().page === 'admin') render();
}

function download(name, text, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
function dropsCsv() {
  // Prefix ' on cells Excel would read as a formula (anyone with the access key can type item names/remarks).
  const q = (v) => {
    const s = String(v ?? '');
    const safe = /^[=+\-@\t\r]/.test(s) ? "'" + s : s;
    return `"${safe.replace(/"/g, '""')}"`;
  };
  const head = ['date', 'party', 'boss', 'item', 'status', 'holder', 'currency', 'price', 'fee_pct', 'net', 'members', 'unpaid', 'remark'];
  const lines = [head.join(',')];
  for (const d of S.data.drops) {
    const c = D.clears.get(d.clear_id); if (!c) continue;
    const sp = dropSplit(d);
    const ms = clearMembers(c.id);
    const unpaid = sp ? ms.filter((m) => m.person_id !== d.holder_id && !isPaid(d.id, m.person_id)).map((m) => personName(m.person_id)) : [];
    const price = d.price == null ? '' : d.currency === 'SGD' ? (d.price / 100).toFixed(2) : d.price;
    const net = sp ? (d.currency === 'SGD' ? (sp.net / 100).toFixed(2) : sp.net) : '';
    lines.push([c.cleared_at, D.parties.get(c.party_id)?.name, bossLabel(c.boss_id), d.item, d.status, d.holder_id ? personName(d.holder_id) : '',
      d.currency, price, d.fee_applied ?? '', net, ms.map((m) => personName(m.person_id) + (charIgn(m.char_id) ? `(${charIgn(m.char_id)})` : '')).join('; '),
      unpaid.join('; '), d.remark].map(q).join(','));
  }
  return lines.join('\n');
}

// ================= modals =================
let modalSubmit = null;
let modalInput = null;
let modalSecondary = null;
/** opts.secondary = { label, fn(form) -> Promise<bool> } replaces Cancel; opts.saveLabel renames Save. */
function openModal(title, html, onSubmit, onInput, opts = {}) {
  const left = opts.secondary
    ? `<button type="button" data-act="modal-secondary">${esc(opts.secondary.label)}</button>`
    : '<button type="button" data-act="close-modal">Cancel</button>';
  $modalForm.innerHTML = `<h2>${esc(title)}</h2>${html}
    <div class="modal-actions">${left}<button class="primary" value="ok">${esc(opts.saveLabel || 'Save')}</button></div>`;
  modalSubmit = onSubmit; modalInput = onInput || null; modalSecondary = opts.secondary?.fn || null;
  $modal.showModal();
  if (modalInput) modalInput($modalForm);
}
$modalForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!modalSubmit) return;
  const btn = $modalForm.querySelector('button.primary'); btn.disabled = true;
  const ok = await modalSubmit($modalForm);
  btn.disabled = false;
  if (ok) $modal.close();
});
$modalForm.addEventListener('input', () => modalInput && modalInput($modalForm));

function pickActor() {
  const list = S.data.persons.map((p) => `<button type="button" class="chip" data-act="set-actor" data-name="${esc(p.name)}">${esc(p.name)}</button>`).join(' ');
  openModal('Who are you?', `<p class="muted small">Saved on this device. Every edit is logged with this name.</p>
    ${list ? `<div class="row">${list}</div><p class="muted small">or type it:</p>` : ''}
    <input name="name" placeholder="Your name" maxlength="40" value="${esc(S.actor)}" required>`,
  async (f) => { setActor(f.name.value.trim()); return true; });
}
function setActor(name) {
  if (!name) return;
  S.actor = name; LS.setItem('actor', name); $modal.close(); render();
}

function clearModal({ partyId, bossId, clearId }) {
  const existing = clearId ? D.clears.get(clearId) : null;
  partyId = existing ? existing.party_id : partyId;
  const partyMembers = D.membersByParty.get(partyId) || [];
  const cur = new Map((existing ? clearMembers(existing.id) : []).map((m) => [m.person_id, m]));
  const memberIds = new Set(partyMembers.map((m) => m.person_id));
  const defaults = new Map(partyMembers.map((m) => [m.person_id, m.default_char_id]));
  const row = (pid) => {
    const m = cur.get(pid);
    const checked = existing ? !!m : memberIds.has(pid);
    const charId = m ? m.char_id : defaults.get(pid) ?? (D.charsByPerson.get(pid)?.length === 1 ? D.charsByPerson.get(pid)[0].id : null);
    return `<div class="member-row">
      <input type="checkbox" name="m" value="${pid}" ${checked ? 'checked' : ''} aria-label="${esc(personName(pid))}">
      <span>${esc(personName(pid))}</span>
      <input type="number" name="shares_${pid}" min="1" max="10" value="${m?.shares || 1}" title="Shares" aria-label="Shares">
      <select name="char_${pid}" class="char" aria-label="Character">${charOptions(pid, charId)}</select>
    </div>`;
  };
  const partyIds = partyMembers.map((m) => m.person_id).sort((a, b) => personName(a).localeCompare(personName(b)));
  const guests = S.data.persons.filter((p) => !memberIds.has(p.id)).map((p) => p.id);
  const guestOpen = guests.some((g) => cur.has(g));
  const targets = (D.bossesByParty.get(partyId) || []).map((t) => t.boss_id);
  openModal(existing ? 'Edit clear' : 'Log clear', `
    <div><div class="muted small">Boss</div>${bossPicker(existing?.boss_id ?? bossId ?? targets[0], targets)}</div>
    <div class="fields">
      <label class="field">When<input type="datetime-local" name="cleared_at" required value="${toLocalInput(existing?.cleared_at ?? new Date())}"></label>
    </div>
    <div><div class="muted small">Members · shares · character</div>
      ${partyIds.map(row).join('') || '<p class="muted small">Party has no members yet — pick guests below or add members in Setup.</p>'}
      ${guests.length ? `<details ${guestOpen || !partyIds.length ? 'open' : ''}><summary>Guests (not in party)</summary>${guests.map(row).join('')}</details>` : ''}
    </div>
    <label class="field">Note<textarea name="note" rows="2" maxlength="500">${esc(existing?.note || '')}</textarea></label>`,
  async (f) => {
    const members = [...f.querySelectorAll('input[name="m"]:checked')].map((cb) => {
      const pid = Number(cb.value);
      return { person_id: pid, char_id: f[`char_${pid}`].value ? Number(f[`char_${pid}`].value) : null, shares: Number(f[`shares_${pid}`].value || 1) };
    });
    if (!members.length) { toast('Pick at least one member', true); return false; }
    const payload = { party_id: partyId, boss_id: Number(f.boss_id.value), cleared_at: new Date(f.cleared_at.value).toISOString(), note: f.note.value, members };
    let newId = null;
    const ok = await run(async () => {
      if (existing) await api('PATCH', `/clears/${existing.id}`, payload);
      else newId = (await api('POST', '/clears', payload)).id;
    }, existing ? 'Clear updated' : 'Clear logged');
    if (ok && newId) location.hash = `#/clear/${newId}`;
    return ok;
  });
}

/** One drop's fields. Several blocks can sit in one form, so fields are read per block, not by form name. */
function dropBlockHtml({ d = null, ms, holder, item = '', removable = false }) {
  const priceTxt = d?.price == null ? '' : d.currency === 'SGD' ? (d.price / 100).toFixed(2) : String(d.price);
  return `<fieldset class="drop-block">
    ${removable ? '<div class="row between"><b class="small">Another drop</b><button type="button" class="icon danger" data-act="rm-drop-block">Remove</button></div>' : ''}
    <label class="field">Item<input name="item" list="items" required maxlength="80" value="${esc(d?.item ?? item)}"></label>
    <div class="fields">
      <label class="field">Holder (sells it)<select name="holder_id"><option value="">— not decided —</option>
        ${ms.map((m) => `<option value="${m.person_id}" ${m.person_id === holder ? 'selected' : ''}>${esc(personName(m.person_id))}${charIgn(m.char_id) ? ` — ${esc(charIgn(m.char_id))}` : ''}</option>`).join('')}</select></label>
      <label class="field">Status<select name="status">
        <option value="pending" ${d?.status !== 'sold' ? 'selected' : ''}>Pending (not sold)</option>
        <option value="sold" ${d?.status === 'sold' ? 'selected' : ''}>Sold</option></select></label>
    </div>
    <div class="fields">
      <label class="field">Price<input name="price" inputmode="decimal" placeholder="e.g. 12.5b or 12500000000" value="${esc(priceTxt)}"></label>
      <label class="field">Currency<select name="currency">
        <option value="MESO" ${d?.currency !== 'SGD' ? 'selected' : ''}>Meso</option>
        <option value="SGD" ${d?.currency === 'SGD' ? 'selected' : ''}>SGD</option></select></label>
    </div>
    <div class="fields">
      <label class="field">Fee<select name="fee_mode">
        <option value="default" ${!d || d.fee_mode === 'default' ? 'selected' : ''}>Auction fee (global ${D.fee}%)</option>
        <option value="none" ${d?.fee_mode === 'none' ? 'selected' : ''}>No fee (direct trade)</option>
        <option value="custom" ${d?.fee_mode === 'custom' ? 'selected' : ''}>Custom %</option></select></label>
      <label class="field" data-custom-fee>Custom fee %<input name="fee_pct" type="number" step="0.01" min="0" max="100" value="${d?.fee_pct ?? ''}"></label>
    </div>
    <div class="preview small panel" style="margin:0"></div>
    <label class="field">Remark<textarea name="remark" rows="2" maxlength="500">${esc(d?.remark || '')}</textarea></label>
  </fieldset>`;
}

/** Read one block. Returns { payload } or { error }. */
function readDropBlock(bl) {
  const v = (n) => bl.querySelector(`[name="${n}"]`).value;
  const currency = v('currency');
  const priceRaw = v('price').trim();
  const price = priceRaw ? M.parseAmount(priceRaw, currency) : null;
  const item = v('item').trim() || 'drop';
  if (priceRaw && price === null) return { error: `${item}: price not valid. Try 1.2b, 350m or 1200000000` };
  const payload = { item: v('item'), holder_id: v('holder_id') ? Number(v('holder_id')) : null, status: v('status'),
    price, currency, fee_mode: v('fee_mode'), fee_pct: v('fee_pct') === '' ? null : Number(v('fee_pct')), remark: v('remark') };
  if (payload.status === 'sold' && (price === null || payload.holder_id === null)) return { error: `${item}: sold drop needs price and holder` };
  return { payload };
}

function previewDropBlock(bl, ms, d) {
  const v = (n) => bl.querySelector(`[name="${n}"]`).value;
  bl.querySelector('[data-custom-fee]').style.display = v('fee_mode') === 'custom' ? '' : 'none';
  const currency = v('currency');
  const price = M.parseAmount(v('price'), currency);
  const prev = bl.querySelector('.preview');
  if (price === null) { prev.innerHTML = '<span class="muted">Type a price to see the split.</span>'; return; }
  // Keep a sold drop's frozen fee in the preview when the fee setup is unchanged.
  const fee = v('fee_mode') === 'none' ? 0 : v('fee_mode') === 'custom' ? Number(v('fee_pct') || 0)
    : d?.status === 'sold' && d.fee_mode === 'default' ? d.fee_applied : D.fee;
  const hid = v('holder_id') ? Number(v('holder_id')) : ms[0]?.person_id;
  const sp = M.splitDrop({ status: 'sold', price, fee_applied: fee, holder_id: hid }, ms);
  if (!sp) { prev.innerHTML = ''; return; }
  prev.innerHTML = `<div>${M.fmtExact(price, currency)} − ${fee}% = <b>${M.fmtExact(sp.net, currency)}</b> (${M.fmtShort(sp.net, currency)})</div>` +
    ms.map((m) => `<div>${esc(personName(m.person_id))}${m.person_id === hid ? ' <span class="muted">(holder)</span>' : ''}: <b>${M.fmtShort(sp.perPerson.get(m.person_id), currency)}</b> <span class="muted">${M.fmtExact(sp.perPerson.get(m.person_id), currency)}</span></div>`).join('');
}

/** Set while a modal with drop blocks is open, so "+ Another drop" knows the members. */
let addDropBlock = null;

/**
 * quick = { partyId, bossId, members }: the clear is not saved yet. Buttons become
 * "No drop" (save clear only) and "Save drops" (save clear, then each drop). Quick mode can hold many drops.
 */
function dropModal({ clearId, dropId, quick }) {
  const d = dropId ? D.drops.get(dropId) : null;
  clearId = d ? d.clear_id : clearId;
  const bossId = quick ? quick.bossId : D.clears.get(clearId).boss_id;
  const ms = quick ? quick.members : clearMembers(clearId);
  const suggestions = D.bosses.get(bossId)?.drops || [];
  const allItems = [...new Set([...suggestions, ...S.data.bosses.flatMap((b) => b.drops)])];
  const meId = myPerson()?.id;
  const holder = d ? d.holder_id : ms.some((m) => m.person_id === meId) ? meId : null;
  const multi = !d; // adding: allow several drops at once
  addDropBlock = multi ? () => {
    const wrap = $modalForm.querySelector('#drop-blocks');
    const n = wrap.querySelectorAll('.drop-block').length;
    wrap.insertAdjacentHTML('beforeend', dropBlockHtml({ ms, holder, item: suggestions[n] || '', removable: true }));
    const bl = wrap.lastElementChild;
    previewDropBlock(bl, ms, null);
    bl.querySelector('[name="item"]').focus();
  } : null;

  const saveClear = () => api('POST', '/clears', {
    party_id: quick.partyId, boss_id: quick.bossId, cleared_at: new Date().toISOString(), note: '', members: quick.members,
  });
  const title = quick ? `${bossLabel(bossId)} cleared — any drop?` : d ? 'Edit drop' : 'Add drops';
  openModal(title, `
    ${quick ? `<div class="small muted">${ms.map((m) => esc(personName(m.person_id)) + (charIgn(m.char_id) ? ` (${esc(charIgn(m.char_id))})` : '')).join(', ')} · now</div>` : ''}
    <datalist id="items">${allItems.map((i) => `<option value="${esc(i)}">`).join('')}</datalist>
    <div id="drop-blocks" class="stack">${dropBlockHtml({ d, ms, holder, item: suggestions[0] || '' })}</div>
    ${multi ? '<button type="button" data-act="add-drop-block">+ Another drop</button>' : ''}`,
  async (f) => {
    const blocks = [...f.querySelectorAll('.drop-block')].map(readDropBlock);
    const bad = blocks.find((b) => b.error);
    if (bad) { toast(bad.error, true); return false; }
    const payloads = blocks.map((b) => b.payload);
    if (d) return run(() => api('PATCH', `/drops/${d.id}`, payloads[0]), 'Drop updated');
    return run(async () => {
      const id = quick ? (await saveClear()).id : clearId;
      let saved = 0;
      try {
        for (const p of payloads) { await api('POST', `/clears/${id}/drops`, p); saved++; }
      } catch (e) {
        throw new Error(`${quick ? 'Clear saved, ' : ''}${saved}/${payloads.length} drops saved. Failed on "${payloads[saved].item}": ${e.message}`);
      }
    }, quick ? `${bossLabel(bossId)} cleared + ${payloads.length} drop${payloads.length > 1 ? 's' : ''} saved ✅`
      : `${payloads.length} drop${payloads.length > 1 ? 's' : ''} added`);
  },
  (f) => f.querySelectorAll('.drop-block').forEach((bl) => previewDropBlock(bl, ms, d)),
  quick ? {
    saveLabel: 'Save drops',
    secondary: { label: 'No drop', fn: () => run(saveClear, `${bossLabel(bossId)} cleared ✅`) },
  } : {});
}

function promptModal(title, label, value, onSave) {
  openModal(title, `<label class="field">${esc(label)}<input name="v" value="${esc(value)}" required maxlength="40"></label>`, (f) => onSave(f.v.value.trim()));
}

// ================= events =================
const acts = {
  'close-modal': () => $modal.close(),
  amt: (el) => { el.textContent = el.textContent === el.dataset.short ? el.dataset.exact : el.dataset.short; },
  copy: (el) => navigator.clipboard.writeText(el.dataset.v).then(() => toast('Copied ' + el.dataset.v), () => toast('Copy failed', true)),
  theme: () => {
    const t = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = t; LS.setItem('theme', t);
  },
  actor: () => pickActor(),
  'set-actor': (el) => setActor(el.dataset.name),
  week: (el) => { S.weekOffset = Math.min(0, S.weekOffset + Number(el.dataset.d)); render(); },
  'new-clear': (el) => clearModal({ partyId: Number(el.dataset.party), bossId: el.dataset.boss ? Number(el.dataset.boss) : null }),
  // One tap: party members with their default characters, time = now.
  'quick-clear': (el) => {
    const partyId = Number(el.dataset.party), bossId = Number(el.dataset.boss);
    const members = (D.membersByParty.get(partyId) || []).map((m) => ({ person_id: m.person_id, char_id: m.default_char_id, shares: 1 }));
    if (!members.length) return toast('Party has no members. Add them in Setup.', true);
    // Sectors never drop anything splittable, so skip the "any drop?" step entirely.
    if (isSector(D.bosses.get(bossId))) {
      return run(() => api('POST', '/clears', {
        party_id: partyId, boss_id: bossId, cleared_at: new Date().toISOString(), note: '', members,
      }), `${bossLabel(bossId)} run logged ✅`);
    }
    dropModal({ quick: { partyId, bossId, members } });
  },
  'add-drop-block': () => addDropBlock && addDropBlock(),
  'rm-drop-block': (el) => el.closest('.drop-block').remove(),
  'modal-secondary': async (el) => {
    if (!modalSecondary) return;
    el.disabled = true;
    const ok = await modalSecondary($modalForm);
    el.disabled = false;
    if (ok) $modal.close();
  },
  'edit-clear': (el) => clearModal({ clearId: Number(el.dataset.id) }),
  'del-clear': (el) => {
    const c = D.clears.get(Number(el.dataset.id));
    if (!confirm('Delete this clear and its drops? Admin can restore it.')) return;
    run(() => api('DELETE', `/clears/${c.id}`), 'Clear deleted').then((ok) => ok && (location.hash = `#/party/${c.party_id}/clears`));
  },
  'new-drop': (el) => dropModal({ clearId: Number(el.dataset.id) }),
  'edit-drop': (el) => dropModal({ dropId: Number(el.dataset.id) }),
  'del-drop': (el) => confirm('Delete this drop? Admin can restore it.') && run(() => api('DELETE', `/drops/${el.dataset.id}`), 'Drop deleted'),
  'pay-many': (el) => {
    const keys = el.dataset.keys.split(',');
    run(async () => { for (const k of keys) { const [dr, p] = k.split(':'); await api('PUT', `/drops/${dr}/payouts/${p}`, { paid: true }); } },
      keys.length > 1 ? `Marked ${keys.length} paid` : 'Marked paid');
  },
  'rm-member': (el) => confirm(`Remove ${personName(Number(el.dataset.person))} from party? Past clears stay.`) &&
    run(() => api('DELETE', `/parties/${el.dataset.party}/members/${el.dataset.person}`), 'Removed'),
  'add-target': (el) => run(() => api('PUT', `/parties/${el.dataset.party}/bosses/${el.dataset.boss}`), `${bossLabel(Number(el.dataset.boss))} added`),
  'rm-boss': (el) => run(() => api('DELETE', `/parties/${el.dataset.party}/bosses/${el.dataset.boss}`)),
  'rename-person': (el) => {
    const p = D.persons.get(Number(el.dataset.id));
    promptModal('Rename person', 'Name', p.name, (v) => run(() => api('PATCH', `/persons/${p.id}`, { name: v }), 'Renamed'));
  },
  'del-person': (el) => confirm(`Delete ${personName(Number(el.dataset.id))}? Admin can restore.`) && run(() => api('POST', `/admin/persons/${el.dataset.id}/delete`), 'Deleted'),
  'edit-char': (el) => {
    const c = D.chars.get(Number(el.dataset.id));
    openModal('Edit character', `<div class="fields"><label class="field">IGN<input name="ign" value="${esc(c.ign)}" required maxlength="30"></label>
      <label class="field">Class<input name="job" value="${esc(c.job)}" maxlength="30"></label></div>`,
    (f) => run(() => api('PATCH', `/characters/${c.id}`, { ign: f.ign.value, job: f.job.value }), 'Saved'));
  },
  'del-char': (el) => confirm(`Remove character ${charIgn(Number(el.dataset.id))}?`) && run(() => api('DELETE', `/characters/${el.dataset.id}`), 'Removed'),
  // data-back: deleting from the party's own Setup page, so leave before the page 404s.
  'del-party': (el) => confirm(`Delete party ${D.parties.get(Number(el.dataset.id))?.name}? You can restore it from Admin.`) &&
    run(async () => {
      await api('DELETE', `/parties/${el.dataset.id}`);
      adminCache = null;
      if (el.dataset.back) location.hash = '#/parties';
    }, 'Party deleted'),
  restore: (el) => run(async () => { await api('POST', '/admin/restore', { table: el.dataset.table, id: Number(el.dataset.id) }); adminCache = null; }, 'Restored'),
  'admin-logout': () => { S.adminKey = ''; LS.removeItem('adminKey'); adminCache = null; run(async () => {}); },
  'export-json': async () => {
    try { download(`boss-split-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(await api('GET', '/admin/export'), null, 2), 'application/json'); }
    catch (e) { toast(e.message, true); }
  },
  'export-csv': () => download(`boss-split-drops-${new Date().toISOString().slice(0, 10)}.csv`, dropsCsv(), 'text/csv'),
};

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-act]');
  if (!el || !acts[el.dataset.act]) return;
  e.preventDefault();
  acts[el.dataset.act](el);
});

const changes = {
  'week-filter': (el) => {
    S.weekFilter[el.dataset.key] = el.value;
    LS.setItem(el.dataset.key === 'char' ? 'weekChar' : 'weekParty', el.value);
    render();
  },
  'default-char': (el) => run(() => api('PUT', `/parties/${el.dataset.party}/members/${el.dataset.person}`, { default_char_id: el.value ? Number(el.value) : null }), 'Saved'),
  pay: (el) => run(() => api('PUT', `/drops/${el.dataset.drop}/payouts/${el.dataset.person}`, { paid: el.checked }), el.checked ? 'Marked paid' : 'Marked owed'),
};
document.addEventListener('change', (e) => {
  const el = e.target.closest('[data-change]');
  if (el && changes[el.dataset.change]) changes[el.dataset.change](el);
});

const forms = {
  login: async (f) => {
    S.key = f.key.value.trim(); S.authError = '';
    try { await reload(); LS.setItem('accessKey', S.key); start(); }
    catch (e) { S.key = ''; S.authError = e.message; renderLogin(); }
  },
  'admin-key': async (f) => {
    S.adminKey = f.key.value.trim();
    try { await reload(); } catch (e) { S.adminKey = ''; toast(e.message, true); return; }
    if (!S.data.admin) { S.adminKey = ''; toast('Wrong admin key', true); }
    else { LS.setItem('adminKey', S.adminKey); toast('Admin unlocked'); }
    adminCache = null; render();
  },
  'new-party': (f) => run(async () => { const { id } = await api('POST', '/parties', { name: f.name.value }); location.hash = `#/party/${id}/setup`; }, 'Party created'),
  'rename-party': (f) => run(() => api('PATCH', `/parties/${f.dataset.party}`, { name: f.name.value }), 'Renamed'),
  'add-member': (f) => {
    const pid = Number(f.person_id.value);
    const chars = D.charsByPerson.get(pid) || [];
    run(() => api('PUT', `/parties/${f.dataset.party}/members/${pid}`, { default_char_id: chars.length ? chars[0].id : null }), 'Member added');
  },
  'custom-boss': (f) => run(async () => {
    const { id } = await api('POST', '/bosses', { name: f.name.value, difficulty: f.difficulty.value });
    await api('PUT', `/parties/${f.dataset.party}/bosses/${id}`);
  }, 'Boss added'),
  'new-person': (f) => run(() => api('POST', '/persons', { name: f.name.value }), 'Person added'),
  'add-char': (f) => run(() => api('POST', `/persons/${f.dataset.person}/characters`, { ign: f.ign.value, job: f.job.value }), 'Character added'),
  settings: (f) => run(() => api('PUT', '/admin/settings', {
    fee_pct: Number(f.fee_pct.value), reset_dow: Number(f.reset_dow.value), reset_hour_utc: Number(f.reset_hour_utc.value),
  }), 'Settings saved'),
};
document.addEventListener('submit', (e) => {
  const f = e.target.closest('form[data-form]');
  if (!f || !forms[f.dataset.form]) return;
  e.preventDefault();
  forms[f.dataset.form](f);
});

// ================= boot =================
async function start() {
  if (!S.key && !S.adminKey) return renderLogin();
  try { await reload(); }
  catch (e) {
    if (e.status === 401) { S.key = ''; LS.removeItem('accessKey'); S.authError = 'Access key no longer valid.'; return renderLogin(); }
    $app.innerHTML = `<p class="bad">Could not load: ${esc(e.message)}</p>`; return;
  }
  render();
  if (!S.actor) pickActor();
}
start();
