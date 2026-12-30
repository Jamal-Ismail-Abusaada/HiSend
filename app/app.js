import { messages, formatFileCount } from './i18n.js';
import { LocalTransport } from './transport.js';
import { connectionPage, joinPage } from './connection.js';

const $ = id => document.getElementById(id);
const escape = value => String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
function readPreferences() { try { return JSON.parse(localStorage.getItem('hisend.preferences')) || {}; } catch { return {}; } }
const prefs = readPreferences();
let lang = ['ar', 'en'].includes(prefs.lang) ? prefs.lang : (navigator.language.startsWith('ar') ? 'ar' : 'en');
// Arabic is the default for this Arabic-first development project; saved preferences take priority.
if (!prefs.lang) lang = 'ar';
let theme = ['light', 'dark', 'system'].includes(prefs.theme) ? prefs.theme : 'light';
let textSize = [100, 125, 150, 200].includes(prefs.textSize) ? prefs.textSize : 100;
let selected = [], receiver = '', snapshot = null, disconnected = false, busy = false, polling = false;
let nameDraft = null, errorMessage = '', toastTimer, cancelId = null, lastSignature = '';
const networkSurface = location.protocol === 'https:';
let invitation = networkSurface ? new URLSearchParams(location.hash.slice(1)).get('join') : null;
if (invitation) history.replaceState(null, '', location.pathname + location.search);
let joinRequired = Boolean(invitation), networkBusy = false, networkAddress = '', revokeId = null;
let joinName = prefs.name || (/Android|iPhone|iPad/i.test(navigator.userAgent) ? 'هاتفي' : 'جهازي');
const transport = new LocalTransport(), sources = new Map(), running = new Set(), failed = new Set(), metrics = new Map(), announced = new Map();
const terminal = new Set(['completed', 'declined', 'cancelled', 'expired']);
const t = key => messages[lang][key] || messages.en[key] || key;
const n = value => new Intl.NumberFormat(lang).format(value);
const fileCount = count => formatFileCount(lang, count);
const iconPaths = {
  send: '<path d="m21 3-7 18-4-7-7-4Z"/><path d="m10 14 5-5"/>',
  receive: '<path d="M12 3v12m-5-5 5 5 5-5"/><path d="M4 15v5a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-5"/>',
  history: '<path d="M3 11a9 9 0 1 1 2 7M3 4v7h7"/><path d="M12 7v5l3 2"/>',
  settings: '<path d="m9 3-1 3-3 1-2 4 2 2v4l3 1 2 3h4l2-3 3-1v-4l2-2-2-4-3-1-1-3Z"/><circle cx="12" cy="12" r="3"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9 9a3 3 0 0 1 6 0c0 2-3 2-3 4m0 3h.01"/>',
  file: '<path d="M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8Z"/><path d="M14 3v5h5M9 13h6m-6 4h4"/>',
  image: '<rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8" cy="8" r="1.5"/><path d="m3 17 5-5 4 4 4-6 5 7"/>',
  video: '<rect x="3" y="4" width="18" height="16" rx="3"/><path d="m10 8 5 4-5 4Z"/>',
  folder: '<path d="M3 7V5a1 1 0 0 1 1-1h6l2 3h8a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1Z"/>',
  plus: '<path d="M12 5v14M5 12h14"/>', close: '<path d="m6 6 12 12M6 18 18 6"/>',
  refresh: '<path d="M20 7v5h-5M4 17v-5h5"/><path d="M5 8a8 8 0 0 1 13-3l2 3M4 16l2 3a8 8 0 0 0 13-3"/>',
  check: '<path d="m5 12 4 4L19 6"/>', shield: '<path d="M12 3 4 6v6c0 5 8 9 8 9s8-4 8-9V6Z"/><path d="m8 12 3 3 5-6"/>',
  wifi: '<path d="M3 8a15 15 0 0 1 18 0M6 12a10 10 0 0 1 12 0m-9 4a5 5 0 0 1 6 0m-3 4h.01"/>',
  monitor: '<rect x="3" y="3" width="18" height="13" rx="2"/><path d="M12 16v5m-5 0h10"/>',
  devices: '<rect x="3" y="3" width="13" height="13" rx="2"/><rect x="13" y="9" width="8" height="12" rx="2"/><path d="M7 20h3m-1-4v4"/>',
  text: '<path d="M4 5h16M12 5v15m-4 0h8M4 5v3m16-3v3"/>',
  lock: '<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3m-4 5v2"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6m0-10h.01"/>',
  moon: '<path d="M20 14A9 9 0 0 1 10 3a9 9 0 1 0 10 11Z"/>',
  pause: '<path d="M8 5v14M16 5v14"/>', play: '<path d="m8 4 12 8-12 8Z"/>',
  copy: '<rect x="8" y="8" width="13" height="13" rx="2"/><path d="M16 8V3H3v13h5"/>',
};
const icon = name => `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">${iconPaths[name] || iconPaths.file}</svg>`;
function size(value) {
  const unit = value >= 1024 ** 3 ? 'GB' : value >= 1024 ** 2 ? 'MB' : value >= 1024 ? 'KB' : 'B';
  const divisor = { B: 1, KB: 1024, MB: 1024 ** 2, GB: 1024 ** 3 }[unit];
  return `${new Intl.NumberFormat(lang, { maximumFractionDigits: 1 }).format(value / divisor)} ${unit}`;
}
function route() {
  const [page, query] = location.hash.slice(1).split('?');
  return { page: ['send', 'receive', 'history', 'settings', 'help', 'connect'].includes(page) ? page : 'send', filter: new URLSearchParams(query).get('filter') || 'all' };
}
function savePreferences() {
  try { localStorage.setItem('hisend.preferences', JSON.stringify({ lang, theme, textSize, name: snapshot?.me.name || prefs.name })); } catch { /* Preferences are optional in private storage. */ }
}
function appearance() {
  document.documentElement.lang = lang;
  document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
  const currentTheme = theme === 'system' ? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') : theme;
  document.documentElement.dataset.theme = currentTheme;
  document.documentElement.style.fontSize = `${textSize * 1.0625}%`;
  document.querySelector('meta[name=theme-color]').content = currentTheme === 'dark' ? '#142329' : '#F4F7F8';
  document.querySelector('.skip-link').textContent = t('skip');
}
function toast(message) {
  $('toast').textContent = message; $('toast').hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { $('toast').hidden = true; }, 5500);
}
function showError(error) {
  errorMessage = t(messages[lang][error.code] ? error.code : 'error');
  toast(errorMessage); render();
}
function fileIcon(name) { return /\.(png|jpe?g|gif|heic|webp|raw|svg)$/i.test(name) ? 'image' : /\.(mp4|mov|mkv|webm)$/i.test(name) ? 'video' : 'file'; }
const myId = () => snapshot?.me.id;
const incoming = () => (snapshot?.transfers || []).filter(x => x.receiver === myId() && x.status === 'pending');
const button = (label, action, extra = '', classes = 'button') => `<button type="button" class="${classes}" data-action="${action}" ${extra}>${label}</button>`;
function receivePanel() {
  const me = snapshot?.me;
  return `<section class="panel receive-panel" aria-labelledby="receive-panel-title">
    <div class="receive-symbol">${icon('receive')}</div><h2 id="receive-panel-title">${t('receiveTitle')}</h2><p class="muted small-text">${t('receiveSub')}</p>
    <div class="device-identity"><small>${t('deviceName')}</small><strong>${escape(me?.name || 'HiSend')}</strong></div>
    <label class="switch-row" for="receive-toggle"><span>${t(me?.receiving ? 'receiveOn' : 'receiveOff')}</span><input class="switch" type="checkbox" role="switch" id="receive-toggle" ${me?.receiving ? 'checked' : ''} ${!me || disconnected ? 'disabled' : ''}></label>
    <p class="receive-note">${t('consent')}</p></section>`;
}
function fileSelection() {
  if (!selected.length) return `<div class="dropzone" id="dropzone">
    <div class="file-art" aria-hidden="true"><div class="paper">${icon('image')}</div><div class="paper">${icon('file')}</div><div class="paper">${icon('video')}</div></div>
    <h3>${t('dropTitle')}</h3><p>${t('dropSub')}</p>${button(icon('plus') + t('browse'), 'browse', '', 'button primary')}<small>${t('anyType')}</small></div>`;
  return `<div id="dropzone"><div class="section-heading"><h3>${t('selected')} <span class="count">${n(selected.length)}</span></h3>${button(t('removeAll'), 'clear', '', 'text-link')}</div>
    <ul class="file-list" data-scroll="selection">${selected.map(file => `<li class="file-row"><span class="file-symbol">${icon(fileIcon(file.name))}</span><div class="file-description"><bdi class="filename">${escape(file.path)}</bdi><span class="file-meta" dir="auto">${size(file.size)}</span></div>${button(icon('close'), 'remove', `data-key="${escape(file.key)}" aria-label="${t('remove')}: ${escape(file.name)}"`, 'icon-button')}</li>`).join('')}</ul>
    <p class="selection-total">${fileCount(selected.length)} <span aria-hidden="true">·</span> <bdi>${size(selected.reduce((sum, f) => sum + f.size, 0))}</bdi></p>
    ${button(icon('plus') + t('addMore'), 'browse', '', 'button outline small')}</div>`;
}
function deviceSelection() {
  const peers = snapshot?.peers || [];
  if (!peers.length) return `<div class="device-empty">${icon('devices')}<div><h3>${t('noDevices')}</h3><p>${t(networkSurface || snapshot?.network?.enabled ? 'networkReceiveHint' : 'noDevicesSub')}</p><a class="text-link" href="${networkSurface ? '#help' : '#connect'}">${t('deviceHelp')}</a></div></div>`;
  return `<div class="device-grid">${peers.map(peer => `<button type="button" class="device" aria-pressed="${receiver === peer.id}" data-action="select-device" data-id="${peer.id}"><span class="device-symbol">${icon('monitor')}</span><span><b>${escape(peer.name)}</b><small>${t(receiver === peer.id ? 'selectedDevice' : 'readyReceive')}</small></span>${receiver === peer.id ? icon('check') : ''}</button>`).join('')}</div>`;
}
function sendPage() {
  const selectedPeer = snapshot?.peers.find(peer => peer.id === receiver);
  const recent = (snapshot?.transfers || []).filter(x => !(x.receiver === myId() && x.status === 'pending')).reverse().slice(0, 3);
  return `<header class="page-heading"><h1>${t('title')}</h1><p>${t('subtitle')}</p></header>
    ${incoming().length ? `<section aria-label="${t('incoming')}">${incoming().map(x => transferCard(x)).join('')}</section>` : ''}
    <div class="page-layout"><div><section class="send-panel" aria-label="${t('send')}">
    <ol class="steps" aria-label="${t('send')}"><li class="${selected.length ? 'done' : 'active'}"><span>${selected.length ? icon('check') : n(1)}</span>${t('chooseFiles')}</li><li class="${selected.length && !receiver ? 'active' : receiver ? 'done' : ''}"><span>${receiver ? icon('check') : n(2)}</span>${t('chooseDevice')}</li><li class="${selected.length && receiver ? 'active' : ''}"><span>${n(3)}</span>${t('reviewSend')}</li></ol>
    ${fileSelection()}<div class="quick-add">${button(icon('folder') + t('folder'), 'folder', '', 'button ghost')}${button(icon('text') + t('text'), 'text', '', 'button ghost')}</div>
    ${selected.some(f => f.path.includes('/')) ? `<p class="folder-note">${t('folderNote')}</p>` : ''}
    <div class="section-divider"></div><div class="section-heading"><h2>${t('nearby')} ${snapshot?.peers.length ? `<span class="count">${n(snapshot.peers.length)}</span>` : ''}</h2>${button(icon('refresh') + t('refresh'), 'refresh', '', 'text-link')}</div>
    ${deviceSelection()}<div class="send-footer"><div>${selected.length && selectedPeer ? `${fileCount(selected.length)} · ${t('sendTo')} <strong>${escape(selectedPeer.name)}</strong>` : t('selectFirst')}</div>
    ${button(icon('send') + t(busy ? 'working' : 'sendFiles'), 'offer', !selected.length || !selectedPeer || busy || disconnected ? 'disabled' : '', 'button primary')}</div>
    ${errorMessage ? `<p class="inline-error" role="alert">${escape(errorMessage)}</p>` : ''}</section>
    <div class="reassurance"><span>${icon('file')}${t('original')}</span><span>${icon('lock')}${t('private')}</span><span>${icon('check')}${t('noAccount')}</span></div></div>
    <aside class="side-stack">${receivePanel()}<div class="tip">${icon('help')}<div><h3>${t('keepOpen')}</h3><p>${t('noDevicesSub')}</p><a href="#help">${t('deviceHelp')}</a></div></div></aside></div>
    <section class="recent-panel" aria-labelledby="recent-title"><div class="section-heading"><h2 id="recent-title">${t('recent')}</h2><a class="text-link" href="#history">${t('allHistory')}</a></div>
    ${recent.length ? recent.map(x => transferCard(x)).join('') : emptyHistory()}</section>`;
}
function emptyHistory() { return `<div class="empty-history">${icon('history')}<div><h3>${t('emptyHistory')}</h3><p>${t('emptyHistorySub')}</p></div></div>`; }
function transferCard(transfer) {
  const own = transfer.sender === myId(), isIncoming = !own && transfer.status === 'pending';
  const bytes = transfer.files.reduce((sum, file) => sum + file.offset, 0);
  const percent = transfer.total ? Math.floor(bytes / transfer.total * 100) : transfer.status === 'completed' ? 100 : 0;
  const active = ['uploading', 'paused'].includes(transfer.status);
  const currentFile = active ? transfer.files.find(file => !file.sha256) || transfer.files[0] : transfer.files[0];
  const metric = metrics.get(transfer.id), rate = metric?.rate || 0;
  const time = rate ? Math.ceil((transfer.total - bytes) / rate) : null;
  const showPause = own && transfer.status === 'uploading' && !failed.has(transfer.id);
  const date = new Intl.DateTimeFormat(lang, { hour: 'numeric', minute: '2-digit' }).format(new Date(transfer.created));
  return `<article class="transfer-card" data-transfer="${transfer.id}"><div class="transfer-heading"><div><h3>${isIncoming ? t('requestFrom') : t(own ? 'sent' : 'received')} <bdi>${escape(own ? transfer.receiverName : transfer.senderName)}</bdi></h3><p class="transfer-detail">${fileCount(transfer.files.length)} · <bdi>${size(transfer.total)}</bdi> · <time datetime="${new Date(transfer.created).toISOString()}">${date}</time></p></div><span class="status ${transfer.status}">${icon(transfer.status === 'completed' ? 'check' : active ? 'send' : 'history')}${t(transfer.status)}</span></div>
    ${!isIncoming && currentFile ? `<p class="transfer-filename"><bdi>${escape(currentFile.relativePath)}</bdi></p>` : ''}
    ${isIncoming ? `<ul class="file-list" aria-label="${t('requestedFiles')}" data-scroll="request-${transfer.id}">${transfer.files.map(file => `<li class="file-row"><span class="file-symbol">${icon(fileIcon(file.name))}</span><span class="file-description"><bdi class="filename">${escape(file.relativePath)}</bdi><span class="file-meta">${size(file.size)}</span></span></li>`).join('')}</ul><div class="transfer-actions">${button(icon('check') + t('accept'), 'transfer-action', `data-id="${transfer.id}" data-verb="accept"`, 'button primary')}${button(t('decline'), 'transfer-action', `data-id="${transfer.id}" data-verb="decline"`, 'button outline')}</div>` : ''}
    ${active ? `<progress max="100" value="${percent}" aria-label="${t('transfer')} ${escape(transfer.files[0]?.name || '')}">${n(percent)}%</progress><div class="transfer-stats"><span>${n(percent)}% · <bdi>${size(bytes)} / ${size(transfer.total)}</bdi></span><span>${t('completedFiles')}: ${n(transfer.files.filter(f => f.sha256).length)} / ${n(transfer.files.length)}</span>${rate && transfer.status === 'uploading' ? `<span>${t('speed')}: <bdi>${size(rate)}/${t('second')}</bdi></span>` : ''}${time && transfer.status === 'uploading' ? `<span>${t('remaining')}: ${n(time > 60 ? Math.ceil(time / 60) : time)} ${t(time > 60 ? 'minute' : 'second')}</span>` : ''}</div>` : ''}
    ${(failed.has(transfer.id) || (own && active && !sources.has(transfer.id))) && !terminal.has(transfer.status) ? `<p class="inline-error">${t(sources.has(transfer.id) ? 'uploadError' : 'missingSource')}</p>` : ''}
    ${own && active ? `<div class="transfer-actions">${sources.has(transfer.id) ? button(icon(showPause ? 'pause' : 'play') + t(showPause ? 'pause' : 'resume'), 'transfer-action', `data-id="${transfer.id}" data-verb="${showPause ? 'pause' : 'resume'}"`, 'button outline small') : ''}${button(t('cancelTransfer'), 'cancel-transfer', `data-id="${transfer.id}"`, 'button ghost small')}</div>` : ''}
    ${!isIncoming && !terminal.has(transfer.status) && !active ? `<div class="transfer-actions">${button(t('cancelTransfer'), 'cancel-transfer', `data-id="${transfer.id}"`, 'button ghost small')}</div>` : ''}
    ${!own && active ? `<div class="transfer-actions">${button(t('cancelTransfer'), 'cancel-transfer', `data-id="${transfer.id}"`, 'button ghost small')}</div>` : ''}
    ${transfer.status === 'completed' && !own ? `<p class="download-note">${t('downloadNote')}</p>${transfer.files.map(file => `<div class="download-row"><bdi>${escape(file.relativePath)}</bdi><a class="button outline small" href="${transport.downloadUrl(transfer.id, file.id)}" download="${escape(file.name)}" aria-label="${t('download')}: ${escape(file.name)}">${icon('receive')}${t('download')}</a></div>`).join('')}` : ''}
    ${transfer.status === 'completed' && own ? `<p class="download-note">${icon('shield')}${t('verified')}</p>` : ''}</article>`;
}
function receivePage() {
  const transfers = (snapshot?.transfers || []).filter(x => x.receiver === myId() && !['cancelled', 'declined', 'expired'].includes(x.status)).reverse();
  return `<header class="page-heading"><h1>${t('receivePageTitle')}</h1><p>${t('receivePageSub')}</p></header><div class="receive-layout"><section aria-label="${t('incoming')}">${transfers.length ? transfers.map(x => transferCard(x)).join('') : `<div class="empty-state">${icon('receive')}<h2>${t('noIncoming')}</h2><p>${t('noIncomingSub')}</p></div>`}</section>${receivePanel()}</div>`;
}
function historyPage(filter) {
  const transfers = (snapshot?.transfers || []).filter(x => filter === 'outgoing' ? x.sender === myId() : filter === 'incomingFilter' ? x.receiver === myId() : true).reverse();
  return `<header class="page-heading"><h1>${t('historyTitle')}</h1><p>${t('historySub')}</p></header><nav class="filters" aria-label="${t('history')}">${['all', 'outgoing', 'incomingFilter'].map(key => `<a href="#history?filter=${key}" aria-current="${filter === key}">${t(key)}</a>`).join('')}</nav>${transfers.length ? transfers.map(x => transferCard(x)).join('') : `<div class="empty-state">${icon('history')}<h2>${t('noMatches')}</h2></div>`}`;
}
function selectControl(id, label, options, value) {
  return `<div class="setting"><label for="${id}">${label}</label><select id="${id}" name="${id}">${options.map(([key, label]) => `<option value="${key}" ${String(value) === String(key) ? 'selected' : ''}>${label}</option>`).join('')}</select></div>`;
}
function settingsPage() {
  return `<header class="page-heading"><h1>${t('settingsTitle')}</h1><p>${t('settingsSub')}</p></header><div class="settings-layout"><section class="panel"><h2>${t('appearance')}</h2>
    ${selectControl('theme', t('theme'), ['light', 'dark', 'system'].map(key => [key, t(key)]), theme)}
    ${selectControl('language', t('language'), [['ar', 'العربية'], ['en', 'English']], lang)}
    ${selectControl('text-size', t('textSize'), [[100, t('normal')], [125, t('large') + ' 125%'], [150, t('extraLarge') + ' 150%'], [200, '200%']], textSize)}</section>
    <section class="panel"><h2>${t('identity')}</h2><form id="name-form"><div class="field"><label for="device-name">${t('deviceName')}</label><input id="device-name" name="deviceName" type="text" maxlength="80" required autocomplete="off" dir="auto" value="${escape(nameDraft ?? snapshot?.me.name ?? '')}" aria-describedby="name-hint"><small id="name-hint">${t('nameHint')}</small>${button(t('save'), 'save-name', !snapshot || disconnected ? 'disabled' : '', 'button primary')}</div></form></section>
    <section class="panel"><h2>${t('storage')}</h2><p class="muted small-text">${t('storageText')}</p></section></div>`;
}
function helpPage() {
  return `<header class="page-heading"><h1>${t('helpTitle')}</h1><p>${t('helpSub')}</p></header><ol class="help-list">${[1, 2, 3].map(num => `<li><div><h2>${t('help' + num)}</h2><p>${t('help' + num + 'text')}</p></div></li>`).join('')}</ol><section class="panel help-section"><h2>${t('whatWorks')}</h2><p>${t('limitation')}</p>${button(icon('copy') + t('copyAddress'), 'copy', '', 'button outline')}</section>`;
}
function render() {
  appearance();
  if (networkSurface && (joinRequired || snapshot?.me.approved === false)) {
    $('app').innerHTML = joinPage({ t, escape, icon, button, invitation, snapshot, name: joinName, busy: networkBusy, error: errorMessage });
    return;
  }
  const { page, filter } = route();
  const active = document.activeElement;
  const focusId = active?.id;
  const focusData = active?.dataset.action ? { ...active.dataset } : null;
  const selection = active?.selectionStart;
  const scrolls = [...document.querySelectorAll('[data-scroll]')].map(el => [el.dataset.scroll, el.scrollTop]);
  const pages = { send: sendPage, receive: receivePage, history: () => historyPage(filter), settings: settingsPage, help: helpPage,
    connect: () => connectionPage({ snapshot, t, escape, icon, button, address: networkAddress, busy: networkBusy || snapshot?.network?.changing, error: errorMessage }) };
  $('app').innerHTML = `<div class="shell"><aside class="sidebar"><a class="brand" href="#send" aria-label="HiSend"><img src="/logo.svg" width="43" height="43" alt=""><span><b dir="ltr" translate="no">HiSend</b><small>${t('tagline')}</small></span></a>
    <nav class="nav" aria-label="${lang === 'ar' ? 'التنقل الرئيسي' : 'Main navigation'}">${['send', 'receive', 'history', 'settings'].map(key => `<a href="#${key}" ${key === page ? 'aria-current="page"' : ''}>${icon(key)}<span>${t(key)}</span>${key === 'receive' && incoming().length ? `<span class="badge">${n(incoming().length)}</span>` : ''}</a>`).join('')}</nav>
    <div class="sidebar-bottom"><a class="sidebar-help" href="#help">${icon('help')}${t('help')}</a><div class="local-label">${icon('monitor')}<span>${t(networkSurface ? 'encryptedCompanion' : 'localVersion')}<br>${t(snapshot?.network?.enabled ? 'networkEnabled' : networkSurface ? 'networkFooter' : 'localShort')}</span></div></div></aside>
    <div class="workspace"><header class="topbar"><div class="connection">${icon(networkSurface ? 'lock' : 'wifi')}<span>${t(disconnected ? 'disconnected' : snapshot ? networkSurface ? 'networkConnection' : 'connection' : 'connecting')}</span></div><div class="top-actions">${!networkSurface && snapshot ? `<a class="button ghost link-phone" href="#connect">${icon('devices')}${t('linkPhone')}</a>` : ''}${button(lang === 'ar' ? 'English' : 'العربية', 'language', 'aria-label="' + (lang === 'ar' ? 'Switch to English' : 'التبديل إلى العربية') + '"', 'button ghost')}<a class="icon-button" href="#help" aria-label="${t('help')}">${icon('help')}</a><span class="profile-icon" aria-label="${t('browserDevice')}">${icon('monitor')}</span></div></header>
    ${disconnected ? `<div class="banner" role="alert">${t('disconnected')}${button(t('retry'), 'refresh', '', 'button small outline')}</div>` : ''}
    <main id="main" tabindex="-1">${pages[page]()}<footer class="footer-note">${icon('info')}${t('networkFooter')}</footer></main></div></div>`;
  if (focusId) $(focusId)?.focus({ preventScroll: true });
  else if (focusData) {
    const element = [...document.querySelectorAll('[data-action]')].find(el => Object.keys(focusData).every(key => el.dataset[key] === focusData[key]));
    element?.focus({ preventScroll: true });
  }
  if (focusId && typeof selection === 'number' && $(focusId)?.setSelectionRange) $(focusId).setSelectionRange(selection, selection);
  for (const [key, scroll] of scrolls) [...document.querySelectorAll('[data-scroll]')].find(el => el.dataset.scroll === key)?.scrollTo(0, scroll);
}
function updateTransfer(transfer) {
  if (!snapshot) return;
  const index = snapshot.transfers.findIndex(x => x.id === transfer.id);
  if (index < 0) snapshot.transfers.push(transfer);
  else if (snapshot.transfers[index].revision <= transfer.revision) snapshot.transfers[index] = transfer;
  if (terminal.has(transfer.status)) { sources.delete(transfer.id); failed.delete(transfer.id); }
}
function applyState(next) {
  if (snapshot && snapshot.me.id !== next.me.id) { sources.clear(); failed.clear(); }
  // Poll responses may arrive after a newer chunk/action response. Never roll progress back.
  if (snapshot) next.transfers = next.transfers.map(transfer => {
    const current = snapshot.transfers.find(item => item.id === transfer.id);
    return current && current.revision > transfer.revision ? current : transfer;
  });
  for (const transfer of next.transfers) {
    const previous = announced.get(transfer.id);
    if (previous !== transfer.status) {
      if (previous || (transfer.status === 'pending' && transfer.receiver === next.me.id)) {
        $('announcer').textContent = `${t(transfer.status)}: ${transfer.senderName} · ${transfer.receiverName}`;
      }
      announced.set(transfer.id, transfer.status);
    }
    if (terminal.has(transfer.status)) { sources.delete(transfer.id); failed.delete(transfer.id); }
  }
  snapshot = next;
  joinRequired = false;
  if (next.network && !next.network.addresses.some(entry => entry.address === networkAddress)) networkAddress = next.network.addresses[0]?.address || '';
  if (!next.peers.some(peer => peer.id === receiver)) receiver = '';
  disconnected = false;
  const signature = JSON.stringify(next);
  if (signature !== lastSignature) { lastSignature = signature; render(); }
  for (const transfer of next.transfers) if (transfer.sender === myId() && transfer.status === 'uploading' && sources.has(transfer.id) && !failed.has(transfer.id)) void pump(transfer.id);
}
async function refresh() {
  if (polling) return;
  if (networkSurface && joinRequired) return;
  polling = true;
  try {
    if (!snapshot) applyState(await transport.connect(prefs.name || 'HiSend'));
    else applyState(await transport.state());
  }
  catch (error) {
    if (error.status === 401) {
      try { applyState(await transport.connect(snapshot?.me.name || 'HiSend')); return; }
      catch (joinError) {
        if (networkSurface && ['invitation_required', 'join_rate_limit'].includes(joinError.code)) {
          snapshot = null; joinRequired = true; invitation = null; sources.clear(); errorMessage = t(joinError.code); render(); return;
        }
      }
    }
    if (!disconnected) { disconnected = true; lastSignature = ''; render(); }
  }
  finally { polling = false; }
}
async function pump(id) {
  if (running.has(id)) return;
  running.add(id);
  try {
    let transfer = snapshot.transfers.find(x => x.id === id);
    const files = sources.get(id);
    if (!files) { failed.add(id); render(); return; }
    let previousBytes = transfer.files.reduce((sum, file) => sum + file.offset, 0), previousTime = performance.now();
    for (let index = 0; index < transfer.files.length; index++) {
      while (transfer.files[index].offset < transfer.files[index].size) {
        // Check the latest server state between chunks, so pause/cancel never waits for a whole file.
        const current = snapshot.transfers.find(x => x.id === id);
        if (!current || current.status !== 'uploading') return;
        transfer = current;
        const file = transfer.files[index], blob = files[index].file;
        const bytes = await blob.slice(file.offset, file.offset + snapshot.chunkBytes).arrayBuffer();
        transfer = await transport.chunk(id, file.id, file.offset, bytes);
        updateTransfer(transfer);
        const now = performance.now(), totalBytes = transfer.files.reduce((sum, f) => sum + f.offset, 0);
        const rate = (totalBytes - previousBytes) / ((now - previousTime) / 1000);
        metrics.set(id, { rate: rate * .4 + (metrics.get(id)?.rate || rate) * .6 });
        previousTime = now; previousBytes = totalBytes;
        render();
        if (terminal.has(transfer.status) || transfer.status === 'paused') return;
      }
    }
  } catch (error) {
    const current = snapshot?.transfers.find(x => x.id === id);
    if (current && !terminal.has(current.status)) {
      // A response lost after the server committed a chunk is reconciled by state() on retry.
      try { applyState(await transport.state()); } catch { /* Offline retry remains visible. */ }
      const latest = snapshot?.transfers.find(x => x.id === id);
      if (latest && !terminal.has(latest.status) && latest.status !== 'paused') {
        failed.add(id);
        try { updateTransfer(await transport.action(id, 'pause')); } catch { /* Keep retry available. */ }
        toast(t('uploadError'));
      }
    }
    render();
  } finally { running.delete(id); }
}
function addFiles(files) {
  if (!files.length) return toast(t('emptyFolder'));
  const combined = [...selected], paths = new Set(combined.map(file => file.path));
  for (const file of files) {
    const relativePath = file.webkitRelativePath || file.name;
    if (paths.has(relativePath)) continue;
    combined.push({ key: crypto.randomUUID(), file, name: file.name, path: relativePath, size: file.size }); paths.add(relativePath);
  }
  if (combined.length > 500) return toast(t('tooMany'));
  selected = combined; errorMessage = ''; render(); toast(t('selectedNotice'));
}
function openText() {
  $('text-dialog').innerHTML = `<form id="text-form"><div class="dialog-heading"><h2 id="text-title">${t('textTitle')}</h2>${button(icon('close'), 'close-text', `aria-label="${t('close')}"`, 'icon-button')}</div><div class="field"><label for="share-text">${t('textLabel')}</label><textarea id="share-text" name="text" placeholder="${t('textPlaceholder')}" maxlength="200000" required dir="auto"></textarea><small>${t('textNote')}</small></div><div class="dialog-actions">${button(t('cancel'), 'close-text', '', 'button outline')}<button class="button primary" type="submit">${t('addText')}</button></div></form>`;
  $('text-dialog').showModal(); $('share-text').focus();
}
async function action(buttonElement) {
  const actionName = buttonElement.dataset.action;
  if (actionName === 'browse' || actionName === 'folder') return $(actionName === 'browse' ? 'file-picker' : 'folder-picker').click();
  if (actionName === 'text') return openText();
  if (actionName === 'close-text') return $('text-dialog').close();
  if (actionName === 'language') { lang = lang === 'ar' ? 'en' : 'ar'; savePreferences(); render(); return; }
  if (actionName === 'remove') { selected = selected.filter(f => f.key !== buttonElement.dataset.key); render(); return; }
  if (actionName === 'clear') { selected = []; render(); return; }
  if (actionName === 'select-device') { receiver = buttonElement.dataset.id; errorMessage = ''; render(); return; }
  if (actionName === 'refresh') {
    if (networkSurface && joinRequired) { joinRequired = false; await refresh(); if (!snapshot) joinRequired = true; render(); return; }
    return refresh();
  }
  if (actionName === 'copy-invitation') {
    const url = snapshot?.network?.invitation?.url;
    if (url) try { await navigator.clipboard.writeText(url); toast(t('copied')); }
    catch { $('invitation-link')?.select(); }
    return;
  }
  if (['network-start', 'network-invite', 'confirm-network-stop', 'approve-device', 'reject-device', 'confirm-revoke'].includes(actionName)) {
    if (networkBusy) return;
    const deviceId = actionName === 'confirm-revoke' ? revokeId : buttonElement.dataset.id;
    if (actionName.startsWith('confirm-')) $('cancel-dialog').close();
    networkBusy = true; errorMessage = ''; render();
    try {
      const next = actionName === 'network-start' ? await transport.network('start', { address: networkAddress })
        : actionName === 'network-invite' ? await transport.network('invite')
        : actionName === 'confirm-network-stop' ? await transport.network('stop')
        : await transport.deviceApproval(deviceId, actionName === 'approve-device' ? 'approve' : 'revoke');
      applyState(next);
    } finally { networkBusy = false; render(); }
    return;
  }
  if (actionName === 'network-stop' || actionName === 'revoke-device') {
    revokeId = buttonElement.dataset.id;
    $('cancel-dialog').innerHTML = `<h2 id="cancel-title">${t(actionName === 'network-stop' ? 'confirmNetworkStop' : 'confirmRevoke')}</h2><div class="dialog-actions">${button(t('cancel'), 'close-cancel', '', 'button outline')}${button(t(actionName === 'network-stop' ? 'stopNetwork' : 'revokeDevice'), actionName === 'network-stop' ? 'confirm-network-stop' : 'confirm-revoke', '', 'button danger')}</div>`;
    $('cancel-dialog').showModal(); return;
  }
  if (actionName === 'copy') {
    try { await navigator.clipboard.writeText(location.origin); toast(t('copied')); } catch { toast(location.origin); }
    return;
  }
  if (actionName === 'save-name') return saveName();
  if (actionName === 'cancel-transfer') {
    cancelId = buttonElement.dataset.id;
    $('cancel-dialog').innerHTML = `<h2 id="cancel-title">${t('confirmCancel')}</h2><div class="dialog-actions">${button(t('cancel'), 'close-cancel', '', 'button outline')}${button(t('cancelTransfer'), 'confirm-cancel', '', 'button danger')}</div>`;
    $('cancel-dialog').showModal(); return;
  }
  if (actionName === 'close-cancel') return $('cancel-dialog').close();
  if (actionName === 'confirm-cancel') { $('cancel-dialog').close(); updateTransfer(await transport.action(cancelId, 'cancel')); render(); return; }
  if (actionName === 'offer') {
    if (busy || !selected.length || !receiver) return;
    busy = true; errorMessage = ''; render();
    try {
      const transfer = await transport.offer(receiver, selected.map(file => ({ name: file.name, relativePath: file.path, size: file.size })));
      sources.set(transfer.id, [...selected]); updateTransfer(transfer); selected = [];
      location.hash = 'history';
    } finally { busy = false; render(); }
    return;
  }
  if (actionName === 'transfer-action') {
    const id = buttonElement.dataset.id, verb = buttonElement.dataset.verb;
    buttonElement.disabled = true;
    try {
      if (verb === 'resume') {
        if (!sources.has(id)) { failed.add(id); toast(t('missingSource')); return; }
        applyState(await transport.state());
        const current = snapshot.transfers.find(x => x.id === id);
        if (current.status === 'paused') updateTransfer(await transport.action(id, 'resume'));
        failed.delete(id); void pump(id);
      } else updateTransfer(await transport.action(id, verb));
    } finally { render(); }
  }
}
async function saveName() {
  const input = $('device-name');
  if (!$('name-form').reportValidity()) return;
  applyState(await transport.device({ name: input.value })); nameDraft = null; savePreferences(); render(); toast(t('saved'));
}
document.addEventListener('click', event => {
  if (event.target.closest('.skip-link')) { event.preventDefault(); $('main').focus(); return; }
  const element = event.target.closest('[data-action]');
  if (element && !element.disabled) void action(element).catch(showError);
});
document.addEventListener('change', async event => {
  const input = event.target;
  if (input.id === 'file-picker' || input.id === 'folder-picker') { addFiles([...input.files]); input.value = ''; return; }
  if (input.id === 'theme') theme = input.value;
  if (input.id === 'language') lang = input.value;
  if (input.id === 'text-size') textSize = Number(input.value);
  if (input.id === 'network-address') networkAddress = input.value;
  if (['theme', 'language', 'text-size'].includes(input.id)) { savePreferences(); render(); }
  if (input.id === 'receive-toggle') {
    input.disabled = true;
    try { applyState(await transport.device({ receiving: input.checked })); } catch (error) { showError(error); }
    finally { render(); }
  }
});
document.addEventListener('input', event => {
  if (event.target.id === 'device-name') nameDraft = event.target.value;
  if (event.target.id === 'join-name') joinName = event.target.value;
});
document.addEventListener('submit', event => {
  if (event.target.id === 'join-form') {
    event.preventDefault();
    if (networkBusy) return;
    networkBusy = true; errorMessage = ''; render();
    void transport.connect(joinName, invitation).then(next => { invitation = null; applyState(next); })
      .catch(showError).finally(() => { networkBusy = false; render(); });
  }
  if (event.target.id === 'name-form') { event.preventDefault(); void saveName().catch(showError); }
  if (event.target.id === 'text-form') {
    event.preventDefault(); const value = $('share-text').value;
    if (!value.trim()) return;
    const suffix = selected.filter(file => /^HiSend-text/.test(file.name)).length;
    addFiles([new File([value], `HiSend-text${suffix ? '-' + suffix : ''}.txt`, { type: 'text/plain;charset=utf-8' })]);
    $('text-dialog').close();
  }
});
let dragDepth = 0;
document.addEventListener('dragenter', event => {
  if ([...event.dataTransfer.types].includes('Files')) { event.preventDefault(); dragDepth++; $('dropzone')?.classList.add('dragging'); }
});
document.addEventListener('dragover', event => { if ([...event.dataTransfer.types].includes('Files')) event.preventDefault(); });
document.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; $('dropzone')?.classList.remove('dragging'); } });
document.addEventListener('drop', event => {
  event.preventDefault(); dragDepth = 0; $('dropzone')?.classList.remove('dragging');
  if (route().page !== 'send') { location.hash = 'send'; }
  addFiles([...event.dataTransfer.files]);
});
window.addEventListener('hashchange', () => { errorMessage = ''; render(); $('main').focus({ preventScroll: true }); window.scrollTo(0, 0); });
window.addEventListener('beforeunload', event => {
  if (sources.size) { event.preventDefault(); event.returnValue = ''; }
});
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { if (theme === 'system') appearance(); });
async function start() {
  render();
  if (!joinRequired) {
    try { applyState(await transport.connect(prefs.name || (lang === 'ar' ? 'نافذة HiSend' : 'HiSend window'))); }
    catch (error) {
      if (networkSurface && error.code === 'invitation_required') joinRequired = true;
      else disconnected = true;
      render();
    }
  }
  setInterval(refresh, 1500);
}
void start();
