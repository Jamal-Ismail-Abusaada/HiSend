'use strict';
const { invoke } = window.__TAURI__.core;
const { listen } = window.__TAURI__.event;
const $ = (id) => document.getElementById(id);

let state = { version: 0, me: { name: '', receiving: false, addresses: [] }, peers: [], transfers: [], devices: [], history: [] };
let lang = localStorage.lang || (navigator.language.startsWith('ar') ? 'ar' : 'en');
let folder = '';
/** Everything about what is on screen. `parcel` is what waits for a device. */
const ui = { page: 'home', parcel: null, watch: null, problem: '', text: '', address: '', name: null, help: false, open: null, leaving: false };
/** Kept in memory only, to offer "try again". */
const sent = new Map();

// ---- words

const esc = (t) => String(t).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const fill = (key, ...values) => values.reduce((t, v, i) => t.replaceAll(`%${i + 1}$s`, () => v), WORDS[lang][key]);
/** Safe HTML. Values that come from other devices go through `name`. */
const t = (key, ...values) => fill(key, ...values);
const name = (text) => `<bdi>${esc(text)}</bdi>`;
const icon = (id) => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${ICONS[id]}"/></svg>`;
const sign = (id, extra = '') => `<span class="sign ${extra}">${icon(id)}</span>`;

function size(bytes) {
  const units = WORDS.units[lang];
  let unit = 0;
  while (bytes >= 1000 && unit < 3) { bytes /= 1000; unit++; }
  return `${unit && bytes < 10 ? bytes.toFixed(1) : bytes.toFixed(0)} ${units[unit]}`;
}
function files(n) {
  if (n < 3) return t(['n0', 'n1', 'n2'][n]);
  const kind = new Intl.PluralRules(lang).select(n);
  return fill(kind === 'few' ? 'n_few' : kind === 'many' ? 'n_many' : 'n_other', String(n));
}

const REASONS = {
  unreachable: 'e_unreachable', peer_gone: 'e_unreachable', connection_lost: 'e_connection_lost', code_mismatch: 'e_code', not_same_device: 'e_not_same',
  no_identity: 'e_not_same', too_many_tries: 'e_tries', no_answer: 'e_no_answer', space: 'e_space', peer_space: 'e_peer_space', peer_off: 'e_peer_off', off: 'e_peer_off',
  peer_busy: 'e_busy', busy: 'e_busy', read_failed: 'e_read', source_changed: 'e_changed', write_failed: 'e_write', peer_write_failed: 'e_write', damaged: 'e_damaged',
  bad_name: 'e_name', update_needed: 'e_update',
};
const over = (x) => ['done', 'declined', 'cancelled', 'failed'].includes(x.status);

function headline(x) {
  const peer = name(x.peer);
  switch (x.status) {
    case 'connecting': case 'pairing': return t('connecting', peer);
    case 'compare': return t('compare_title', peer);
    case 'waiting': return t('waiting', peer);
    case 'active': return t(x.out ? 'sending_to' : 'receiving_from', peer);
    case 'paused': case 'checking': case 'lost': case 'cancelled': return t(x.status);
    case 'done': return x.out ? t('sent_ok', peer) : t('received_ok');
    case 'declined': return x.out ? t('declined', peer) : t('declined_in');
    default: return t('failed');
  }
}

// ---- pieces

const act = (name, value) => `data-act="${name}"${value === undefined ? '' : ` data-value="${esc(value)}"`}`;
const button = (label, action, { tone = '', sign: s, value, off } = {}) => `<button class="big ${tone}" ${act(action, value)} ${off ? 'disabled' : ''}>${s ? icon(s) : ''}${label}</button>`;
const row = (s, title, sub, action, value) => {
  const inner = `${sign(s)}<span class="words"><b>${title}</b>${sub ? `<span>${sub}</span>` : ''}</span>`;
  return action ? `<button class="card row" ${act(action, value)}>${inner}</button>` : `<div class="card row">${inner}</div>`;
};
const back = (title, to) => `<div class="bar"><button class="spot flip" ${act('go', to)} aria-label="${t('back')}" title="${t('back')}">${icon('back')}</button><h1>${title}</h1></div>`;
const page = (body, foot = '') => `<div class="page">${body}</div><div class="foot">${foot}</div>`;
const code = (c) => `<div class="code">${esc(c.slice(0, 3))} ${esc(c.slice(3))}</div>`;
const deviceIcon = (kind) => (kind === 'computer' ? 'computer' : 'phone');

// ---- screens

function home() {
  // What is running, and only the latest result, so that sending stays in reach.
  const visible = state.transfers.filter((x) => x.out || !['pairing', 'compare', 'request'].includes(x.status));
  const shown = [...visible.filter((x) => !over(x)).slice(0, 3), ...visible.filter(over).slice(0, 1)];
  const icons = { done: 'check', failed: 'alert', lost: 'alert', declined: 'alert', cancelled: 'alert' };
  return `<div class="bar"><img src="logo.svg" alt=""><h1>HiSend</h1><button class="spot" ${act('go', 'settings')} aria-label="${t('settings')}" title="${t('settings')}">${icon('settings')}</button></div>
${shown.map((x) => row(icons[x.status] || (x.out ? 'send' : 'receive'), name(x.peer), headline(x), 'watch', x.id)).join('')}
<section class="start">${icon('send')}<strong>${t('drop')}</strong><span class="muted">${t('or_choose')}</span>
${button(t('choose_files'), 'choose')}<div class="links"><button class="link" ${act('chooseFolder')}>${t('folder')}</button><button class="link" ${act('go', 'text')}>${t('text')}</button></div></section>
<button class="card row" role="switch" aria-checked="${state.me.receiving}" ${act('receiving')}>${sign('receive')}<span class="words"><b>${t('receive')}</b><span>${t(state.me.receiving ? 'receive_on' : 'receive_off')}</span></span><span class="switch"><i></i></span></button>
${row('folder', t('received'), '', 'go', 'received')}
<p class="muted small mid">${t('my_name')}: ${name(state.me.name)}</p>`;
}

const textPage = () => `${back(t('text'), 'home')}<textarea id="text" maxlength="12000" aria-label="${t('text')}" placeholder="${t('write_here')}">${esc(ui.text)}</textarea>${button(t('next_step'), 'textNext')}`;

function devices() {
  const near = state.peers.filter((p) => !p.id.startsWith('manual:'));
  const kinds = { mine: 'mine', known: 'known' };
  return `${back(t('to_whom'), 'home')}
${near.map((p) => row(deviceIcon(p.kind), name(p.name), t(kinds[p.trust] || 'stranger'), 'send', p.id)).join('')}
<div class="mid"><p><b>${t('searching')}</b></p><p class="muted">${t('search_hint')}</p></div>
${ui.help ? `<div class="card stack"><p>${t('help_wifi')}</p><p>${t('help_address')}</p><input id="address" dir="ltr" autocomplete="off" aria-label="${t('address')}" placeholder="192.168.1.5" value="${esc(ui.address)}">${button(t('connect'), 'address')}</div>` : button(t('not_seen'), 'help', { tone: 'quiet' })}`;
}

function request(x) {
  const peer = name(x.peer);
  if (x.status === 'compare') return page(`${sign('receive', 'large')}<h1>${t('compare_in', peer)}</h1>${code(x.code || '')}<p class="muted">${t('compare_in_sub')}</p>`, button(t('refuse'), 'no', { tone: 'danger', value: x.id }));
  const list = x.text == null ? `<p class="muted">${size(x.total)}</p><ul class="card names">${x.files.slice(0, 4).map((f) => `<li>${name(f.name)}</li>`).join('')}</ul>` : '';
  return page(`${sign('receive', 'large')}<h1>${x.text == null ? t('wants_files', peer, files(x.count)) : t('wants_text', peer)}</h1>${list}`,
    button(t('accept'), 'yes', { sign: 'check', value: x.id }) + button(t('refuse'), 'no', { tone: 'quiet', value: x.id }));
}

const link = (text) => { try { const u = new URL(text.trim()); return /^https?:$/.test(u.protocol) && !/\s/.test(text.trim()) ? u.href : null; } catch { return null; } };

function watch(x) {
  const cancel = button(t('cancel'), 'cancel', { tone: 'quiet', value: x.id });
  const done = (tone) => button(t('done'), 'dismiss', { tone, value: x.id });
  if (x.status === 'compare') return page(`<h1>${headline(x)}</h1>${code(x.code || '')}<p class="muted">${t('compare_why')}</p>`, button(t('yes_same'), 'yes', { sign: 'check', value: x.id }) + button(t('no_different'), 'no', { tone: 'danger', value: x.id }));
  if (x.status === 'done') {
    const device = state.devices.find((d) => d.id === x.device);
    const text = !x.out && x.text != null;
    return page(`${sign('check', 'large ok')}<h1>${headline(x)}</h1>${text ? `<div class="card got" dir="auto">${esc(x.text)}</div>` : x.out ? '' : `<p class="muted path">${name(folder)}</p>`}
${!x.out && device?.trust === 'known' ? `<div class="card stack"><b>${t('is_mine', name(x.peer))}</b><span class="muted">${t('is_mine_sub')}</span>${button(t('yes_mine'), 'mine', { tone: 'quiet', value: x.device })}</div>` : ''}`,
    (text ? button(t('copy'), 'copy', { sign: 'text', value: x.id }) + (link(x.text) ? button(t('open_link'), 'openLink', { tone: 'quiet', value: x.id }) : '') : x.out ? '' : button(t('open_files'), 'openFolder', { sign: 'folder' })) + done(x.out ? '' : 'quiet'));
  }
  if (over(x)) return page(`${sign('alert', 'large bad')}<h1>${headline(x)}</h1>${x.status === 'failed' ? `<p class="muted">${t(REASONS[x.error] || 'e_other')}</p>` : ''}`, (sent.has(x.id) ? button(t('try_again'), 'again', { value: x.id }) : '') + done('quiet'));
  if (['active', 'paused', 'lost', 'checking'].includes(x.status)) {
    const pause = !x.out ? '' : x.status === 'active' ? button(t('pause'), 'pause', { tone: 'quiet', sign: 'pause', value: x.id }) : x.status === 'paused' ? button(t('resume'), 'resume', { sign: 'play', value: x.id }) : '';
    return page(`<h1>${headline(x)}</h1>${x.status === 'lost' ? `<p class="muted">${t('lost_sub')}</p>` : ''}<div class="percent" data-live="percent"></div><progress max="1" data-live="part" aria-label="${t('in_progress')}"></progress><p data-live="amount"></p><p class="muted" data-live="left"></p>`, pause + cancel);
  }
  return page(`${sign('send', 'large')}<h1>${headline(x)}</h1>`, cancel);
}

function settings() {
  const names = { mine: 'mine', known: 'known', blocked: 'blocked' };
  const choices = (d) => (d.trust === 'blocked' ? button(t('unblock'), 'trust', { value: `known ${d.id}` })
    : button(t(d.trust === 'known' ? 'auto_accept' : 'ask_first'), 'trust', { value: `${d.trust === 'known' ? 'mine' : 'known'} ${d.id}` }) + button(t('block'), 'trust', { tone: 'danger', value: `blocked ${d.id}` }))
    + button(t('forget'), 'trust', { tone: 'quiet', value: `forget ${d.id}` });
  return `${back(t('settings'), 'home')}
<h2>${t('my_name')}</h2><input id="name" maxlength="40" dir="auto" aria-label="${t('my_name')}" value="${esc(ui.name ?? state.me.name)}">${button(t('save'), 'saveName', { tone: 'quiet' })}
<h2>${t('language')}</h2><div class="pair">${button('العربية', 'lang', { tone: lang === 'ar' ? '' : 'quiet', value: 'ar' })}${button('English', 'lang', { tone: lang === 'en' ? '' : 'quiet', value: 'en' })}</div>
<h2>${t('save_folder')}</h2><p class="path">${name(folder)}</p>${button(t('change'), 'changeFolder', { tone: 'quiet', off: state.transfers.some((x) => !over(x)) })}
<h2>${t('my_devices')}</h2>${state.devices.length ? '' : `<p class="muted">${t('no_devices')}</p>`}
${state.devices.map((d) => row(deviceIcon(d.kind), name(d.name), t(names[d.trust]), 'openDevice', d.id) + (ui.open === d.id ? choices(d) : '')).join('')}
<h2>${t('address')}</h2><p class="path">${state.me.addresses.length ? state.me.addresses.map(name).join('<br>') : t('no_network')}</p>
<p class="muted small">${t('privacy')}</p>`;
}

function received() {
  const list = state.history.filter((x) => !x.out && x.status === 'done' && x.files.length).slice(0, 30);
  return `${back(t('received'), 'home')}${button(t('open_files'), 'openFolder', { sign: 'folder' })}
${list.length ? '' : `<p class="mid">${t('nothing_yet')}</p>`}
${list.map((x) => row('file', x.count === 1 ? name(x.files[0].saved || x.files[0].name) : files(x.count), `${name(x.peer)} · ${size(x.total)}`)).join('')}
${state.history.length ? button(t('clear_list'), 'clear', { tone: 'quiet' }) + `<p class="muted small mid">${t('clear_note')}</p>` : ''}`;
}

const leaving = () => page(`${sign('alert', 'large')}<h1>${t('leave_title')}</h1><p class="muted">${t('leave_sub')}</p>`, button(t('stay'), 'stay') + button(t('leave'), 'leave', { tone: 'danger' }));

// ---- drawing

let drawn = '';
let drawnScreen = '';
function draw() {
  document.documentElement.lang = lang;
  document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
  const asking = state.transfers.find((x) => !x.out && ['compare', 'request'].includes(x.status));
  const watched = state.transfers.find((x) => x.id === ui.watch);
  const screen = ui.leaving ? 'leaving' : asking ? `request:${asking.id}:${asking.status}` : watched ? `watch:${watched.id}:${watched.status}` : ui.page;
  const body = ui.leaving ? leaving() : asking ? request(asking) : watched ? watch(watched)
    : { home, text: textPage, devices, settings, received }[ui.page]();
  const html = (ui.problem ? `<p class="note" role="alert">${t(ui.problem)}</p>` : '') + body;
  // The page is rebuilt only when it really looks different. Progress changes numbers in place.
  if (html !== drawn) {
    const focus = document.activeElement;
    const again = focus?.id ? `#${focus.id}` : focus?.dataset?.act ? `[data-act="${focus.dataset.act}"]${focus.dataset.value ? `[data-value="${CSS.escape(focus.dataset.value)}"]` : ''}` : null;
    const selection = focus?.selectionStart == null ? null : [focus.selectionStart, focus.selectionEnd, focus.selectionDirection];
    const scroll = [focus?.scrollTop, focus?.scrollLeft];
    drawn = html;
    $('view').innerHTML = html;
    const next = again && document.querySelector(again);
    const title = document.querySelector('main h1');
    if (screen !== drawnScreen && title) {
      title.tabIndex = -1;
      title.focus({ preventScroll: true });
      window.scrollTo(0, 0);
    } else if (next) {
      next.focus({ preventScroll: true });
      if (selection && next.setSelectionRange) next.setSelectionRange(...selection);
      [next.scrollTop, next.scrollLeft] = scroll;
    }
    drawnScreen = screen;
    if (title && $('say').textContent !== title.textContent) $('say').textContent = title.textContent;
  }
  if (watched && !asking) live(watched);
}
function live(x) {
  const set = (id, value) => { const e = document.querySelector(`[data-live=${id}]`); if (e && e.textContent !== value) e.textContent = value; };
  const part = x.total ? Math.min(1, x.done / x.total) : 0;
  const bar = document.querySelector('[data-live=part]');
  if (bar) bar.value = part;
  set('percent', `${Math.floor(part * 100)}%`);
  set('amount', t('of', size(x.done), size(x.total)));
  const seconds = x.rate ? (x.total - x.done) / x.rate : 0;
  set('left', x.status === 'active' && x.rate ? `${seconds < 60 ? t('left_sec') : t('left_min', String(Math.ceil(seconds / 60)))} · ${size(x.rate)} ${t('per_second')}` : '');
}

// ---- actions

const run = async (cmd, values = {}) => {
  const reply = JSON.parse(await invoke('command', { json: JSON.stringify({ cmd, ...values }) }));
  if (reply.error) ui.problem = REASONS[reply.error] || 'e_other';
  return reply;
};
const find = (id) => state.transfers.find((x) => x.id === id);

function parcel(items) {
  if (items.length) Object.assign(ui, { parcel: { items }, page: 'devices', watch: null, problem: '' });
}
async function load(name, values) {
  ui.problem = '';
  try { parcel(await invoke(name, values)); } catch { Object.assign(ui, { problem: 'cannot_read', page: 'home', watch: null }); }
  draw();
}
async function send(peer) {
  const content = ui.parcel;
  if (!content) return;
  const reply = await run('send', { peer, ...content });
  if (!reply.ok) return;
  sent.set(reply.id, content);
  Object.assign(ui, { watch: reply.id, page: 'home', parcel: null, text: '', address: '' });
}

const actions = {
  go: (to) => Object.assign(ui, { page: to, problem: '', help: false, name: null, open: null }),
  watch: (id) => { ui.watch = id; },
  choose: () => load('choose', { folder: false }),
  chooseFolder: () => load('choose', { folder: true }),
  textNext: () => { if (ui.text.trim()) Object.assign(ui, { parcel: { text: ui.text }, page: 'devices' }); },
  send,
  help: () => { ui.help = true; },
  address: async () => {
    const reply = await run('address', { address: ui.address });
    if (reply.ok) await send(reply.id); else ui.problem = 'bad_address';
  },
  receiving: () => run('receiving', { on: !state.me.receiving }),
  yes: (id) => { ui.watch = id; return run('answer', { id, yes: true }); },
  no: (id) => run('answer', { id, yes: false }),
  cancel: (id) => run('cancel', { id }),
  pause: (id) => run('pause', { id, on: true }),
  resume: (id) => run('pause', { id, on: false }),
  dismiss: (id) => { ui.watch = null; sent.delete(id); return run('dismiss', { id }); },
  again: (id) => { Object.assign(ui, { parcel: sent.get(id), page: 'devices', watch: null }); sent.delete(id); return run('dismiss', { id }); },
  mine: (device) => run('trust', { device, level: 'mine' }),
  trust: (value) => { const [level, device] = value.split(' '); ui.open = null; return run('trust', { device, level }); },
  openDevice: (id) => { ui.open = ui.open === id ? null : id; },
  copy: (id) => navigator.clipboard.writeText(find(id).text),
  openLink: (id) => invoke('open_link', { url: link(find(id).text) }),
  openFolder: () => invoke('open_folder'),
  changeFolder: async () => { folder = await invoke('change_folder'); },
  saveName: async () => { if (ui.name?.trim()) await run('name', { name: ui.name }); ui.name = null; },
  lang: (to) => { lang = localStorage.lang = to; },
  clear: () => run('clear_history'),
  stay: () => { ui.leaving = false; },
  leave: () => invoke('quit'),
};

async function perform(action, value) {
  ui.problem = '';
  try { await actions[action](value); }
  catch { ui.problem = 'e_other'; }
  draw();
}

document.addEventListener('click', async (event) => {
  const target = event.target.closest('[data-act]');
  if (!target) return;
  const { act: action, value } = target.dataset;
  await perform(action, value);
});
document.addEventListener('input', (event) => {
  if (event.target.id in ui) ui[event.target.id] = event.target.value;
});
document.addEventListener('keydown', (event) => {
  if (event.isComposing) return;
  if (event.key === 'Enter' && event.target.id === 'address') perform('address');
  if (event.key === 'Enter' && event.target.id === 'name') perform('saveName');
  if (event.key === 'Escape') { if (ui.leaving) ui.leaving = false; else if (ui.watch) ui.watch = null; else actions.go('home'); draw(); }
});
document.addEventListener('contextmenu', (event) => { if (!event.target.closest('input,textarea,.got')) event.preventDefault(); });

const cover = (on) => { $('drop').hidden = !on; $('drop').textContent = t('drop_now'); };
listen('tauri://drag-enter', () => cover(true));
listen('tauri://drag-leave', () => cover(false));
listen('tauri://drag-drop', (event) => { cover(false); load('dropped', { paths: event.payload.paths }); });
listen('closing', () => { ui.leaving = true; draw(); });
listen('state', (event) => take(event.payload));

function take(json) {
  const next = JSON.parse(json);
  if (next.version < state.version) return;
  state = next;
  if (!state.transfers.some((x) => !over(x))) ui.leaving = false;
  draw();
}
(async () => {
  folder = await invoke('folder');
  take(await invoke('state'));
})();
