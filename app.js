'use strict';

(() => {
  const LS_KEY = 'aspects-tracker';
  const DB_NAME = 'aspects-tracker';
  const STORE = 'images';
  const IMG_MAX = 800; // картинки уменьшаются до этого размера по длинной стороне
  const DATA_VERSION = 4;

  const $ = (id) => document.getElementById(id);
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const cssPx = (name) => parseFloat(getComputedStyle(document.documentElement).getPropertyValue(name)) || 0;

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  // ---------- Данные ----------
  // state = {
  //   version: 4,
  //   aspects: [{id, name}],
  //   cells:   [{id, aspectId|null, x, y, title, img, count}],  // порядок = «кто выше»: последняя лежит сверху
  //   sets:    [{id, name, aspectIds: [...]}],                  // наборы аспектов
  //   plans:   { "YYYY-MM-DD": [aspectId, ...] }                // план дня: какие аспекты запланированы на дату
  // }
  // x, y — пиксели на доске. Картинки лежат в IndexedDB под ключом id ячейки (в самой ячейке только флаг img).
  // count — сколько выполнено (галочка на ячейке): 0 — не отмечено, 1 и больше — отмечено с таким количеством.
  // В старых данных могут лежать поля min у ячеек и plan у аспектов (минуты): приложение их больше не показывает
  // и не пишет, но и не стирает.

  function emptyState() {
    return { version: DATA_VERSION, aspects: [], cells: [], sets: [], plans: {} };
  }

  // Миграции: при смене структуры добавлять шаг вида
  // if (data.version === 4) { ...преобразование...; data.version = 5; }
  function migrate(data) {
    if (data.version === 1) {
      // v1 → v2: ячейки лежали в объекте по ключу «аспект|дата», теперь это список прямоугольников.
      // В качестве id берём старый ключ — тогда картинки в IndexedDB остаются на своих местах.
      // Раскладка сохраняет прежний вид: строка = аспект, столбец = день, в который что-то было записано.
      const step = Math.round(cssPx('--cell-size') + cssPx('--gap'));
      const rowOf = new Map(data.aspects.map((a, i) => [a.id, i]));
      const items = Object.entries(data.cells).map(([key, c]) => {
        const [aspectId, date] = key.split('|');
        return { key, aspectId, date, c };
      });
      const colOf = new Map([...new Set(items.map((it) => it.date))].sort().map((d, i) => [d, i]));
      const row = (it) => rowOf.get(it.aspectId) ?? 0;
      items.sort((p, q) => (p.date < q.date ? -1 : p.date > q.date ? 1 : row(p) - row(q)));
      data.cells = items.map((it) => ({
        id: it.key,
        aspectId: rowOf.has(it.aspectId) ? it.aspectId : null,
        x: colOf.get(it.date) * step,
        y: row(it) * step,
        min: it.c.min == null ? null : it.c.min,
        title: it.c.title || '',
        img: !!it.c.img,
      }));
      data.version = 2;
    }
    if (data.version === 2) {
      // v2 → v3: у ячейки появилось количество выполненного; у всех существующих — 0 (не отмечено).
      for (const c of data.cells) c.count = 0;
      data.version = 3;
    }
    if (data.version === 3) {
      // v3 → v4: появились наборы аспектов и планы дней; у существующих данных они пустые.
      data.sets = [];
      data.plans = {};
      data.version = 4;
    }
    return data;
  }

  function loadState() {
    const raw = localStorage.getItem(LS_KEY);
    if (!raw) return emptyState();
    try {
      const data = JSON.parse(raw);
      const needsMigration = data && data.version < DATA_VERSION;
      if (needsMigration) {
        // Перед первой миграцией оставляем копию старых данных рядом.
        try { localStorage.setItem(`${LS_KEY}.backup-v${data.version}`, raw); } catch (e) { console.error(e); }
      }
      const migrated = migrate(data);
      if (!migrated || !Array.isArray(migrated.aspects) || !Array.isArray(migrated.cells)
          || !Array.isArray(migrated.sets) || !migrated.plans || typeof migrated.plans !== 'object') {
        throw new Error('неожиданная структура данных');
      }
      if (needsMigration) {
        try { localStorage.setItem(LS_KEY, JSON.stringify(migrated)); } catch (e) { console.error(e); }
      }
      return migrated;
    } catch (e) {
      // Не затираем то, что не смогли прочитать: сохраняем копию рядом.
      try { localStorage.setItem(`${LS_KEY}.broken.${Date.now()}`, raw); } catch (e2) { console.error(e2); }
      console.error('Не удалось прочитать данные, копия сохранена в localStorage', e);
      return emptyState();
    }
  }

  function saveState() {
    try {
      localStorage.setItem(LS_KEY, JSON.stringify(state));
    } catch (e) {
      console.error(e);
      alert('Не удалось сохранить данные (нет места или хранилище отключено).');
    }
  }

  // ---------- Картинки (IndexedDB) ----------
  let dbPromise = null;
  function db() {
    if (!dbPromise) {
      dbPromise = new Promise((resolve, reject) => {
        const req = indexedDB.open(DB_NAME, 1);
        req.onupgradeneeded = () => req.result.createObjectStore(STORE);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    }
    return dbPromise;
  }
  function idb(mode, fn) {
    return db().then((d) => new Promise((resolve, reject) => {
      const tx = d.transaction(STORE, mode);
      const req = fn(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(req.result);
      tx.onerror = tx.onabort = () => reject(tx.error);
    }));
  }
  const imgGet = (key) => idb('readonly', (s) => s.get(key));
  const imgPut = (key, blob) => idb('readwrite', (s) => s.put(blob, key));
  const imgDel = (key) => idb('readwrite', (s) => s.delete(key));

  const urlCache = new Map();
  async function imageUrl(key) {
    if (urlCache.has(key)) return urlCache.get(key);
    const blob = await imgGet(key);
    if (!blob) return null;
    const url = URL.createObjectURL(blob);
    urlCache.set(key, url);
    return url;
  }
  function dropUrl(key) {
    const url = urlCache.get(key);
    if (url) URL.revokeObjectURL(url);
    urlCache.delete(key);
  }

  function downscale(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(url);
        const k = Math.min(1, IMG_MAX / Math.max(img.naturalWidth, img.naturalHeight));
        const c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(img.naturalWidth * k));
        c.height = Math.max(1, Math.round(img.naturalHeight * k));
        const ctx = c.getContext('2d');
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, c.width, c.height);
        ctx.drawImage(img, 0, 0, c.width, c.height);
        c.toBlob((b) => (b ? resolve(b) : reject(new Error('toBlob'))), 'image/jpeg', 0.85);
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error('decode'));
      };
      img.src = url;
    });
  }

  let state = loadState();
  const board = $('board');

  // ---------- Отрисовка ----------
  // Доска растёт вслед за ячейками: справа и снизу остаётся запас в одну ячейку.
  function fitBoard() {
    const slack = cssPx('--cell-size') + cssPx('--page-padding');
    let right = 0;
    let bottom = 0;
    for (const t of board.children) {
      right = Math.max(right, t.offsetLeft + t.offsetWidth);
      bottom = Math.max(bottom, t.offsetTop + t.offsetHeight);
    }
    const top = board.getBoundingClientRect().top + window.scrollY;
    board.style.minWidth = `${right + slack}px`;
    board.style.minHeight = `${Math.max(bottom + slack, window.innerHeight - top)}px`;
  }

  function render() {
    $('empty').hidden = state.cells.length > 0;
    board.textContent = '';
    const aspects = new Map(state.aspects.map((a) => [a.id, a]));
    for (const c of state.cells) {
      const a = c.aspectId ? aspects.get(c.aspectId) : null;
      const btn = el('button', `cell${c.img ? ' has-img' : ''}`);
      btn.type = 'button';
      btn.dataset.id = c.id;
      btn.style.left = `${c.x}px`;
      btn.style.top = `${c.y}px`;
      const count = c.count > 0 ? c.count : 0;
      const check = el('span', `check${count ? ' on' : ''}`, '✓');
      check.setAttribute('role', 'button');
      check.setAttribute('aria-label', count ? `Выполнено: ${count}` : 'Отметить выполненным');
      if (count) check.append(el('span', 'n', String(count)));
      btn.append(check);
      if (a || c.title) {
        const t = el('span', 'title');
        if (a) t.append(el('b', null, a.name));
        if (c.title) t.append(document.createTextNode((a ? ' ' : '') + c.title));
        btn.append(t);
      }
      btn.addEventListener('click', (e) => {
        if (suppressClick) { suppressClick = false; return; } // клик после перетаскивания
        if (e.target.closest('.check')) { openCount(c.id); return; }
        openCell(c.id);
      });
      if (c.img) {
        imageUrl(c.id).then((url) => {
          if (url) btn.style.backgroundImage = `url("${url}")`;
        }).catch((e) => console.error('Не удалось загрузить картинку', e));
      }
      board.append(btn);
    }
    fitBoard();
  }

  // ---------- Аспекты ----------
  const aspectsDlg = $('aspects-dlg');

  function openAspects() {
    const list = $('aspects-list');
    list.textContent = '';
    for (const a of state.aspects) {
      const li = el('li');
      const b = el('button', null, a.name);
      b.type = 'button';
      b.addEventListener('click', () => { aspectsDlg.close(); openAspect(a.id); });
      li.append(b);
      list.append(li);
    }
    $('aspects-empty').hidden = state.aspects.length > 0;
    aspectsDlg.showModal();
  }
  $('open-aspects').addEventListener('click', openAspects);
  $('aspects-add').addEventListener('click', () => { aspectsDlg.close(); openAspect(null); });
  $('aspects-close').addEventListener('click', () => aspectsDlg.close());

  // ---------- Диалог аспекта ----------
  const aspectDlg = $('aspect-dlg');
  let editingId = null; // null — создаём новый

  function openAspect(id) {
    editingId = id;
    const a = id ? state.aspects.find((x) => x.id === id) : null;
    $('aspect-heading').textContent = a ? 'Аспект' : 'Новый аспект';
    $('aspect-name').value = a ? a.name : '';
    $('aspect-move').hidden = !a;
    $('aspect-delete').hidden = !a;
    aspectDlg.showModal();
    $('aspect-name').focus();
  }

  $('aspect-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const name = $('aspect-name').value.trim();
    if (!name) return;
    if (editingId) {
      const a = state.aspects.find((x) => x.id === editingId);
      a.name = name;
    } else {
      state.aspects.push({ id: uid(), name });
    }
    saveState();
    aspectDlg.close();
    render();
  });

  function moveAspect(delta) {
    const i = state.aspects.findIndex((x) => x.id === editingId);
    const j = i + delta;
    if (i < 0 || j < 0 || j >= state.aspects.length) return;
    [state.aspects[i], state.aspects[j]] = [state.aspects[j], state.aspects[i]];
    saveState();
    render();
  }
  $('aspect-up').addEventListener('click', () => moveAspect(-1));
  $('aspect-down').addEventListener('click', () => moveAspect(1));
  $('aspect-cancel').addEventListener('click', () => aspectDlg.close());

  $('aspect-delete').addEventListener('click', () => {
    const a = state.aspects.find((x) => x.id === editingId);
    if (!a) return;
    if (!confirm(`Удалить аспект «${a.name}»? Ячейки останутся, но без аспекта; из наборов и планов дней он будет убран.`)) return;
    for (const c of state.cells) if (c.aspectId === a.id) c.aspectId = null;
    for (const s of state.sets) s.aspectIds = s.aspectIds.filter((id) => id !== a.id);
    for (const [key, ids] of Object.entries(state.plans)) {
      const rest = ids.filter((id) => id !== a.id);
      if (rest.length) state.plans[key] = rest; else delete state.plans[key];
    }
    state.aspects = state.aspects.filter((x) => x.id !== a.id);
    saveState();
    aspectDlg.close();
    render();
  });

  // ---------- Диалог ячейки ----------
  const cellDlg = $('cell-dlg');
  let editingCellId = null; // null — создаём новую
  let pendingImage; // undefined — не трогаем, null — убрать, Blob — заменить
  let tempPreviewUrl = null;

  function showPreview(url, isTemp) {
    if (tempPreviewUrl) URL.revokeObjectURL(tempPreviewUrl);
    tempPreviewUrl = isTemp ? url : null;
    const img = $('cell-preview');
    if (url) img.src = url; else img.removeAttribute('src');
    img.hidden = !url;
    $('cell-img-remove').hidden = !url;
  }

  function fillAspectSelect(selectedId) {
    const sel = $('cell-aspect');
    sel.textContent = '';
    sel.append(new Option('— без аспекта —', ''));
    for (const a of state.aspects) sel.append(new Option(a.name, a.id));
    sel.value = state.aspects.some((a) => a.id === selectedId) ? selectedId : '';
  }

  // Новая ячейка появляется в левом верхнем углу видимой области, со сдвигом, если там уже кто-то лежит.
  function freeSpot() {
    const br = board.getBoundingClientRect();
    let x = Math.max(0, Math.round(-br.left)) + 8;
    let y = Math.max(0, Math.round(-br.top)) + 8;
    const near = (c) => Math.abs(c.x - x) < 12 && Math.abs(c.y - y) < 12;
    while (state.cells.some(near)) { x += 24; y += 24; }
    return { x, y };
  }

  async function openCell(id) {
    editingCellId = id;
    const c = id ? state.cells.find((x) => x.id === id) : null;
    pendingImage = undefined;
    $('cell-heading').textContent = c ? 'Ячейка' : 'Новая ячейка';
    fillAspectSelect(c && c.aspectId);
    $('cell-title').value = c ? c.title || '' : '';
    $('cell-file').value = '';
    $('cell-delete').hidden = !c;
    let url = null;
    if (c && c.img) {
      try { url = await imageUrl(c.id); } catch (e) { console.error(e); }
    }
    showPreview(url, false);
    cellDlg.showModal();
    $('cell-title').focus();
  }

  $('add-cell').addEventListener('click', () => openCell(null));

  $('cell-file').addEventListener('change', async () => {
    const file = $('cell-file').files[0];
    if (!file) return;
    try {
      pendingImage = await downscale(file);
    } catch (e) {
      console.error(e);
      alert('Не удалось открыть эту картинку.');
      $('cell-file').value = '';
      return;
    }
    showPreview(URL.createObjectURL(pendingImage), true);
  });

  $('cell-img-remove').addEventListener('click', () => {
    pendingImage = null;
    $('cell-file').value = '';
    showPreview(null, false);
  });

  $('cell-cancel').addEventListener('click', () => cellDlg.close());
  cellDlg.addEventListener('close', () => showPreview(null, false));

  $('cell-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const title = $('cell-title').value.trim();
    const aspectId = $('cell-aspect').value || null;
    const existing = editingCellId ? state.cells.find((x) => x.id === editingCellId) : null;
    const id = existing ? existing.id : uid();
    let img = !!(existing && existing.img);
    try {
      if (pendingImage instanceof Blob) {
        await imgPut(id, pendingImage);
        dropUrl(id);
        img = true;
      } else if (pendingImage === null && img) {
        await imgDel(id);
        dropUrl(id);
        img = false;
      }
    } catch (err) {
      console.error(err);
      alert('Не удалось сохранить картинку.');
      return;
    }
    if (existing) {
      Object.assign(existing, { aspectId, title, img });
    } else {
      state.cells.push({ id, ...freeSpot(), aspectId, title, img, count: 0 });
    }
    saveState();
    cellDlg.close();
    render();
  });

  $('cell-delete').addEventListener('click', async () => {
    const c = state.cells.find((x) => x.id === editingCellId);
    if (!c) return;
    if (!confirm('Удалить ячейку?')) return;
    if (c.img) {
      try { await imgDel(c.id); } catch (e) { console.error(e); }
      dropUrl(c.id);
    }
    state.cells = state.cells.filter((x) => x.id !== c.id);
    saveState();
    cellDlg.close();
    render();
  });

  // ---------- Наборы аспектов и планы дней ----------
  // План дня — список аспектов на дату. Набор — шаблон: при добавлении в план его аспекты копируются
  // в день (дальнейшие правки набора на уже сделанные планы не влияют). Доска с ячейками от планов не зависит.
  const pad = (n) => String(n).padStart(2, '0');
  const dkey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const parseKey = (k) => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d); };
  const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
  const aspectName = (id) => (state.aspects.find((a) => a.id === id) || {}).name || '';

  // Планы по дням хранятся в порядке добавления; показываем в порядке списка аспектов.
  function planAspects(key) {
    const ids = state.plans[key] || [];
    return state.aspects.filter((a) => ids.includes(a.id));
  }

  function addToPlans(keys, aspectIds) {
    for (const key of keys) {
      const cur = state.plans[key] || [];
      for (const id of aspectIds) if (!cur.includes(id)) cur.push(id);
      if (cur.length) state.plans[key] = cur;
    }
    saveState();
  }

  function removeFromPlan(key, aspectId) {
    const rest = (state.plans[key] || []).filter((id) => id !== aspectId);
    if (rest.length) state.plans[key] = rest; else delete state.plans[key];
    saveState();
  }

  // Аспекты наборов без повторов (только существующие).
  function aspectsOfSets(setIds) {
    const out = [];
    for (const sid of setIds) {
      const s = state.sets.find((x) => x.id === sid);
      if (!s) continue;
      for (const id of s.aspectIds) {
        if (!out.includes(id) && state.aspects.some((a) => a.id === id)) out.push(id);
      }
    }
    return out;
  }

  // Список с галочками (для выбора аспектов и наборов).
  function fillChecks(ul, items, checked) {
    ul.textContent = '';
    for (const it of items) {
      const li = el('li');
      const lab = el('label', 'check-row');
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.value = it.id;
      box.checked = checked.includes(it.id);
      lab.append(box, el('span', null, it.label));
      li.append(lab);
      ul.append(li);
    }
  }
  const checkedIds = (ul) => [...ul.querySelectorAll('input:checked')].map((i) => i.value);

  // Общее окно «отметь галочками и добавь».
  const pickDlg = $('pick-dlg');
  let pickCb = null;
  function pick(title, items, emptyText, cb) {
    $('pick-title').textContent = title;
    fillChecks($('pick-list'), items, []);
    $('pick-empty').textContent = emptyText;
    $('pick-empty').hidden = items.length > 0;
    $('pick-ok').disabled = items.length === 0;
    pickCb = cb;
    pickDlg.showModal();
  }
  $('pick-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const ids = checkedIds($('pick-list'));
    pickDlg.close();
    if (ids.length && pickCb) pickCb(ids);
  });
  $('pick-cancel').addEventListener('click', () => pickDlg.close());

  const pickAspects = (cb) => pick('Добавить аспекты',
    state.aspects.map((a) => ({ id: a.id, label: a.name })), 'Аспектов пока нет.', cb);
  const pickSets = (cb) => pick('Добавить набор',
    state.sets.map((s) => ({ id: s.id, label: `${s.name} (аспектов: ${s.aspectIds.length})` })),
    'Наборов пока нет. Они создаются кнопкой «Наборы».', (ids) => cb(aspectsOfSets(ids)));

  // ---- План дня (простой календарь: ‹ дата › и выбор даты) ----
  const dayDlg = $('day-dlg');
  let viewKey = dkey(new Date());

  function renderDay() {
    $('day-date').value = viewKey;
    $('day-label').textContent = parseKey(viewKey).toLocaleDateString('ru-RU', { weekday: 'long', day: 'numeric', month: 'long' });
    const ul = $('day-list');
    ul.textContent = '';
    const list = planAspects(viewKey);
    for (const a of list) {
      const li = el('li');
      const x = el('button', null, '✕');
      x.type = 'button';
      x.setAttribute('aria-label', `Убрать «${a.name}» из плана`);
      x.addEventListener('click', () => { removeFromPlan(viewKey, a.id); renderDay(); });
      li.append(el('span', null, a.name), x);
      ul.append(li);
    }
    $('day-empty').hidden = list.length > 0;
  }

  function openDay(key) {
    viewKey = key;
    renderDay();
    if (!dayDlg.open) dayDlg.showModal();
  }

  $('open-plan').addEventListener('click', () => openDay(dkey(new Date())));
  $('day-prev').addEventListener('click', () => { viewKey = dkey(addDays(parseKey(viewKey), -1)); renderDay(); });
  $('day-next').addEventListener('click', () => { viewKey = dkey(addDays(parseKey(viewKey), 1)); renderDay(); });
  $('day-today').addEventListener('click', () => { viewKey = dkey(new Date()); renderDay(); });
  $('day-date').addEventListener('change', (e) => { if (e.target.value) { viewKey = e.target.value; renderDay(); } });
  $('day-add-aspects').addEventListener('click', () => pickAspects((ids) => { addToPlans([viewKey], ids); renderDay(); }));
  $('day-add-sets').addEventListener('click', () => pickSets((ids) => { addToPlans([viewKey], ids); renderDay(); }));
  $('day-close').addEventListener('click', () => dayDlg.close());

  // ---- Календарь планов: выбираешь дни и добавляешь им аспекты или наборы ----
  const calDlg = $('cal-dlg');
  let calMonth = new Date(); // первое число показанного месяца
  const calSel = new Set();

  function renderCal() {
    const y = calMonth.getFullYear();
    const m = calMonth.getMonth();
    const first = new Date(y, m, 1);
    $('cal-month').textContent = first.toLocaleDateString('ru-RU', { month: 'long', year: 'numeric' });
    const grid = $('cal-grid');
    grid.textContent = '';
    for (const d of ['пн', 'вт', 'ср', 'чт', 'пт', 'сб', 'вс']) grid.append(el('div', 'cal-dow', d));
    for (let i = 0; i < (first.getDay() + 6) % 7; i++) grid.append(el('div'));
    const todayKey = dkey(new Date());
    for (let n = 1, last = new Date(y, m + 1, 0).getDate(); n <= last; n++) {
      const key = dkey(new Date(y, m, n));
      const count = planAspects(key).length;
      const b = el('button', `cal-day${calSel.has(key) ? ' sel' : ''}${key === todayKey ? ' today' : ''}`);
      b.type = 'button';
      b.dataset.key = key;
      b.append(el('span', 'num', String(n)));
      if (count) b.append(el('span', 'cnt', String(count)));
      b.addEventListener('click', () => {
        if (calSel.has(key)) calSel.delete(key); else calSel.add(key);
        renderCal();
      });
      grid.append(b);
    }
    const n = calSel.size;
    $('cal-info').textContent = n ? `Выбрано дней: ${n}` : 'Нажимай на дни, чтобы выбрать';
    for (const id of ['cal-add-aspects', 'cal-add-sets', 'cal-clear']) $(id).disabled = n === 0;
    $('cal-open-day').disabled = n !== 1;
  }

  $('day-open-cal').addEventListener('click', () => {
    const d = parseKey(viewKey);
    calMonth = new Date(d.getFullYear(), d.getMonth(), 1);
    calSel.clear();
    dayDlg.close();
    renderCal();
    calDlg.showModal();
  });
  $('cal-prev').addEventListener('click', () => { calMonth = new Date(calMonth.getFullYear(), calMonth.getMonth() - 1, 1); renderCal(); });
  $('cal-next').addEventListener('click', () => { calMonth = new Date(calMonth.getFullYear(), calMonth.getMonth() + 1, 1); renderCal(); });
  $('cal-add-aspects').addEventListener('click', () => pickAspects((ids) => { addToPlans([...calSel], ids); renderCal(); }));
  $('cal-add-sets').addEventListener('click', () => pickSets((ids) => { addToPlans([...calSel], ids); renderCal(); }));
  $('cal-clear').addEventListener('click', () => { calSel.clear(); renderCal(); });
  $('cal-open-day').addEventListener('click', () => {
    const [key] = [...calSel];
    calDlg.close();
    openDay(key);
  });
  $('cal-close').addEventListener('click', () => calDlg.close());

  // ---- Наборы аспектов ----
  const setsDlg = $('sets-dlg');
  const setDlg = $('set-dlg');
  let editingSetId = null; // null — создаём новый

  function openSets() {
    const list = $('sets-list');
    list.textContent = '';
    for (const s of state.sets) {
      const li = el('li');
      const b = el('button', null, `${s.name} · аспектов: ${s.aspectIds.length}`);
      b.type = 'button';
      b.addEventListener('click', () => { setsDlg.close(); openSet(s.id); });
      li.append(b);
      list.append(li);
    }
    $('sets-empty').hidden = state.sets.length > 0;
    setsDlg.showModal();
  }
  $('open-sets').addEventListener('click', openSets);
  $('sets-add').addEventListener('click', () => { setsDlg.close(); openSet(null); });
  $('sets-close').addEventListener('click', () => setsDlg.close());

  function openSet(id) {
    editingSetId = id;
    const s = id ? state.sets.find((x) => x.id === id) : null;
    $('set-heading').textContent = s ? 'Набор' : 'Новый набор';
    $('set-name').value = s ? s.name : '';
    fillChecks($('set-aspects'), state.aspects.map((a) => ({ id: a.id, label: a.name })), s ? s.aspectIds : []);
    $('set-no-aspects').hidden = state.aspects.length > 0;
    $('set-delete').hidden = !s;
    setDlg.showModal();
    $('set-name').focus();
  }

  $('set-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const name = $('set-name').value.trim();
    if (!name) return;
    const aspectIds = checkedIds($('set-aspects'));
    const s = editingSetId ? state.sets.find((x) => x.id === editingSetId) : null;
    if (s) { s.name = name; s.aspectIds = aspectIds; } else state.sets.push({ id: uid(), name, aspectIds });
    saveState();
    setDlg.close();
    openSets();
  });
  $('set-cancel').addEventListener('click', () => { setDlg.close(); openSets(); });
  $('set-delete').addEventListener('click', () => {
    const s = state.sets.find((x) => x.id === editingSetId);
    if (!s) return;
    if (!confirm(`Удалить набор «${s.name}»? Уже составленные планы дней не изменятся.`)) return;
    state.sets = state.sets.filter((x) => x.id !== s.id);
    saveState();
    setDlg.close();
    openSets();
  });

  // ---------- Галочка и количество ----------
  const countDlg = $('count-dlg');
  let countCellId = null;

  function openCount(id) {
    const c = state.cells.find((x) => x.id === id);
    if (!c) return;
    countCellId = id;
    const marked = c.count > 0;
    $('count-input').value = marked ? c.count : 1;
    $('count-clear').hidden = !marked;
    countDlg.showModal();
    $('count-input').focus();
    $('count-input').select();
  }

  function stepCount(delta) {
    const v = Math.round(Number($('count-input').value)) || 1;
    $('count-input').value = Math.max(1, v + delta);
  }
  $('count-minus').addEventListener('click', () => stepCount(-1));
  $('count-plus').addEventListener('click', () => stepCount(1));
  $('count-cancel').addEventListener('click', () => countDlg.close());

  function setCount(value) {
    const c = state.cells.find((x) => x.id === countCellId);
    if (!c) return;
    c.count = value;
    saveState();
    countDlg.close();
    render();
  }
  $('count-form').addEventListener('submit', (e) => {
    e.preventDefault();
    setCount(Math.max(1, Math.round(Number($('count-input').value)) || 1));
  });
  $('count-clear').addEventListener('click', () => setCount(0));

  // ---------- Перемещение ячеек ----------
  // Ячейку можно поставить в любое место доски. Мышь: потянуть. Палец: долгое нажатие, потом тянуть
  // (короткое движение пальцем — по-прежнему прокрутка). Перенесённая ячейка ложится поверх остальных.
  const LONG_PRESS_MS = 300;
  const DRAG_THRESHOLD = 6;  // px
  const EDGE = 48;           // px у края экрана, где включается автопрокрутка
  const EDGE_SPEED = 10;     // px за кадр
  let drag = null;
  let suppressClick = false;

  function startDrag() {
    clearTimeout(drag.timer);
    const r = drag.btn.getBoundingClientRect();
    drag.dx = drag.startX - r.left;
    drag.dy = drag.startY - r.top;
    drag.btn.classList.add('dragging');
    document.body.classList.add('is-dragging');
    drag.active = true;
    updateDrag();
    drag.raf = requestAnimationFrame(autoscroll);
  }

  function updateDrag() {
    const br = board.getBoundingClientRect();
    drag.btn.style.left = `${Math.max(0, Math.round(drag.x - br.left - drag.dx))}px`;
    drag.btn.style.top = `${Math.max(0, Math.round(drag.y - br.top - drag.dy))}px`;
    fitBoard();
  }

  // Тянем к краю экрана — страница прокручивается сама.
  function autoscroll() {
    if (!drag || !drag.active) return;
    const sx = drag.x > window.innerWidth - EDGE ? EDGE_SPEED : drag.x < EDGE ? -EDGE_SPEED : 0;
    const sy = drag.y > window.innerHeight - EDGE ? EDGE_SPEED : drag.y < EDGE ? -EDGE_SPEED : 0;
    if (sx || sy) window.scrollBy(sx, sy);
    updateDrag();
    drag.raf = requestAnimationFrame(autoscroll);
  }

  function endDrag() {
    clearTimeout(drag.timer);
    cancelAnimationFrame(drag.raf);
    drag.btn.classList.remove('dragging');
    document.body.classList.remove('is-dragging');
    drag = null;
  }

  board.addEventListener('pointerdown', (e) => {
    suppressClick = false;
    const btn = e.target.closest('.cell');
    if (!btn || drag || (e.pointerType === 'mouse' && e.button !== 0)) return;
    if (e.target.closest('.check')) return; // за галочку ячейку не тащим — это кнопка
    drag = {
      btn, type: e.pointerType,
      startX: e.clientX, startY: e.clientY, x: e.clientX, y: e.clientY,
      active: false, timer: null, raf: 0, dx: 0, dy: 0,
    };
    if (e.pointerType !== 'mouse') drag.timer = setTimeout(startDrag, LONG_PRESS_MS);
  });

  document.addEventListener('pointermove', (e) => {
    if (!drag) return;
    drag.x = e.clientX;
    drag.y = e.clientY;
    if (drag.active) { updateDrag(); return; }
    if (Math.hypot(drag.x - drag.startX, drag.y - drag.startY) < DRAG_THRESHOLD) return;
    if (drag.type === 'mouse') startDrag();
    else endDrag(); // палец поехал до долгого нажатия — это прокрутка
  });

  document.addEventListener('pointerup', () => {
    if (!drag) return;
    const { active, btn } = drag;
    endDrag();
    if (!active) return;
    suppressClick = true;
    const i = state.cells.findIndex((c) => c.id === btn.dataset.id);
    if (i < 0) return;
    const c = state.cells[i];
    c.x = parseInt(btn.style.left, 10);
    c.y = parseInt(btn.style.top, 10);
    state.cells.push(state.cells.splice(i, 1)[0]); // сверху остальных
    board.append(btn);
    saveState();
  });

  // Прервали перенос (например, система забрала касание) — ячейка возвращается на сохранённое место.
  document.addEventListener('pointercancel', () => {
    if (!drag) return;
    const { active, btn } = drag;
    endDrag();
    if (!active) return;
    const c = state.cells.find((x) => x.id === btn.dataset.id);
    if (c) { btn.style.left = `${c.x}px`; btn.style.top = `${c.y}px`; }
    fitBoard();
  });

  // Пока тащим пальцем, страница не должна прокручиваться и не должно всплывать меню.
  document.addEventListener('touchmove', (e) => { if (drag && drag.active) e.preventDefault(); }, { passive: false });
  board.addEventListener('contextmenu', (e) => { if (drag) e.preventDefault(); });

  window.addEventListener('resize', fitBoard);

  // Просим браузер не выбрасывать данные при нехватке места (где доступно).
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});

  // Офлайн-режим и установка на телефон (работает по https или на localhost; с file:// тихо пропускается).
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});

  render();
})();
