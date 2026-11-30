(() => {
  'use strict';
  const CFG = window.GALERIA_CONFIG || {};
  const API = 'https://www.googleapis.com/drive/v3';
  const BASE = '/galeria';
  const IMAGE_EXT = /\.(jpe?g|png|webp|gif|bmp|avif|tiff?)$/i;
  const FOLDER_MIME = 'application/vnd.google-apps.folder';
  const $ = (id) => document.getElementById(id);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const pad = (v) => String(v).padStart(2, '0');
  const disp = (name) => String(name).replace(/\.[a-z0-9]+$/i, '');
  const esc = (v) => String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const collate = (a, b) => a.localeCompare(b, 'pt-BR', { numeric: true, sensitivity: 'base' });

  /* ---------- utilidades ---------- */
  function slugify(v) {
    return String(v || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  }
  function titleCase(slug) {
    const minor = new Set(['da', 'de', 'do', 'das', 'dos', 'e']);
    return String(slug || '').replace(/[-_]+/g, ' ').trim().split(/\s+/).map((w, i) => {
      const l = w.toLocaleLowerCase('pt-BR');
      return i && minor.has(l) ? l : l.charAt(0).toLocaleUpperCase('pt-BR') + l.slice(1);
    }).join(' ');
  }
  function eventSlugFromPath() {
    const path = decodeURIComponent(location.pathname).replace(/\/+$/, '');
    if (path === BASE || path === `${BASE}/index.html` || !path.startsWith(`${BASE}/`)) return '';
    return path.slice(BASE.length + 1).split('/').filter(Boolean)[0] || '';
  }
  function apiErrorMessage(status, payload) {
    const m = payload?.error?.message || '';
    const r = payload?.error?.errors?.[0]?.reason || '';
    if (/API key not valid|keyInvalid/i.test(m + r)) return 'A chave da API é inválida. Confira o valor em config.js.';
    if (/API_KEY_HTTP_REFERRER_BLOCKED|referer|referrer/i.test(m + r)) return 'O Google bloqueou esta chave por causa da restrição de site. Confira as restrições HTTP da chave.';
    if (/accessNotConfigured|has not been used|disabled/i.test(m + r)) return 'A Google Drive API não está ativada no projeto associado a esta chave.';
    if (status === 403) return 'Acesso negado. Confira se a pasta do Drive está compartilhada como “Qualquer pessoa com o link — Leitor” e se a chave permite a Google Drive API.';
    if (status === 404) return 'A pasta não foi encontrada. Confira o ID da pasta raiz em config.js.';
    return m || `O Google Drive respondeu com erro (${status}).`;
  }

  /* ---------- cache de listagens (localStorage) ---------- */
  const CK = 'galeria:v3:';
  function cget(key, max = 30 * 864e5) {
    try { const v = JSON.parse(localStorage.getItem(CK + key)); return v && Date.now() - v.t < max ? v : null; } catch (_) { return null; }
  }
  function cset(key, d) { try { localStorage.setItem(CK + key, JSON.stringify({ t: Date.now(), d })); } catch (_) {} }

  /* ---------- cache persistente de imagens (IndexedDB) ---------- */
  // Guarda miniaturas e originais no dispositivo entre visitas à página.
  const IMAGE_DB = 'galeria-image-cache-v1';
  const IMAGE_BLOBS = 'blobs';
  const IMAGE_META = 'meta';
  const IMAGE_CACHE_LIMIT = 700 * 1024 * 1024;
  let imageDbPromise;
  let cacheTrimScheduled = false;
  let cacheWritesSinceTrim = 0;
  let lastCacheTrim = Date.now();

  function openImageDb() {
    if (!('indexedDB' in window)) return Promise.resolve(null);
    if (!imageDbPromise) imageDbPromise = new Promise((resolve) => {
      let request;
      try { request = indexedDB.open(IMAGE_DB, 1); }
      catch (_) { resolve(null); return; }
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(IMAGE_BLOBS)) db.createObjectStore(IMAGE_BLOBS);
        if (!db.objectStoreNames.contains(IMAGE_META)) db.createObjectStore(IMAGE_META, { keyPath: 'key' });
      };
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => db.close();
        resolve(db);
      };
      request.onerror = request.onblocked = () => resolve(null);
    });
    return imageDbPromise;
  }
  function idbRequest(request) {
    return new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error('IndexedDB'));
    });
  }
  function idbDone(tx) {
    return new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onabort = tx.onerror = () => reject(tx.error || new Error('IndexedDB'));
    });
  }
  function imageCacheKey(p, tier) { return `${p.id}:${tier === 2 ? 'original' : 'thumbnail'}`; }

  async function getCachedImage(p, tier) {
    try {
      const db = await openImageDb();
      if (!db) return null;
      const key = imageCacheKey(p, tier);
      const tx = db.transaction([IMAGE_META, IMAGE_BLOBS], 'readonly');
      const done = idbDone(tx);
      const metaReq = tx.objectStore(IMAGE_META).get(key);
      const blobReq = tx.objectStore(IMAGE_BLOBS).get(key);
      const [meta, blob] = await Promise.all([idbRequest(metaReq), idbRequest(blobReq)]);
      await done;
      if (!meta || !blob || typeof blob.size !== 'number') return null;
      if ((meta.modifiedTime || '') !== (p.modifiedTime || '')) {
        deleteCachedImage(key).catch(() => {});
        return null;
      }
      // Atualiza o uso para que o cache elimine primeiro as imagens menos acessadas.
      const touch = db.transaction(IMAGE_META, 'readwrite');
      touch.objectStore(IMAGE_META).put({ ...meta, lastUsed: Date.now() });
      idbDone(touch).catch(() => {});
      return blob;
    } catch (_) { return null; }
  }
  async function deleteCachedImage(key) {
    const db = await openImageDb();
    if (!db) return;
    const tx = db.transaction([IMAGE_META, IMAGE_BLOBS], 'readwrite');
    tx.objectStore(IMAGE_META).delete(key);
    tx.objectStore(IMAGE_BLOBS).delete(key);
    await idbDone(tx);
  }
  async function trimImageCache(db) {
    try {
      const tx = db.transaction([IMAGE_META, IMAGE_BLOBS], 'readwrite');
      const metaStore = tx.objectStore(IMAGE_META);
      const request = metaStore.getAll();
      request.onsuccess = () => {
        const records = request.result || [];
        let total = records.reduce((sum, item) => sum + (item.size || 0), 0);
        if (total <= IMAGE_CACHE_LIMIT) return;
        records.sort((a, b) => (a.lastUsed || a.savedAt || 0) - (b.lastUsed || b.savedAt || 0));
        for (const item of records) {
          if (total <= IMAGE_CACHE_LIMIT) break;
          metaStore.delete(item.key);
          tx.objectStore(IMAGE_BLOBS).delete(item.key);
          total -= item.size || 0;
        }
      };
      await idbDone(tx);
    } catch (_) {}
  }
  async function putCachedImage(p, tier, blob) {
    try {
      if (!blob || !blob.size || blob.size > IMAGE_CACHE_LIMIT) return;
      const db = await openImageDb();
      if (!db) return;
      const key = imageCacheKey(p, tier), now = Date.now();
      const tx = db.transaction([IMAGE_META, IMAGE_BLOBS], 'readwrite');
      tx.objectStore(IMAGE_BLOBS).put(blob, key);
      tx.objectStore(IMAGE_META).put({
        key, id: p.id, tier, modifiedTime: p.modifiedTime || '',
        size: blob.size, savedAt: now, lastUsed: now
      });
      await idbDone(tx);
      scheduleImageCacheTrim(db);
    } catch (_) { /* O cache é opcional; a galeria continua funcionando sem ele. */ }
  }
  function scheduleImageCacheTrim(db) {
    cacheWritesSinceTrim++;
    if (cacheTrimScheduled || (cacheWritesSinceTrim < 8 && Date.now() - lastCacheTrim < 5 * 60 * 1000)) return;
    cacheTrimScheduled = true;
    cacheWritesSinceTrim = 0;
    const run = () => {
      cacheTrimScheduled = false;
      lastCacheTrim = Date.now();
      trimImageCache(db).catch(() => {});
    };
    // A limpeza do cache pode percorrer muitos registros; executa em período ocioso,
    // nunca como parte do caminho crítico de exibição de uma fotografia.
    if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(run, { timeout: 12000 });
    else setTimeout(run, 4000);
  }
  function requestPersistentStorage() {
    try { navigator.storage?.persist?.().catch(() => {}); } catch (_) {}
  }

  /* ---------- Google Drive ---------- */
  async function listChildren(parentId, kind, o = {}) {
    if (!CFG.apiKey || !CFG.rootFolderId) throw new Error('A configuração do Drive está incompleta. Confira o arquivo config.js.');
    const files = [];
    let pageToken = '';
    do {
      const q = [`'${parentId}' in parents`, 'trashed = false', kind === 'folders' ? `mimeType = '${FOLDER_MIME}'` : "mimeType contains 'image/'"];
      const params = new URLSearchParams({
        q: q.join(' and '), pageSize: String(o.pageSize || 1000), supportsAllDrives: 'true',
        includeItemsFromAllDrives: 'true', orderBy: 'name_natural', fields: o.fields, key: CFG.apiKey
      });
      if (pageToken) params.set('pageToken', pageToken);
      const res = await fetch(`${API}/files?${params}`);
      let payload = {};
      try { payload = await res.json(); } catch (_) {}
      if (!res.ok) throw new Error(apiErrorMessage(res.status, payload));
      files.push(...(payload.files || []));
      pageToken = o.once ? '' : (payload.nextPageToken || '');
    } while (pageToken);
    return files;
  }
  async function fetchFolders() {
    const fs = await listChildren(CFG.rootFolderId, 'folders', { fields: 'nextPageToken,files(id,name)' });
    const list = fs.filter((f) => f.name && slugify(f.name)).map((f) => ({ id: f.id, name: f.name })).sort((a, b) => collate(a.name, b.name));
    cset('folders', list);
    return list;
  }

  function parseDate(v) {
    if (!v) return null;
    const t = String(v).trim();
    const x = t.match(/^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/);
    const d = x ? new Date(+x[1], +x[2] - 1, +x[3], +x[4], +x[5], +x[6]) : new Date(t);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  function dateFromFilename(name) {
    const m = String(name).match(/((?:19|20)\d{2})[-_.]?(\d{2})[-_.]?(\d{2})(?:[T _-]?(\d{2})[-_.]?(\d{2})[-_.]?(\d{2}))?/);
    if (!m) return null;
    const [, y, mo, d, h = '00', mi = '00', s = '00'] = m;
    const date = new Date(+y, +mo - 1, +d, +h, +mi, +s);
    return date.getFullYear() === +y && date.getMonth() === +mo - 1 && date.getDate() === +d ? date : null;
  }
  function photoDate(f) {
    const e = parseDate(f.imageMediaMetadata?.time);
    if (e) return e.getTime();
    const n = dateFromFilename(f.name);
    if (n) return n.getTime();
    const m = parseDate(f.modifiedTime);
    return m ? m.getTime() : null;
  }
  const formatDate = (ts) => ts ? new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: 'long', year: 'numeric' }).format(new Date(ts)) : 'Data não disponível';

  async function fetchPhotos(folder) {
    const files = await listChildren(folder.id, 'images', {
      fields: 'nextPageToken,files(id,name,mimeType,modifiedTime,thumbnailLink,imageMediaMetadata(time,width,height,rotation))'
    });
    const photos = files.filter((f) => f.id && (f.mimeType?.startsWith('image/') || IMAGE_EXT.test(f.name))).map((f) => {
      const m = f.imageMediaMetadata || {};
      let w = m.width || 0, h = m.height || 0;
      if (m.rotation % 2 === 1) [w, h] = [h, w];
      return { id: f.id, name: f.name, ts: photoDate(f), modifiedTime: f.modifiedTime || '', w, h, tl: f.thumbnailLink || '' };
    });
    photos.sort((a, b) => (a.ts && b.ts ? a.ts - b.ts || collate(a.name, b.name) : a.ts ? -1 : b.ts ? 1 : collate(a.name, b.name)));
    cset('ph:' + folder.id, photos);
    return photos;
  }
  const sig = (list) => list.map((p) => `${p.id}|${p.name}|${p.ts}|${p.modifiedTime}`).join(',');

  /* ---------- carregamento de imagens ---------- */
  // A miniatura serve apenas como fundo borrado; a foto principal é carregada no original.
  function urlsFor(p, t) {
    const id = encodeURIComponent(p.id);
    if (t === 0) {
      const u = [`https://drive.google.com/thumbnail?id=${id}&sz=w64`];
      if (p.tl) u.push(p.tl.replace(/=[sw]\d+[^=]*$/i, '=w64'));
      return u;
    }
    // Para a foto principal, prioriza o endpoint de mídia da API: ele entrega
    // os bytes originais, que serão mantidos em memória para o download.
    return [
      `${API}/files/${id}?alt=media&supportsAllDrives=true&key=${encodeURIComponent(CFG.apiKey)}`,
      `https://drive.google.com/uc?export=view&id=${id}`
    ];
  }
  async function imageResultFromBlob(blob, signal) {
    if (signal?.aborted) throw new DOMException('Carregamento cancelado', 'AbortError');
    const objectUrl = URL.createObjectURL(blob);
    try {
      const img = new Image();
      img.decoding = 'async'; img.src = objectUrl;
      if (img.decode) await img.decode();
      else await new Promise((resolve, reject) => { img.onload = resolve; img.onerror = reject; });
      if (signal?.aborted) throw new DOMException('Carregamento cancelado', 'AbortError');
      return { img, url: objectUrl, blob, objectUrl };
    } catch (error) {
      URL.revokeObjectURL(objectUrl);
      throw error;
    }
  }
  async function loadOriginal(p, signal) {
    if (signal?.aborted) throw new DOMException('Carregamento cancelado', 'AbortError');
    const cached = await getCachedImage(p, 2);
    if (signal?.aborted) throw new DOMException('Carregamento cancelado', 'AbortError');
    if (cached) {
      try { return await imageResultFromBlob(cached, signal); }
      catch (error) { if (error?.name === 'AbortError') throw error; deleteCachedImage(imageCacheKey(p, 2)).catch(() => {}); }
    }
    let lastError;
    for (const url of urlsFor(p, 2)) {
      try {
        const response = await fetch(url, { mode: 'cors', credentials: 'omit', signal });
        if (!response.ok) throw new Error(`image ${response.status}`);
        const blob = await response.blob();
        if (!blob.size || /^(text\/|application\/(json|xml))/i.test(blob.type || '')) {
          throw new Error('Resposta não é uma imagem.');
        }
        const result = await imageResultFromBlob(blob, signal);
        putCachedImage(p, 2, blob).catch(() => {});
        return result;
      } catch (error) {
        if (error?.name === 'AbortError') throw error;
        lastError = error;
        await sleep(300);
      }
    }
    throw lastError || new Error('image');
  }
  async function loadThumbnail(p, signal) {
    if (signal?.aborted) throw new DOMException('Carregamento cancelado', 'AbortError');
    const cached = await getCachedImage(p, 0);
    if (signal?.aborted) throw new DOMException('Carregamento cancelado', 'AbortError');
    if (cached) {
      try { return await imageResultFromBlob(cached, signal); }
      catch (error) { if (error?.name === 'AbortError') throw error; deleteCachedImage(imageCacheKey(p, 0)).catch(() => {}); }
    }
    let lastError;
    for (const url of urlsFor(p, 0)) {
      try {
        const response = await fetch(url, { mode: 'cors', credentials: 'omit', signal });
        if (!response.ok) throw new Error(`thumbnail ${response.status}`);
        const blob = await response.blob();
        if (!blob.size || /^(text\/|application\/(json|xml))/i.test(blob.type || '')) throw new Error('Miniatura inválida.');
        const result = await imageResultFromBlob(blob, signal);
        putCachedImage(p, 0, blob).catch(() => {});
        return result;
      } catch (error) { if (error?.name === 'AbortError') throw error; lastError = error; }
    }
    // Alguns endpoints de miniatura não permitem fetch por CORS. Nesse caso,
    // mantém o carregamento normal da imagem, sem quebrar a galeria.
    try { return await loadFirst(urlsFor(p, 0)); }
    catch (_) { throw lastError || new Error('thumbnail'); }
  }
  async function loadFirst(urls) {
    for (let a = 0; a < urls.length; a++) {
      for (let n = 0; n < (a === 0 ? 2 : 1); n++) {
        try {
          const img = new Image();
          img.decoding = 'async';
          img.src = urls[a];
          if (img.decode) await img.decode();
          else await new Promise((ok, no) => { img.onload = ok; img.onerror = no; });
          return { img, url: urls[a] };
        } catch (_) { await sleep(450); }
      }
    }
    throw new Error('image');
  }
  // Os loaders só entregam imagens já carregadas/decodificadas. Não chamar decode()
  // novamente aqui: em fotos grandes isso duplica trabalho exatamente na navegação.
  function reveal(img) {
    requestAnimationFrame(() => img.classList.add('in'));
    return Promise.resolve();
  }

  /* ---------- visualizador ---------- */
  const state = { photos: [], index: 0, event: null, loading: false, lastFetch: 0 };
  const tierCache = new Map();   // id + revisão -> [miniatura, t1, original], sobrevive a atualizações da lista
  const idx = new Map();         // id -> posição
  const tierKey = (p) => `${p.id}:${p.modifiedTime || ''}`;
  const win = new Map();         // posição -> { el, t:[bool,bool,bool] } (só a foto atual e as vizinhas ficam no DOM)
  const originalsInMemory = new Set(); // evita percorrer toda a galeria a cada troca
  const pre = { tasks: [], flying: new Set(), controllers: new Map(), running: new Map(), active: 0, hq: 0 };
  // No celular, decodificar vários originais simultaneamente causa picos de RAM/CPU.
  // Um original por vez mantém a interface responsiva; no máximo três recursos próximos.
  const MAXC = 3, MAXHQ = 1;
  let activeCard = null;

  const near = (a, b, n) => { const d = Math.abs(a - b); return Math.min(d, n - d) <= 1; };

  function rank(task) {
    const k = idx.get(task.id);
    if (k == null) return Infinity;
    const n = state.photos.length;
    const d = Math.min(Math.abs(k - state.index), n - Math.abs(k - state.index));
    // Prioriza a miniatura da foto atual; em seguida o original atual e o próximo.
    if (task.t === 0) {
      const thumbDistance = (k - state.index + n) % n;
      return thumbDistance === 0 ? 0 : thumbDistance === 1 ? 0.1 : thumbDistance === 2 ? 0.2 : 0.3 + d;
    }
    const forward = (k - state.index + n) % n;
    return 2 + (forward === 0 ? 0 : forward === 1 ? 4 : 100 + d);
  }
  function pump() {
    while (pre.active < MAXC && pre.tasks.length) {
      let bi = -1, br = Infinity;
      for (let j = 0; j < pre.tasks.length; j++) {
        const x = pre.tasks[j];
        if (x.t === 2 && pre.hq >= MAXHQ) continue;
        const r = rank(x);
        if (!Number.isFinite(r)) { pre.tasks.splice(j--, 1); continue; }
        if (r < br) { br = r; bi = j; }
      }
      if (bi < 0) break;
      run(pre.tasks.splice(bi, 1)[0]);
    }
  }
  async function run(task) {
    const key = `${task.id}:${task.t}`;
    const controller = new AbortController();
    pre.flying.add(key); pre.controllers.set(key, controller); pre.running.set(key, task);
    pre.active++; if (task.t === 2) pre.hq++;
    const p = state.photos[idx.get(task.id)];
    try {
      if (p) {
        const r = task.t === 2 ? await loadOriginal(p, controller.signal) : await loadThumbnail(p, controller.signal);
        const k = idx.get(task.id);
        if (controller.signal.aborted || k == null || !resourceIsNeeded(k, task.t)) {
          if (r.objectUrl) URL.revokeObjectURL(r.objectUrl);
        } else {
          p.tiers[task.t] = r;
          if (task.t === 2) originalsInMemory.add(k);
          onTier(k, task.t);
        }
      }
    } catch (error) {
      if (error?.name !== 'AbortError' && !controller.signal.aborted) {
        if (p) p.fail[task.t] = true;
        if (task.t === 2 && idx.get(task.id) === state.index) toast('Não foi possível preparar o download desta foto');
      }
    } finally {
      pre.active--; if (task.t === 2) pre.hq--;
      pre.flying.delete(key); pre.controllers.delete(key); pre.running.delete(key);
      scheduleNearbyResources();
    }
  }
  function resourceIsNeeded(k, tier) {
    const n = state.photos.length;
    const back = (state.index - 1 + n) % n;
    const forward = (state.index + 1) % n;
    const secondForward = (state.index + 2) % n;
    if (tier === 0) return k === state.index || k === back || k === forward || k === secondForward;
    return k === state.index || k === forward;
  }
  function scheduleNearbyResources() {
    const n = state.photos.length;
    if (!n) return;
    // Só mantém uma janela pequena. Nunca agenda centenas de miniaturas do álbum.
    pre.tasks = pre.tasks.filter((task) => {
      const k = idx.get(task.id);
      return k != null && resourceIsNeeded(k, task.t);
    });
    for (const [key, task] of pre.running) {
      const k = idx.get(task.id);
      if (k == null || !resourceIsNeeded(k, task.t)) pre.controllers.get(key)?.abort();
    }
    const indices = [...new Set([
      (state.index - 1 + n) % n,
      state.index,
      (state.index + 1) % n,
      (state.index + 2) % n
    ])];
    for (const k of indices) {
      const p = state.photos[k];
      if (!p) continue;
      if (!p.tiers[0] && !p.fail[0] && !pre.flying.has(`${p.id}:0`) && !pre.tasks.some((t) => t.id === p.id && t.t === 0)) {
        pre.tasks.push({ id: p.id, t: 0 });
      }
      const forward = k === state.index || k === (state.index + 1) % n;
      if (forward && !p.tiers[2] && !p.fail[2] && !pre.flying.has(`${p.id}:2`) && !pre.tasks.some((t) => t.id === p.id && t.t === 2)) {
        pre.tasks.push({ id: p.id, t: 2 });
      }
    }
    pump();
  }
  function syncDownloadButton() {
    const p = state.photos[state.index];
    const ready = Boolean(p?.tiers[2]?.blob);
    const button = $('downloadBtn');
    button.disabled = !ready;
    button.title = ready ? 'Baixar foto' : 'Aguarde a imagem carregar em qualidade máxima';
    button.setAttribute('aria-label', button.title);
  }
  function releaseDistantOriginals() {
    const n = state.photos.length;
    for (const k of originalsInMemory) {
      if (near(k, state.index, n)) continue;
      const p = state.photos[k], full = p?.tiers[2];
      if (full?.objectUrl) URL.revokeObjectURL(full.objectUrl);
      if (p) p.tiers[2] = null;
      const slide = win.get(k);
      if (slide) {
        slide.el.querySelectorAll('img.t2').forEach((img) => img.remove());
        slide.t[2] = false;
      }
      originalsInMemory.delete(k);
    }
  }
  function updateAmbient(k) {
    const s = win.get(k), r = state.photos[k]?.tiers[0];
    if (!s || !r || s.ambientUrl === r.url) return;
    const img = document.createElement('img');
    img.className = 'ambient'; img.alt = ''; img.draggable = false; img.decoding = 'async';
    let handled = false;
    img.onload = () => {
      if (handled) return;
      handled = true;
      if (win.get(k) !== s) return;
      const previous = s.ambient;
      s.ambient = img; s.ambientTier = 0; s.ambientUrl = r.url;
      requestAnimationFrame(() => img.classList.add('in'));
      if (previous) {
        previous.classList.remove('in'); previous.classList.add('out');
        setTimeout(() => previous.remove(), 240);
      }
    };
    img.onerror = () => img.remove();
    img.src = r.url;
    if (img.complete && img.naturalWidth) img.onload();
    s.el.insertBefore(img, s.el.firstChild);
  }

  function fitSlideImage(slide, photo) {
    const viewer = $('viewer');
    const vw = viewer.clientWidth || document.documentElement.clientWidth || innerWidth;
    const vh = viewer.clientHeight || document.documentElement.clientHeight || innerHeight;
    if (!photo?.w || !photo?.h || !vw || !vh) {
      slide.el.style.setProperty('--photo-width', '100%');
      slide.el.style.setProperty('--photo-height', '100%');
      return;
    }
    // Calcula o maior quadro que preserva a proporção e cabe inteiro na tela.
    const scale = Math.min(vw / photo.w, vh / photo.h);
    slide.el.style.setProperty('--photo-width', `${photo.w * scale}px`);
    slide.el.style.setProperty('--photo-height', `${photo.h * scale}px`);
  }

  function onTier(k, t) {
    if (t !== 1 && win.has(k)) addLayer(k, t, true);
    setCard(k);
    if (t === 2 && k === state.index) syncDownloadButton();
  }

  function addLayer(k, t, animate) {
    const s = win.get(k), r = state.photos[k]?.tiers[t];
    if (!s || !r) return;
    // A miniatura sempre alimenta o fundo, mas nunca cobre um original já pronto.
    if (t === 0) updateAmbient(k);
    if (s.t[t] || s.t.some((v, j) => v && j > t)) return;
    s.t[t] = true;
    // Reutiliza o próprio elemento entregue pelo loader (já decodificado).
    // Criar outro <img> com a mesma URL provoca uma segunda decodificação de fotos grandes.
    const img = r.img || document.createElement('img');
    img.className = 'photo t' + t; img.alt = ''; img.draggable = false; img.decoding = 'async';
    if (!r.img) img.src = r.url;
    s.el.appendChild(img);
    if (!animate) {
      img.classList.add('in', 'now');
      if (t === 2) s.el.querySelectorAll('.photo.t0,.photo.t1').forEach((e) => e.remove());
      return;
    }
    reveal(img).then(() => {
      if (t !== 2 || win.get(k) !== s) return;
      const placeholder = s.el.querySelector('.photo.t0,.photo.t1');
      if (!placeholder) return;
      placeholder.classList.add('out');
      setTimeout(() => placeholder.remove(), 240);
    });
  }
  function ensureSlide(k) {
    if (win.has(k)) return;
    const p = state.photos[k];
    const el = document.createElement('div');
    el.className = 'bg';
    $('bgs').insertBefore(el, $('bgs').querySelector('.veil'));
    const slide = { el, t: [false, false, false], ambient: null, ambientTier: -1, ambientUrl: '' };
    win.set(k, slide);
    fitSlideImage(slide, p);
    if (p.tiers[0]) addLayer(k, 0, false);
    const best = p.tiers[2] ? 2 : p.tiers[1] ? 1 : -1;
    if (best > 0) addLayer(k, best, false);
  }

  function setState(mode, msg) {
    const s = $('state');
    s.classList.toggle('off', !mode);
    s.dataset.mode = mode || '';
    if (msg != null) $('stateMsg').textContent = msg;
  }
  function setCard(k) {
    const im = $('track').children[k]?.firstChild, p = state.photos[k];
    const r = p && p.tiers[0];
    if (im && r && im.dataset.u !== r.url) { im.dataset.u = r.url; im.src = r.url; }
  }
  function buildCards() {
    const track = $('track');
    track.replaceChildren();
    state.photos.forEach((p, k) => {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'card'; b.setAttribute('aria-label', `Abrir ${disp(p.name)}`);
      const im = document.createElement('img'); im.alt = ''; im.decoding = 'async';
      const sp = document.createElement('span'); sp.textContent = disp(p.name);
      b.append(im, sp);
      b.addEventListener('click', () => go(k));
      track.append(b);
      setCard(k);
    });
    activeCard = null;
  }

  function applyPhotos(list) {
    const curId = state.photos[state.index]?.id;
    pre.tasks = [];
    pre.controllers.forEach((controller) => controller.abort());
    state.photos = list.map((p) => {
      const key = tierKey(p);
      if (!tierCache.has(key)) tierCache.set(key, [null, null, null]);
      return { ...p, tiers: tierCache.get(key), fail: [false, false, false] };
    });
    idx.clear(); originalsInMemory.clear(); state.photos.forEach((p, k) => { idx.set(p.id, k); if (p.tiers[2]?.objectUrl) originalsInMemory.add(k); });
    state.index = Math.max(0, state.photos.findIndex((p) => p.id === curId));
    win.forEach((s) => s.el.remove()); win.clear();
    const has = state.photos.length > 0;
    $('copy').hidden = !has; $('dock').hidden = !has;
    $('tot').textContent = pad(state.photos.length);
    syncDownloadButton();
    buildCards();
    if (has) go(state.index);
  }

  function go(k) {
    const n = state.photos.length;
    if (!n) return;
    const i = state.index = (k + n) % n, p = state.photos[i];
    [i - 1, i, i + 1].forEach((j) => ensureSlide((j + n) % n));
    win.forEach((s, j) => {
      s.el.classList.toggle('on', j === i);
      if (!near(j, i, n)) setTimeout(() => { if (win.get(j) === s && !near(j, state.index, n)) { s.el.remove(); win.delete(j); } }, 240);
    });
    const long = disp(p.name).length > 14;
    $('kick').textContent = titleCase(state.event?.name || '');
    $('title').textContent = disp(p.name); $('title').classList.toggle('long', long);
    $('date').textContent = formatDate(p.ts);
    $('cur').textContent = pad(i + 1);
    $('bar').style.width = `${((i + 1) / n) * 100}%`;
    $('track').style.setProperty('--t', Math.max(0, Math.min(i, n - 3)));
    activeCard?.classList.remove('on');
    activeCard = $('track').children[i] || null; activeCard?.classList.add('on');
    const c = $('copy'); c.classList.remove('in');
    requestAnimationFrame(() => { if (state.index === i) c.classList.add('in'); });
    // Mantém em memória somente o original da foto atual e das vizinhas.
    syncDownloadButton();
    releaseDistantOriginals();
    scheduleNearbyResources();
  }

  async function loadGallery(manual) {
    if (state.loading) return;
    state.loading = true;
    const had = state.photos.length > 0;
    if (!had) setState('loading', 'Carregando');
    try {
      const slug = eventSlugFromPath();
      if (!slug) throw new Error('Evento não informado. Abra o endereço de um evento, por exemplo /galeria/nome-da-pasta.');
      const cf = cget('folders');
      let folder = cf?.d.find((f) => slugify(f.name) === slugify(slug));
      if (!folder) {
        folder = (await fetchFolders()).find((f) => slugify(f.name) === slugify(slug));
        if (!folder) throw new Error(`Não encontrei o evento “${slug}” dentro da pasta compartilhada.`);
      } else if (Date.now() - cf.t > 6e5) fetchFolders().catch(() => {});
      state.event = folder;
      document.title = titleCase(folder.name);
      const cached = cget('ph:' + folder.id);
      if (cached && !had) applyPhotos(cached.d);                 // mostra na hora o que já conhecemos
      if (!cached || manual || Date.now() - cached.t > 3e4) {     // e atualiza por baixo dos panos
        try {
          const fresh = await fetchPhotos(folder);
          state.lastFetch = Date.now();
          if (!state.photos.length || sig(fresh) !== sig(state.photos)) applyPhotos(fresh);
        } catch (e) { if (!state.photos.length) throw e; }
      }
      if (!state.photos.length) setState('empty', `Nenhuma imagem encontrada. Coloque as fotografias diretamente dentro da pasta “${folder.name}” no Google Drive.`);
      else setState(null);
    } catch (err) {
      console.error(err);
      if (!state.photos.length) setState('error', err.message || 'Não foi possível carregar a galeria.');
    } finally { state.loading = false; }
  }

  let toastTimer;
  function toast(msg) {
    const t = $('toast'); t.textContent = msg; t.classList.add('show');
    clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 3000);
  }
  function download() {
    const p = state.photos[state.index];
    const original = p?.tiers[2];
    if (!original?.blob || !original.objectUrl) return;
    const a = document.createElement('a');
    a.href = original.objectUrl;
    a.download = p.name;
    document.body.append(a); a.click(); a.remove();
    toast('Download iniciado');
  }

  function startGallery() {
    requestPersistentStorage();
    $('prev').addEventListener('click', () => go(state.index - 1));
    $('next').addEventListener('click', () => go(state.index + 1));
    $('downloadBtn').addEventListener('click', download);
    $('retry').addEventListener('click', () => loadGallery(true));
    document.addEventListener('keydown', (e) => {
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      if (e.key === 'ArrowRight') go(state.index + 1);
      if (e.key === 'ArrowLeft') go(state.index - 1);
      if (e.key === 'Home') go(0);
      if (e.key === 'End') go(-1);
    });
    let x0 = null, y0 = 0, suppressTapUntil = 0;
    const v = $('viewer');
    v.addEventListener('touchstart', (e) => { x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; }, { passive: true });
    v.addEventListener('touchend', (e) => {
      if (x0 === null) return;
      const dx = e.changedTouches[0].clientX - x0, dy = e.changedTouches[0].clientY - y0;
      if (Math.abs(dx) > 45 && Math.abs(dx) > Math.abs(dy) * 1.4) {
        go(state.index + (dx < 0 ? 1 : -1));
        suppressTapUntil = Date.now() + 500;
      }
      x0 = null;
    });
    v.addEventListener('click', (e) => {
      if (!matchMedia('(max-width:760px), (max-height:520px)').matches) return;
      if (Date.now() < suppressTapUntil || e.target.closest('button,a,.dock,.dl')) return;
      const rect = v.getBoundingClientRect();
      go(state.index + (e.clientX < rect.left + rect.width / 2 ? -1 : 1));
    });
    let resizeTimer;
    const refitSlides = () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => win.forEach((slide, k) => fitSlideImage(slide, state.photos[k])), 80);
    };
    addEventListener('resize', refitSlides);
    window.visualViewport?.addEventListener('resize', refitSlides);
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && state.photos.length && Date.now() - state.lastFetch > 12e4) loadGallery(true);
    });
    loadGallery();
  }

  /* ---------- lista de eventos ---------- */
  const covQ = []; let covRun = 0;
  async function coverId(f) {
    const c = cget('cover:' + f.id, 864e5);
    if (c) return c.d;
    const r = await listChildren(f.id, 'images', { pageSize: 1, once: true, fields: 'files(id)' });
    const id = r[0]?.id || '';
    cset('cover:' + f.id, id);
    return id;
  }
  async function progressive(el, id) {
    for (const [t, w] of [[0, 64], [1, 640]]) {
      try {
        const r = await loadFirst([`https://drive.google.com/thumbnail?id=${encodeURIComponent(id)}&sz=w${w}`]);
        const img = document.createElement('img');
        img.className = 't' + t; img.alt = ''; img.src = r.url;
        el.append(img); reveal(img);
      } catch (_) { return; }
    }
  }
  function pumpCovers() {
    while (covRun < 3 && covQ.length) {
      const { f, el } = covQ.shift(); covRun++;
      coverId(f).then((id) => id && progressive(el, id)).catch(() => {}).finally(() => { covRun--; pumpCovers(); });
    }
  }
  async function loadEvents() {
    const grid = $('eventGrid'), msg = $('msg');
    let shown = '';
    const draw = (list) => {
      const s = list.map((f) => f.id + f.name).join('|');
      if (s === shown) return;
      shown = s; grid.replaceChildren(); covQ.length = 0;
      list.forEach((f) => {
        const a = document.createElement('a');
        a.className = 'ev'; a.href = `${BASE}/${encodeURIComponent(slugify(f.name))}`;
        a.innerHTML = `<div class="cover"></div><span>${esc(titleCase(f.name))}<em>Abrir galeria</em></span>`;
        grid.append(a); covQ.push({ f, el: a.firstChild });
      });
      msg.textContent = list.length ? '' : 'Nenhum evento encontrado. Crie uma subpasta dentro da pasta compartilhada “galeria” no Google Drive.';
      pumpCovers();
    };
    const c = cget('folders');
    if (c) draw(c.d); else msg.textContent = 'Carregando';
    try { if (!c || Date.now() - c.t > 3e4) draw(await fetchFolders()); }
    catch (e) { if (!c) msg.textContent = e.message; }
  }

  if ($('eventGrid')) loadEvents();
  else if ($('viewer')) startGallery();
})();
