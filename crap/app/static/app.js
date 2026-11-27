/* C.R.A.P. — Catalogue of Rooms And Possessions. Front end (no build step). */
'use strict';

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const view = $('#view');
const S = { meta: null, tree: [], ctx: {}, find: { q: '', room: '', tag: '' } };

/* ------------------------------------------------------------------ helpers */
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : (w.endsWith('x') ? 'es' : 's')}`;
const photoUrl = (id, thumb = true) => `api/photos/${id}${thumb ? '?thumb=1' : ''}`;
const bg = (id) => id ? ` style="background-image:url('${photoUrl(id)}')"` : '';

const ICON = {
  box: 'M3 7.5L12 3l9 4.5v9L12 21l-9-4.5zM3 7.5L12 12l9-4.5M12 12v9',
  item: 'M20 12l-8 8-9-9V3h8zM7.5 7.5h.01',
  room: 'M3 11l9-7 9 7v9h-6v-6H9v6H3z',
  spot: 'M4 4h16v6H4zM4 14h16v6H4zM8 7h2M8 17h2',
  camera: 'M4 8h3l2-3h6l2 3h3v11H4zM12 17a4 4 0 1 0 0-8 4 4 0 0 0 0 8z',
  edit: 'M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4',
  plus: 'M12 5v14M5 12h14',
  trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13',
  x: 'M6 6l12 12M18 6L6 18',
  home: 'M3 12h18M12 3v18',
};
const icon = (name, size = 20, sw = 2) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${ICON[name]}"/></svg>`;

async function api(path, opts = {}) {
  const init = { method: opts.method || 'GET', headers: {} };
  if (opts.form) init.body = opts.form;
  else if (opts.body !== undefined) { init.headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(opts.body); }
  const r = await fetch('api/' + path, init);
  if (!r.ok) {
    let msg = `${r.status} ${r.statusText}`;
    try { const j = await r.json(); if (j.detail) msg = typeof j.detail === 'string' ? j.detail : j.detail.map((d) => d.msg).join(', '); } catch (_) { /* ignore */ }
    throw new Error(msg);
  }
  return r.json();
}

let toastTimer;
function toast(msg, bad = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'show' + (bad ? ' bad' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.className = ''; }, bad ? 4500 : 2200);
}
const fail = (e) => toast(e.message || String(e), true);

async function refreshShared() {
  [S.meta, S.tree] = await Promise.all([api('meta'), api('tree')]);
  api('stats').then((s) => {
    $('#foot-info').textContent = `C.R.A.P. v${S.meta.version} · ${plural(s.rooms, 'room')} · ${plural(s.boxes, 'box')} · ${plural(s.items, 'item')}`;
  }).catch(() => {});
}

/* ------------------------------------------------------------------ bits of UI */
function tagsHTML(item, boxTags = []) {
  const own = (item.tags || []).map((t) => `<span class="tag">${esc(t.name)}</span>`);
  const inherited = boxTags.filter((b) => !(item.tags || []).some((t) => t.name.toLowerCase() === b.name.toLowerCase()))
    .map((t) => `<span class="tag box-tag" title="From the box">${esc(t.name)}</span>`);
  const all = own.concat(inherited);
  return all.length ? `<div class="tags">${all.join('')}</div>` : '';
}

function pathHTML(x, { skipRoom = false } = {}) {
  const parts = [];
  if (!skipRoom) parts.push(`<b>${esc(x.room_name)}</b>`);
  if (x.spot_name) parts.push(esc(x.spot_name));
  if (x.box_label) parts.push(esc(x.box_label) + (x.box_name ? ` (${esc(x.box_name)})` : ''));
  return parts.length ? `<span class="path">${parts.join(' › ')}</span>` : '';
}

function itemRow(i, { showPath = false, boxTags = [] } = {}) {
  return `<button type="button" class="row-item" data-action="edit-item" data-id="${i.id}">
    <span class="thumb"${bg(i.thumb)}>${i.thumb ? '' : icon('item', 22)}</span>
    <span class="ri-main">
      <span class="ri-name">${esc(i.name)}</span>
      ${showPath ? pathHTML(i) : ''}
      ${i.notes ? `<span class="ri-notes">${esc(i.notes)}</span>` : ''}
      ${tagsHTML(i, boxTags)}
    </span>
  </button>`;
}

function boxCard(b, { showPath = false } = {}) {
  return `<a class="box" href="#box/${b.id}">
    ${b.matches ? `<span class="box-match">${b.matches} match${b.matches === 1 ? '' : 'es'}</span>` : ''}
    <span class="box-img"${bg(b.thumb)}>${b.thumb ? '' : icon('box', 34, 1.6)}</span>
    <span class="box-body">
      <span class="box-label">${esc(b.label)}</span>
      ${b.name ? `<span class="box-name">${esc(b.name)}</span>` : ''}
      ${showPath ? `<span class="path"><b>${esc(b.room_name)}</b>${b.spot_name ? ' › ' + esc(b.spot_name) : ''}</span>` : ''}
      <span class="counts">${plural(b.item_count, 'item')}</span>
      ${tagsHTML({ tags: b.tags })}
    </span>
  </a>`;
}

function photoStrip(kind, id, photos, { add = true, del = true } = {}) {
  const tiles = photos.map((p) => `<span class="photo" role="button" tabindex="0" data-action="lightbox" data-id="${p.id}"${bg(p.id)}>
      ${del ? `<button type="button" class="del" data-action="del-photo" data-id="${p.id}" aria-label="Delete photo">${icon('x', 14, 2.6)}</button>` : ''}
    </span>`).join('');
  const adder = add ? `<label class="photo-add">${icon('camera', 26)}<span>Add photo</span>
      <input type="file" accept="image/*" multiple data-upload="${kind}" data-id="${id}"></label>` : '';
  return `<div class="photos">${tiles}${adder}</div>`;
}

async function uploadPhotos(kind, id, files) {
  if (!files || !files.length) return;
  const fd = new FormData();
  fd.append('kind', kind);
  fd.append('entity_id', id);
  for (const f of files) fd.append('files', f);
  toast(`Uploading ${plural(files.length, 'photo')}…`);
  await api('photos', { method: 'POST', form: fd });
}

/* ------------------------------------------------------------------ views */
async function renderRooms() {
  S.ctx = {};
  const rooms = await api('rooms');
  const haBtn = S.meta.ha ? `<button type="button" class="btn btn-sm" data-action="import-ha">Import HA areas</button>` : '';
  if (!rooms.length) {
    view.innerHTML = `<div class="empty">
      ${icon('room', 40, 1.6)}
      <div><strong>No rooms yet.</strong><br>Start with the loft, the garage or wherever the crap lives.</div>
      <div class="row">${S.meta.ha ? '<button type="button" class="btn btn-primary" data-action="import-ha">Import rooms from Home Assistant</button>' : ''}
      <button type="button" class="btn ${S.meta.ha ? '' : 'btn-primary'}" data-action="new-room">+ Add a room</button></div>
    </div>`;
    return;
  }
  view.innerHTML = `<div class="stack">
    <div class="section-head"><h2 class="section">Rooms</h2>
      <div class="row">${haBtn}<button type="button" class="btn btn-sm" data-action="new-room">+ Room</button></div></div>
    <div class="grid">${rooms.map((r) => `<a class="card" href="#room/${r.id}">
      <span class="card-img"${bg(r.thumb)}>${r.thumb ? '' : icon('room', 40, 1.4)}</span>
      <span class="card-body">
        <span class="room-name">${esc(r.name)}</span>
        <span class="counts">${plural(r.box_count, 'box')} · ${plural(r.item_count, 'item')}</span>
        ${r.ha_area_id ? '<span class="row"><span class="ha-badge">HA AREA</span></span>' : ''}
      </span></a>`).join('')}
    </div></div>`;
}

async function renderRoom(id) {
  const r = await api(`rooms/${id}`);
  S.ctx = { room_id: r.id };
  const looseBoxes = r.boxes.length ? `<div class="boxes">${r.boxes.map((b) => boxCard(b)).join('')}</div>` : '';
  const looseItems = r.items.length ? `<div class="items">${r.items.map((i) => itemRow(i)).join('')}</div>` : '';
  const spotHTML = r.spots.map((s) => `<section class="spot" aria-label="${esc(s.name)}">
      <div class="spot-head">
        <span class="spot-name">${icon('spot', 20)}${esc(s.name)}</span>
        <div class="row">
          <button type="button" class="btn btn-sm" data-action="new-box" data-spot="${s.id}">+ Box</button>
          <button type="button" class="icon-btn" data-action="edit-spot" data-id="${s.id}" aria-label="Edit ${esc(s.name)}">${icon('edit', 18)}</button>
        </div>
      </div>
      ${s.notes ? `<p class="notes">${esc(s.notes)}</p>` : ''}
      ${s.boxes.length ? `<div class="boxes">${s.boxes.map((b) => boxCard(b)).join('')}</div>` : ''}
      ${s.items.length ? `<div><h3 class="sub">Loose here</h3><div class="items">${s.items.map((i) => itemRow(i)).join('')}</div></div>` : ''}
      ${!s.boxes.length && !s.items.length ? '<span class="muted">Empty. Add a box or an item.</span>' : ''}
    </section>`).join('');
  view.innerHTML = `<div class="stack">
    <nav class="crumbs" aria-label="Breadcrumb"><a href="#rooms">Rooms</a><span class="sep">›</span><span>${esc(r.name)}</span></nav>
    <div class="hero">
      <div class="section-head">
        <div class="hero-title"><h2 class="section" style="font-size:40px">${esc(r.name)}</h2>
          <span class="counts">${plural(r.item_count, 'item')}</span>${r.ha_area_id ? '<span class="ha-badge">HA AREA</span>' : ''}</div>
        <div class="row">
          <button type="button" class="btn btn-sm" data-action="new-spot">+ Spot</button>
          <button type="button" class="btn btn-sm" data-action="new-box">+ Box</button>
          <button type="button" class="icon-btn" data-action="edit-room" data-id="${r.id}" aria-label="Edit room">${icon('edit', 18)}</button>
        </div>
      </div>
      ${r.notes ? `<p class="notes">${esc(r.notes)}</p>` : ''}
      ${photoStrip('room', r.id, r.photos)}
    </div>
    ${spotHTML}
    ${looseBoxes || looseItems ? `<section class="spot"><div class="spot-head"><span class="spot-name muted">Not in a spot</span></div>${looseBoxes}${looseItems}</section>` : ''}
    ${!r.spots.length && !looseBoxes && !looseItems ? `<div class="empty"><div><strong>Nothing in ${esc(r.name)} yet.</strong><br>
      Add spots (shelves, eaves, cupboards), then boxes, or just add items straight into the room.</div>
      <div class="row"><button type="button" class="btn btn-primary" data-action="new-spot">+ Add a spot</button>
      <button type="button" class="btn" data-action="add-item">+ Add an item</button></div></div>` : ''}
  </div>`;
}

async function renderBox(id) {
  const b = await api(`boxes/${id}`);
  S.ctx = { room_id: b.room_id, spot_id: b.spot_id, box_id: b.id };
  view.innerHTML = `<div class="stack">
    <nav class="crumbs" aria-label="Breadcrumb"><a href="#rooms">Rooms</a><span class="sep">›</span>
      <a href="#room/${b.room_id}">${esc(b.room_name)}</a>${b.spot_name ? `<span class="sep">›</span><span>${esc(b.spot_name)}</span>` : ''}
      <span class="sep">›</span><span>${esc(b.label)}</span></nav>
    <div class="hero">
      <div class="section-head">
        <div class="hero-title"><span class="box-label">${esc(b.label)}</span>${b.name ? `<span class="hero-name">${esc(b.name)}</span>` : ''}</div>
        <div class="row">
          <button type="button" class="btn btn-sm" data-action="edit-box" data-id="${b.id}">${icon('edit', 16)} Edit / move</button>
        </div>
      </div>
      ${tagsHTML({ tags: b.tags })}
      ${b.notes ? `<p class="notes">${esc(b.notes)}</p>` : ''}
      ${photoStrip('box', b.id, b.photos)}
    </div>
    <section class="panel">
      <div class="section-head"><h3 class="sub">${plural(b.items.length, 'item')} inside</h3>
        <button type="button" class="btn btn-sm btn-primary" data-action="add-item">+ Add item</button></div>
      ${b.items.length ? `<div class="items">${b.items.map((i) => itemRow(i, { boxTags: b.tags })).join('')}</div>`
        : '<span class="muted">Empty box. Add what\'s in it, or just take a photo of the contents.</span>'}
    </section>
  </div>`;
}

async function renderFind(params) {
  S.ctx = {};
  S.find = { q: params.get('q') || '', room: params.get('room') || '', tag: params.get('tag') || '' };
  if (document.activeElement !== $('#q')) $('#q').value = S.find.q;
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(S.find)) if (v) qs.set(k, v);
  const res = await api('search?' + qs);
  const filtered = S.find.q || S.find.room || S.find.tag;
  const chip = (key, val, label) => `<button type="button" class="chip ${S.find[key] === String(val) ? 'on' : ''}" data-action="find-filter" data-key="${key}" data-val="${esc(val)}">${esc(label)}</button>`;
  const title = S.find.q ? `“${esc(S.find.q)}”` : S.find.tag ? `Tagged ${esc(S.find.tag)}` : filtered ? 'Filtered' : 'Recently added';
  view.innerHTML = `<div class="stack">
    <div class="section-head"><h2 class="section">${title}</h2>
      <span class="counts">${plural(res.items.length, 'item')}${filtered ? ' · ' + plural(res.boxes.length, 'box') : ''}</span></div>
    <div class="chips" aria-label="Room filter">${chip('room', '', 'All rooms')}${S.tree.map((r) => chip('room', r.id, r.name)).join('')}</div>
    ${S.meta.tags.length ? `<div class="chips" aria-label="Tag filter">${chip('tag', '', 'Any tag')}${S.meta.tags.map((t) => chip('tag', t.name, '# ' + t.name)).join('')}</div>` : ''}
    ${filtered && res.boxes.length ? `<section class="stack"><h3 class="sub">Boxes${S.find.q ? ' — where it probably goes' : ''}</h3>
      <div class="boxes">${res.boxes.slice(0, 12).map((b) => boxCard(b, { showPath: true })).join('')}</div></section>` : ''}
    <section class="panel"><h3 class="sub">Items</h3>
      ${res.items.length ? `<div class="items">${res.items.map((i) => itemRow(i, { showPath: true })).join('')}</div>`
        : `<span class="muted">${filtered ? 'Nothing matches. Check the spelling, or try a broader word.' : 'Nothing catalogued yet.'}</span>`}
    </section>
  </div>`;
}

async function renderTags() {
  S.ctx = {};
  const tags = await api('tags');
  view.innerHTML = `<div class="stack">
    <div class="section-head"><h2 class="section">Tags</h2><button type="button" class="btn btn-sm" data-action="new-tag">+ Tag</button></div>
    <p class="muted" style="margin:0">Tags group things across boxes and rooms, like <em>Christmas</em>, <em>baby clothes</em> or <em>camping</em>. A tag on a box counts for everything in it.</p>
    ${tags.length ? `<section class="panel"><div class="items">${tags.map((t) => `<div class="row-item" style="cursor:default">
        <a href="#find?tag=${encodeURIComponent(t.name)}" class="ri-main" style="text-decoration:none;color:inherit">
          <span class="ri-name"># ${esc(t.name)}</span>
          <span class="counts">${plural(t.item_count, 'item')} · ${plural(t.box_count, 'box')}</span></a>
        <button type="button" class="icon-btn" data-action="edit-tag" data-id="${t.id}" data-name="${esc(t.name)}" aria-label="Edit tag ${esc(t.name)}">${icon('edit', 18)}</button>
      </div>`).join('')}</div></section>` : '<div class="empty">No tags yet. Add them when you add items or boxes.</div>'}
  </div>`;
}

/* ------------------------------------------------------------------ router */
async function route() {
  const h = location.hash.slice(1) || 'rooms';
  const [path, qs] = h.split('?');
  const [name, id] = path.split('/');
  const tab = { room: 'rooms', box: 'rooms' }[name] || name;
  $$('.tabs a').forEach((a) => a.classList.toggle('active', a.dataset.tab === tab));
  try {
    if (!S.meta) await refreshShared();
    if (name === 'room') await renderRoom(+id);
    else if (name === 'box') await renderBox(+id);
    else if (name === 'find') await renderFind(new URLSearchParams(qs || ''));
    else if (name === 'tags') await renderTags();
    else await renderRooms();
  } catch (e) {
    view.innerHTML = `<div class="empty"><strong>Couldn't load that.</strong><span>${esc(e.message)}</span><a class="btn" href="#rooms">Back to rooms</a></div>`;
  }
}
async function rerender() { await refreshShared(); await route(); }
window.addEventListener('hashchange', () => { route(); window.scrollTo(0, 0); });

/* search box: typing anywhere jumps to Find */
let searchTimer;
$('#q').addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    const qs = new URLSearchParams();
    const q = $('#q').value.trim();
    if (q) qs.set('q', q);
    if (location.hash.startsWith('#find')) {
      if (S.find.room) qs.set('room', S.find.room);
      if (S.find.tag) qs.set('tag', S.find.tag);
      history.replaceState(null, '', '#find' + (qs.toString() ? '?' + qs : ''));
      route();
    } else {
      location.hash = '#find' + (qs.toString() ? '?' + qs : '');
    }
  }, 250);
});
$('#searchbar').addEventListener('submit', (e) => { e.preventDefault(); $('#q').blur(); });

/* ------------------------------------------------------------------ modal plumbing */
const modal = $('#modal');
let modalHandlers = {};
function openModal(title, body, foot, handlers) {
  $('#modal-title').textContent = title;
  $('#modal-body').innerHTML = body;
  $('#modal-foot').innerHTML = foot;
  modalHandlers = handlers || {};
  if (!modal.open) modal.showModal();
  const first = $('#modal-body [autofocus]');
  if (first && window.matchMedia('(pointer: fine)').matches) first.focus();
}
function closeModal() { if (modal.open) modal.close(); }
$('#modal-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const which = e.submitter?.dataset.act || 'submit';
  const fn = modalHandlers[which] || modalHandlers.submit;
  if (!fn) return closeModal();
  const btns = $$('#modal-foot button');
  btns.forEach((b) => { b.disabled = true; });
  try { await fn(); } catch (err) { fail(err); } finally { btns.forEach((b) => { b.disabled = false; }); }
});
modal.addEventListener('click', (e) => {
  const act = e.target.closest('[data-act]');
  if (act && act.type === 'button' && modalHandlers[act.dataset.act]) modalHandlers[act.dataset.act](act);
});
/* two-tap delete: works in the HA app's webview where confirm() can be unreliable */
function armDelete(btn, run) {
  if (btn.dataset.armed) { run(); return; }
  btn.dataset.armed = '1';
  const old = btn.innerHTML;
  btn.innerHTML = 'Tap again to delete';
  setTimeout(() => { if (btn.isConnected) { btn.innerHTML = old; delete btn.dataset.armed; } }, 3500);
}
const delBtn = '<button type="button" class="btn btn-danger" data-act="delete">Delete</button><span class="spacer"></span>';
const field = (label, inner) => `<label class="field"><span>${label}</span>${inner}</label>`;
const val = (id) => $('#' + id).value.trim();

/* location picker: room → spot → box */
function locPicker(loc, { withBox = true } = {}) {
  return `<div class="loc-grid">
    ${field('Room', '<select id="loc-room"></select>')}
    ${field('Spot', '<select id="loc-spot"></select>')}
    ${withBox ? field('Box', '<select id="loc-box"></select>') : ''}
  </div>`;
}
function wireLocPicker(loc, { withBox = true } = {}) {
  const rSel = $('#loc-room'), sSel = $('#loc-spot'), bSel = withBox ? $('#loc-box') : null;
  rSel.innerHTML = S.tree.map((r) => `<option value="${r.id}">${esc(r.name)}</option>`).join('');
  if (loc.room_id) rSel.value = loc.room_id;
  const room = () => S.tree.find((r) => r.id === +rSel.value) || { spots: [], boxes: [] };
  const fillSpots = (spotId) => {
    sSel.innerHTML = '<option value="">— Loose in the room —</option>' + room().spots.map((s) => `<option value="${s.id}">${esc(s.name)}</option>`).join('');
    sSel.value = spotId || '';
  };
  const fillBoxes = (boxId) => {
    if (!bSel) return;
    const spot = +sSel.value || null;
    const boxes = room().boxes.filter((b) => !spot || b.spot_id === spot);
    bSel.innerHTML = '<option value="">— Not in a box —</option>' + boxes.map((b) => `<option value="${b.id}">${esc(b.label)}${b.name ? ' · ' + esc(b.name) : ''}</option>`).join('');
    bSel.value = boxes.some((b) => b.id === boxId) ? boxId : '';
  };
  fillSpots(loc.spot_id);
  fillBoxes(loc.box_id);
  rSel.addEventListener('change', () => { fillSpots(); fillBoxes(); });
  sSel.addEventListener('change', () => fillBoxes(+bSel?.value || null));
  bSel?.addEventListener('change', () => {
    const b = room().boxes.find((x) => x.id === +bSel.value);
    if (b && b.spot_id && +sSel.value !== b.spot_id) { sSel.value = b.spot_id; fillBoxes(b.id); }
  });
  return () => ({ room_id: +rSel.value || null, spot_id: +sSel.value || null, box_id: bSel ? (+bSel.value || null) : null });
}

/* tag input with suggestions */
function tagField() {
  return field('Tags', `<div class="tag-input" id="tag-input"><input id="tag-text" placeholder="Type a tag, press Enter" enterkeyhint="done" autocomplete="off"></div>`)
    + '<div class="suggest" id="tag-suggest"></div>';
}
function wireTagField(initial) {
  let tags = (initial || []).map((t) => t.name || t);
  const box = $('#tag-input'), input = $('#tag-text'), sug = $('#tag-suggest');
  const draw = () => {
    $$('.tag', box).forEach((n) => n.remove());
    input.insertAdjacentHTML('beforebegin', tags.map((t, i) => `<span class="tag">${esc(t)}<button type="button" data-i="${i}" aria-label="Remove ${esc(t)}">×</button></span>`).join(''));
    const typed = input.value.trim().toLowerCase();
    const options = S.meta.tags.map((t) => t.name).filter((n) => !tags.some((x) => x.toLowerCase() === n.toLowerCase()) && (!typed || n.toLowerCase().includes(typed))).slice(0, 10);
    sug.innerHTML = options.map((n) => `<button type="button" data-tag="${esc(n)}">+ ${esc(n)}</button>`).join('');
  };
  const add = (t) => { t = t.trim().replace(/,$/, ''); if (t && !tags.some((x) => x.toLowerCase() === t.toLowerCase())) tags.push(t); input.value = ''; draw(); };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); add(input.value); }
    else if (e.key === 'Backspace' && !input.value && tags.length) { tags.pop(); draw(); }
  });
  input.addEventListener('input', () => { if (input.value.includes(',')) add(input.value); else draw(); });
  box.addEventListener('click', (e) => { const b = e.target.closest('button[data-i]'); if (b) { tags.splice(+b.dataset.i, 1); draw(); } else input.focus(); });
  sug.addEventListener('click', (e) => { const b = e.target.closest('button[data-tag]'); if (b) add(b.dataset.tag); });
  draw();
  return () => { if (input.value.trim()) add(input.value); return tags; };
}

/* pending photos inside a modal (uploaded after save) */
function pendingPhotos() {
  return field('Photos', `<div class="photos" id="pending-photos"></div>`);
}
function wirePendingPhotos(existing) {
  const strip = $('#pending-photos');
  let files = [];
  const draw = () => {
    strip.innerHTML = existing.map((p) => `<span class="photo" data-action="lightbox" data-id="${p.id}"${bg(p.id)}>
        <button type="button" class="del" data-existing="${p.id}" aria-label="Delete photo">${icon('x', 14, 2.6)}</button></span>`).join('')
      + files.map((f, i) => `<span class="photo" style="background-image:url('${f.url}')">
        <button type="button" class="del" data-pending="${i}" aria-label="Remove photo">${icon('x', 14, 2.6)}</button></span>`).join('')
      + `<label class="photo-add">${icon('camera', 26)}<span>Add photo</span><input type="file" accept="image/*" multiple id="pending-input"></label>`;
    $('#pending-input').addEventListener('change', (e) => {
      files = files.concat([...e.target.files].map((f) => ({ f, url: URL.createObjectURL(f) })));
      draw();
    });
  };
  strip.addEventListener('click', async (e) => {
    const p = e.target.closest('[data-pending]');
    const x = e.target.closest('[data-existing]');
    if (p) { e.stopPropagation(); files.splice(+p.dataset.pending, 1); draw(); }
    if (x) {
      e.stopPropagation();
      armDelete(x, async () => {
        try { await api(`photos/${x.dataset.existing}`, { method: 'DELETE' }); existing = existing.filter((q) => q.id !== +x.dataset.existing); draw(); } catch (err) { fail(err); }
      });
    }
  });
  draw();
  return () => files.map((x) => x.f);
}

/* ------------------------------------------------------------------ item modal */
async function itemModal(id, loc) {
  if (!S.tree.length) { toast('Add a room first', true); return; }
  const item = id ? await api(`items/${id}`) : { name: '', notes: '', tags: [], photos: [], ...(loc || S.ctx) };
  const body = field('What is it?', `<input id="i-name" value="${esc(item.name)}" required autofocus autocomplete="off" placeholder="e.g. Fairy lights">`)
    + `<div>${locPicker()}</div>`
    + field('Description', `<textarea id="i-notes" placeholder="Colour, size, condition, what it goes with…">${esc(item.notes)}</textarea>`)
    + tagField() + pendingPhotos();
  const foot = (id ? delBtn : '') + `<button type="button" class="btn" data-act="cancel">Cancel</button>`
    + (id ? '' : '<button type="submit" class="btn" data-act="another">Save + another</button>')
    + '<button type="submit" class="btn btn-primary" data-act="submit">Save</button>';
  const save = async (again) => {
    const payload = { name: val('i-name'), notes: val('i-notes'), ...getLoc(), tags: getTags() };
    if (!payload.name) { $('#i-name').focus(); throw new Error('Give it a name'); }
    const res = id ? await api(`items/${id}`, { method: 'PUT', body: payload }) : await api('items', { method: 'POST', body: payload });
    await uploadPhotos('item', id || res.id, getFiles());
    toast(id ? 'Saved' : `Added ${payload.name}`);
    await refreshShared();
    if (again) { await itemModal(null, { room_id: payload.room_id, spot_id: payload.spot_id, box_id: payload.box_id }); route(); }
    else { closeModal(); route(); }
  };
  openModal(id ? 'Edit item' : 'Add item', body, foot, {
    submit: () => save(false),
    another: () => save(true),
    cancel: closeModal,
    delete: (btn) => armDelete(btn, async () => {
      try { await api(`items/${id}`, { method: 'DELETE' }); toast('Deleted'); closeModal(); rerender(); } catch (e) { fail(e); }
    }),
  });
  const getLoc = wireLocPicker(item);
  const getTags = wireTagField(item.tags);
  const getFiles = wirePendingPhotos(item.photos || []);
  if (!id && window.matchMedia('(pointer: coarse)').matches) setTimeout(() => $('#i-name').focus(), 50);
}

/* ------------------------------------------------------------------ box modal */
async function boxModal(id, loc) {
  const box = id ? await api(`boxes/${id}`) : { label: (await api('boxes/next-label')).label, name: '', notes: '', tags: [], ...(loc || S.ctx) };
  const body = `<div class="loc-grid" style="grid-template-columns:1fr 2fr">
      ${field('Label', `<input id="b-label" value="${esc(box.label)}" autocomplete="off">`)}
      ${field('Name', `<input id="b-name" value="${esc(box.name)}" autofocus autocomplete="off" placeholder="e.g. Christmas decorations">`)}
    </div>`
    + locPicker(box, { withBox: false })
    + field('Description', `<textarea id="b-notes">${esc(box.notes)}</textarea>`)
    + tagField()
    + (id ? '' : '<p class="muted" style="margin:0;font-size:14px">Write the label on the actual box so you can find it in the app.</p>')
    + (id && box.items.length ? `<label class="check" id="b-del-items-wrap" hidden><input type="checkbox" id="b-del-items"> Also delete the ${plural(box.items.length, 'item')} inside (otherwise they're left loose where the box was)</label>` : '');
  const foot = (id ? delBtn : '') + '<button type="button" class="btn" data-act="cancel">Cancel</button><button type="submit" class="btn btn-primary" data-act="submit">Save</button>';
  openModal(id ? `Edit ${box.label}` : 'New box', body, foot, {
    cancel: closeModal,
    submit: async () => {
      const payload = { label: val('b-label'), name: val('b-name'), notes: val('b-notes'), ...getLoc(), tags: getTags() };
      const res = id ? await api(`boxes/${id}`, { method: 'PUT', body: payload }) : await api('boxes', { method: 'POST', body: payload });
      toast('Saved');
      closeModal();
      await refreshShared();
      if (!id) location.hash = `#box/${res.id}`; else route();
    },
    delete: (btn) => {
      const wrap = $('#b-del-items-wrap');
      if (wrap) wrap.hidden = false;
      armDelete(btn, async () => {
        try {
          await api(`boxes/${id}?with_items=${$('#b-del-items')?.checked ? 'true' : 'false'}`, { method: 'DELETE' });
          toast('Box deleted'); closeModal(); await refreshShared(); location.hash = `#room/${box.room_id}`;
        } catch (e) { fail(e); }
      });
    },
  });
  const getLoc = wireLocPicker(box, { withBox: false });
  const getTags = wireTagField(box.tags);
}

/* ------------------------------------------------------------------ room / spot / tag modals */
async function roomModal(id) {
  const room = id ? await api(`rooms/${id}`) : { name: '', notes: '', ha_area_id: null };
  let areas = [];
  if (S.meta.ha) { try { areas = (await api('ha/areas')).areas; } catch (_) { /* HA unreachable */ } }
  const body = field('Name', `<input id="r-name" value="${esc(room.name)}" required autofocus autocomplete="off" placeholder="e.g. Loft">`)
    + (areas.length ? field('Home Assistant area', `<select id="r-area"><option value="">— Not linked —</option>${areas.map((a) => `<option value="${esc(a.id)}" ${a.id === room.ha_area_id ? 'selected' : ''}>${esc(a.name)}${a.floor ? ' · ' + esc(a.floor) : ''}</option>`).join('')}</select>`) : '')
    + field('Notes', `<textarea id="r-notes" placeholder="e.g. Hatch above the landing; boards on the left side only">${esc(room.notes)}</textarea>`);
  const foot = (id ? delBtn : '') + '<button type="button" class="btn" data-act="cancel">Cancel</button><button type="submit" class="btn btn-primary" data-act="submit">Save</button>';
  openModal(id ? 'Edit room' : 'New room', body, foot, {
    cancel: closeModal,
    submit: async () => {
      const payload = { name: val('r-name'), notes: val('r-notes'), ha_area_id: $('#r-area') ? ($('#r-area').value || null) : room.ha_area_id };
      const res = id ? await api(`rooms/${id}`, { method: 'PUT', body: payload }) : await api('rooms', { method: 'POST', body: payload });
      toast('Saved'); closeModal(); await refreshShared();
      if (!id) location.hash = `#room/${res.id}`; else route();
    },
    delete: (btn) => armDelete(btn, async () => {
      try { await api(`rooms/${id}`, { method: 'DELETE' }); toast('Room deleted'); closeModal(); await refreshShared(); location.hash = '#rooms'; } catch (e) { fail(e); }
    }),
  });
}

async function spotModal(id) {
  const room = S.tree.find((r) => r.id === S.ctx.room_id);
  const spot = id ? room.spots.find((s) => s.id === id) : { name: '', room_id: S.ctx.room_id };
  if (id) { const full = await api(`rooms/${S.ctx.room_id}`); spot.notes = full.spots.find((s) => s.id === id)?.notes || ''; }
  const body = field('Name', `<input id="s-name" value="${esc(spot.name)}" required autofocus autocomplete="off" placeholder="e.g. Left eaves, Top shelf, Under the stairs">`)
    + field('Room', `<select id="s-room">${S.tree.map((r) => `<option value="${r.id}" ${r.id === spot.room_id ? 'selected' : ''}>${esc(r.name)}</option>`).join('')}</select>`)
    + field('Notes', `<textarea id="s-notes">${esc(spot.notes || '')}</textarea>`)
    + (id ? '<p class="muted" style="margin:0;font-size:14px">Deleting a spot keeps its boxes and items in the room.</p>' : '');
  const foot = (id ? delBtn : '') + '<button type="button" class="btn" data-act="cancel">Cancel</button><button type="submit" class="btn btn-primary" data-act="submit">Save</button>';
  openModal(id ? 'Edit spot' : 'New spot', body, foot, {
    cancel: closeModal,
    submit: async () => {
      const payload = { name: val('s-name'), notes: val('s-notes'), room_id: +$('#s-room').value };
      if (id) await api(`spots/${id}`, { method: 'PUT', body: payload }); else await api('spots', { method: 'POST', body: payload });
      toast('Saved'); closeModal(); rerender();
    },
    delete: (btn) => armDelete(btn, async () => {
      try { await api(`spots/${id}`, { method: 'DELETE' }); toast('Spot deleted'); closeModal(); rerender(); } catch (e) { fail(e); }
    }),
  });
}

function tagModal(id, name) {
  const body = field('Tag name', `<input id="t-name" value="${esc(name || '')}" required autofocus autocomplete="off">`)
    + (id ? '<p class="muted" style="margin:0;font-size:14px">Renaming to an existing tag merges the two.</p>' : '');
  const foot = (id ? delBtn : '') + '<button type="button" class="btn" data-act="cancel">Cancel</button><button type="submit" class="btn btn-primary" data-act="submit">Save</button>';
  openModal(id ? 'Edit tag' : 'New tag', body, foot, {
    cancel: closeModal,
    submit: async () => {
      const payload = { name: val('t-name') };
      if (id) await api(`tags/${id}`, { method: 'PUT', body: payload }); else await api('tags', { method: 'POST', body: payload });
      toast('Saved'); closeModal(); rerender();
    },
    delete: (btn) => armDelete(btn, async () => {
      try { await api(`tags/${id}`, { method: 'DELETE' }); toast('Tag deleted'); closeModal(); rerender(); } catch (e) { fail(e); }
    }),
  });
}

async function importModal() {
  const { areas } = await api('ha/areas');
  if (!areas.length) { toast('No Home Assistant areas found', true); return; }
  const body = '<p class="muted" style="margin:0">Pick the areas to add as rooms. You can add rooms HA doesn\'t know about (like the loft) yourself.</p>'
    + areas.map((a) => `<label class="check"><input type="checkbox" value="${esc(a.id)}" ${a.linked ? 'disabled checked' : ''}>
        ${esc(a.name)} ${a.floor ? `<span class="muted">· ${esc(a.floor)}</span>` : ''} ${a.linked ? '<span class="muted">(already added)</span>' : ''}</label>`).join('');
  openModal('Import HA areas', body, '<button type="button" class="btn" data-act="cancel">Cancel</button><button type="submit" class="btn btn-primary" data-act="submit">Import</button>', {
    cancel: closeModal,
    submit: async () => {
      const ids = $$('#modal-body input:checked:not(:disabled)').map((i) => i.value);
      const res = await api('ha/import', { method: 'POST', body: { area_ids: ids } });
      toast(`Added ${plural(res.created, 'room')}`); closeModal(); rerender();
    },
  });
}

/* ------------------------------------------------------------------ global clicks */
document.addEventListener('click', async (e) => {
  const el = e.target.closest('[data-action]');
  if (!el) return;
  const a = el.dataset.action;
  const id = el.dataset.id ? +el.dataset.id : null;
  try {
    if (a === 'close-modal') closeModal();
    else if (a === 'add-item') await itemModal(null);
    else if (a === 'edit-item') await itemModal(id);
    else if (a === 'new-box') await boxModal(null, { ...S.ctx, spot_id: el.dataset.spot ? +el.dataset.spot : null });
    else if (a === 'edit-box') await boxModal(id);
    else if (a === 'new-room') await roomModal(null);
    else if (a === 'edit-room') await roomModal(id);
    else if (a === 'new-spot') await spotModal(null);
    else if (a === 'edit-spot') await spotModal(id);
    else if (a === 'new-tag') tagModal(null);
    else if (a === 'edit-tag') tagModal(id, el.dataset.name);
    else if (a === 'import-ha') await importModal();
    else if (a === 'lightbox') { $('#lightbox-img').src = photoUrl(id, false); $('#lightbox').showModal(); }
    else if (a === 'close-lightbox') $('#lightbox').close();
    else if (a === 'del-photo') {
      e.stopPropagation();
      armDelete(el, async () => { try { await api(`photos/${id}`, { method: 'DELETE' }); toast('Photo deleted'); rerender(); } catch (err) { fail(err); } });
    } else if (a === 'find-filter') {
      const qs = new URLSearchParams({ ...S.find, [el.dataset.key]: el.dataset.val });
      for (const [k, v] of [...qs]) if (!v) qs.delete(k);
      history.replaceState(null, '', '#find' + (qs.toString() ? '?' + qs : ''));
      route();
    }
  } catch (err) { fail(err); }
});
$('#lightbox').addEventListener('click', (e) => { if (e.target.id === 'lightbox') $('#lightbox').close(); });

/* photo uploads straight from a room/box page */
document.addEventListener('change', async (e) => {
  const inp = e.target.closest('input[data-upload]');
  if (!inp) return;
  try { await uploadPhotos(inp.dataset.upload, +inp.dataset.id, inp.files); toast('Photo added'); rerender(); } catch (err) { fail(err); }
});

route();
