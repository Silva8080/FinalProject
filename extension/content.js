(() => {
  if (window.__easyReadV3Installed) return;
  window.__easyReadV3Installed = true;
  console.log('EasyRead V3 loaded');

  const CACHE_TTL = 30 * 60 * 1000;
  const CACHE_MAX = 300;
  const cache = new Map();
  const pending = new Map();
  const ANKI_KEY = 'easyread_anki_saved_v3';
  let savedWords = new Set();
  let popup = null;
  let popupData = null;
  let popupSentence = '';
  let shiftPressed = false;
  let hoverFrame = null;
  let lastHoverKey = '';
  let lookupSequence = 0;
  let highlight = null;
  let activeRange = null;
  let lastPointer = null;

  const escapeHTML = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const wordKey = word => String(word || '').trim().toLowerCase();
  const isYouTube = () => location.hostname === 'youtube.com' || location.hostname.endsWith('.youtube.com');
  const isEditable = el => !!el?.closest?.('input,textarea,select,[contenteditable="true"],[role="textbox"]');
  const insidePopup = el => !!el?.closest?.('#easyread-popup');

  const runtimeReady = () => typeof chrome !== 'undefined' && !!chrome.runtime?.id && typeof chrome.runtime?.sendMessage === 'function';
  const storageReady = () => typeof chrome !== 'undefined' && !!chrome.storage?.local;

  if (storageReady()) chrome.storage.local.get(ANKI_KEY).then(result => {
    savedWords = new Set(Array.isArray(result[ANKI_KEY]) ? result[ANKI_KEY] : []);
    refreshAnkiStatus();
  }).catch(console.error);

  function send(message) {
    return new Promise(resolve => {
      try {
        if (!runtimeReady()) {
          console.warn('[EasyRead] 拡張機能の接続が無効です。拡張機能とYouTubeページを再読み込みしてください。');
          resolve(null);
          return;
        }
        chrome.runtime.sendMessage(message, response => {
          if (chrome.runtime.lastError) {
            console.warn('[EasyRead]', chrome.runtime.lastError.message);
            resolve(null);
          } else resolve(response ?? null);
        });
      } catch (err) { console.error(err); resolve(null); }
    });
  }

  function lookupWord(word, sentence) {
    const key = JSON.stringify([wordKey(word), sentence || '']);
    const now = Date.now();
    const hit = cache.get(key);
    if (hit && now - hit.time < CACHE_TTL) {
      cache.delete(key);
      cache.set(key, hit);
      return Promise.resolve(hit.data);
    }
    if (hit) cache.delete(key);
    if (pending.has(key)) return pending.get(key);
    const request = send({type:'lookup', word, sentence}).then(data => {
      if (data?.word && Array.isArray(data.senses)) {
        cache.set(key, {data, time: Date.now()});
        while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
      }
      return data;
    }).finally(() => pending.delete(key));
    pending.set(key, request);
    return request;
  }

  async function saveHistory(word) {
    const key = `history_${location.hostname}`;
    if (!storageReady()) return;
    try {
      const result = await chrome.storage.local.get(key);
      const history = Array.isArray(result[key]) ? result[key] : [];
      await chrome.storage.local.set({[key]: [...new Set([word, ...history])].slice(0, 30)});
    } catch (err) { console.warn('[EasyRead history]', err); }
  }
  async function getHistory() {
    if (!storageReady()) return [];
    try {
      const key = `history_${location.hostname}`;
      const result = await chrome.storage.local.get(key);
      return Array.isArray(result[key]) ? result[key] : [];
    } catch { return []; }
  }
  function speak(word) {
    speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(word);
    utterance.lang = 'en-US';
    utterance.rate = 1;
    speechSynthesis.speak(utterance);
  }
  function removePopup() {
    popup?.remove();
    popup = null;
    popupData = null;
    popupSentence = '';
  }
  function removeHighlight() {
    highlight?.remove();
    highlight = null;
    activeRange = null;
  }
  function clearInteraction() {
    if (hoverFrame !== null) cancelAnimationFrame(hoverFrame);
    hoverFrame = null;
    lastHoverKey = '';
    ++lookupSequence;
    removeHighlight();
    removePopup();
  }

  function refreshAnkiStatus() {
    if (!popup || !popupData) return;
    const button = popup.querySelector('#easyread-anki-btn');
    if (!button) return;
    const saved = savedWords.has(wordKey(popupData.word));
    button.textContent = saved ? '✅ Anki登録済み' : 'Ankiに保存';
    button.disabled = saved;
  }
  async function saveCurrentToAnki() {
    if (!popup || !popupData) return;
    const data = popupData;
    const sentence = popupSentence;
    const button = popup.querySelector('#easyread-anki-btn');
    if (!button || button.disabled) return;
    button.disabled = true;
    button.textContent = '保存中...';
    const result = await send({type:'anki', data:{
      word: data.word,
      meaning: data.senses?.[0]?.meanings?.[0] || '',
      sentence
    }});
    if (result?.status === 'ok') {
      savedWords.add(wordKey(data.word));
      try { if (storageReady()) await chrome.storage.local.set({[ANKI_KEY]: [...savedWords]}); }
      catch (err) { console.warn('[EasyRead Anki local status]', err); }
      refreshAnkiStatus();
    } else if (popup && popupData === data) {
      button.textContent = '保存失敗・再試行';
      button.disabled = false;
    }
  }

  async function showPopup(data, sentence) {
    const history = await getHistory();
    removePopup();
    const el = document.createElement('div');
    el.id = 'easyread-popup';
    el.tabIndex = 0;
    el.setAttribute('aria-label', 'EasyRead検索結果。AでAnki保存、Sで発音、Escapeで閉じる');
    const senses = Array.isArray(data.senses) ? data.senses : [];
    const examples = Array.isArray(data.examples) ? data.examples : [];
    el.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px">
        <strong style="font-size:22px;overflow-wrap:anywhere">${escapeHTML(data.word)}</strong>
        <button type="button" id="easyread-speak-btn" title="発音 (S)">🔊</button>
      </div>
      ${data.ai_generated ? '<div style="display:inline-block;background:#e8f0fe;color:#2457a6;padding:4px 9px;border-radius:6px;font-size:12px;margin-top:8px">✨ AI生成データを含みます</div>' : ''}
      <hr>
      ${senses.map(s => `<section style="margin-bottom:12px"><strong style="color:#444">${escapeHTML(s.type)}${s.type_ja ? ' / ' + escapeHTML(s.type_ja) : ''}</strong><ul>${(s.meanings || []).map(m => `<li>${escapeHTML(m)}</li>`).join('')}</ul></section>`).join('')}
      ${examples.length ? '<hr><strong>例文</strong>' + examples.map(ex => `<div style="margin:8px 0 12px"><div>${escapeHTML(ex.english)}</div><div style="color:#666;margin-top:3px">${escapeHTML(ex.japanese)}</div></div>`).join('') : ''}
      <button type="button" id="easyread-anki-btn" style="width:100%;margin-top:10px;padding:9px;cursor:pointer">Ankiに保存</button>
      ${history.length ? '<hr><strong>最近調べた単語</strong><div id="easyread-history" style="margin-top:6px"></div>' : ''}
      <div style="font-size:11px;color:#666;margin-top:10px">ポップアップ内で A: Anki / S: 発音 / Esc: 閉じる</div>
    `;
    Object.assign(el.style, {
      position:'fixed', right:'20px', bottom:'20px', left:'auto', top:'auto',
      width:'min(380px, calc(100vw - 40px))', maxHeight:'min(500px, calc(100vh - 40px))',
      boxSizing:'border-box', overflowY:'auto', overscrollBehavior:'contain',
      background:'white', color:'black', padding:'15px', borderRadius:'10px',
      border:'1px solid #ccc', boxShadow:'0 4px 15px rgba(0,0,0,0.25)',
      zIndex:'2147483647', fontFamily:'Arial, sans-serif', fontSize:'14px', lineHeight:'1.5'
    });
    for (const type of ['mousedown','mouseup','click','dblclick','wheel']) {
      el.addEventListener(type, event => event.stopPropagation(), {passive: type === 'wheel'});
    }
    el.addEventListener('mouseenter', () => { if (hoverFrame !== null) cancelAnimationFrame(hoverFrame); hoverFrame = null; });
    document.body.appendChild(el);
    popup = el;
    popupData = data;
    popupSentence = sentence;
    el.querySelector('#easyread-speak-btn').addEventListener('click', () => speak(data.word));
    el.querySelector('#easyread-anki-btn').addEventListener('click', saveCurrentToAnki);
    refreshAnkiStatus();

    const box = el.querySelector('#easyread-history');
    if (box) {
      let expanded = false;
      const render = () => {
        box.replaceChildren();
        for (const word of (expanded ? history : history.slice(0, 3))) {
          const item = document.createElement('button');
          item.type = 'button'; item.textContent = word;
          Object.assign(item.style, {display:'block',border:'none',background:'transparent',color:'#0066cc',cursor:'pointer',padding:'3px 0'});
          item.addEventListener('click', () => executeLookup(word, word));
          box.appendChild(item);
        }
        if (!expanded && history.length > 3) {
          const more = document.createElement('button');
          more.type = 'button'; more.textContent = 'さらに見る';
          Object.assign(more.style, {border:'none',background:'transparent',color:'#0066cc',cursor:'pointer',fontWeight:'bold'});
          more.addEventListener('click', () => {expanded = true; render();});
          box.appendChild(more);
        }
      };
      render();
    }
  }

  async function executeLookup(word, sentence = '') {
    if (!word || word.length > 100) return;
    const id = ++lookupSequence;
    const data = await lookupWord(word, sentence);
    if (id !== lookupSequence || !data) return;
    await saveHistory(data.word);
    if (id !== lookupSequence) return;
    await showPopup(data, sentence);
    if (id !== lookupSequence) removePopup();
  }

  function getSentence() {
    const selection = window.getSelection();
    if (!selection?.rangeCount) return '';
    const node = selection.getRangeAt(0).commonAncestorContainer;
    const element = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
    return element?.innerText || element?.textContent || '';
  }
  function getYouTubeCaption() {
    return [...document.querySelectorAll('.ytp-caption-segment')]
      .map(el => el.textContent || '').join(' ').replace(/\s+/g, ' ').trim();
  }
  function extractBounds(text, offset) {
    if (!text || !Number.isFinite(offset)) return null;
    let start = Math.max(0, Math.min(text.length, offset));
    let end = start;
    const valid = c => /[A-Za-z'-]/.test(c || '');
    while (start > 0 && valid(text[start - 1])) start--;
    while (end < text.length && valid(text[end])) end++;
    while (start < end && /[-']/.test(text[start])) start++;
    while (end > start && /[-']/.test(text[end - 1])) end--;
    return end > start ? {word:text.slice(start, end), start, end} : null;
  }
  function getCaret(x, y) {
    if (document.caretPositionFromPoint) {
      const p = document.caretPositionFromPoint(x, y);
      if (p) return {node:p.offsetNode, offset:p.offset};
    }
    if (document.caretRangeFromPoint) {
      const r = document.caretRangeFromPoint(x, y);
      if (r) return {node:r.startContainer, offset:r.startOffset};
    }
    return null;
  }
  function captionHover(x, y) {
    for (const segment of document.querySelectorAll('.ytp-caption-segment')) {
      const rect = segment.getBoundingClientRect();
      if (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) continue;
      const walker = document.createTreeWalker(segment, NodeFilter.SHOW_TEXT);
      let node;
      while ((node = walker.nextNode())) {
        const text = node.textContent || '';
        for (let i = 0; i < text.length; i++) {
          if (!/[A-Za-z]/.test(text[i])) continue;
          const r = document.createRange();
          r.setStart(node, i); r.setEnd(node, i + 1);
          const b = r.getBoundingClientRect();
          if (x >= b.left && x <= b.right && y >= b.top && y <= b.bottom) {
            const bounds = extractBounds(text, i);
            if (!bounds) return null;
            const wordRange = document.createRange();
            wordRange.setStart(node, bounds.start);
            wordRange.setEnd(node, bounds.end);
            return {word:bounds.word, sentence:getYouTubeCaption(), range:wordRange, segment};
          }
        }
      }
    }
    return null;
  }
  function normalHover(x, y) {
    const caret = getCaret(x, y);
    if (!caret || caret.node.nodeType !== Node.TEXT_NODE) return null;
    const text = caret.node.textContent || '';
    const bounds = extractBounds(text, caret.offset);
    if (!bounds) return null;
    const range = document.createRange();
    range.setStart(caret.node, bounds.start);
    range.setEnd(caret.node, bounds.end);
    const rects = [...range.getClientRects()];
    if (!rects.some(r => x >= r.left - 2 && x <= r.right + 2 && y >= r.top - 2 && y <= r.bottom + 2)) return null;
    return {word:bounds.word, sentence:caret.node.parentElement?.innerText || text, range};
  }
  function paintHighlight(result) {
    removeHighlight();
    if (!result?.range) return;
    const rects = [...result.range.getClientRects()].filter(r => r.width > 0 && r.height > 0);
    if (!rects.length) return;
    const layer = document.createElement('div');
    layer.id = 'easyread-caption-highlight';
    Object.assign(layer.style, {position:'fixed',inset:'0',pointerEvents:'none',zIndex:'2147483645'});
    for (const r of rects) {
      const mark = document.createElement('div');
      Object.assign(mark.style, {position:'absolute',left:`${r.left}px`,top:`${r.top}px`,width:`${r.width}px`,height:`${r.height}px`,background:'rgba(75, 165, 255, 0.42)',borderRadius:'3px',pointerEvents:'none'});
      layer.appendChild(mark);
    }
    document.body.appendChild(layer);
    highlight = layer;
    activeRange = result.range.cloneRange();
  }

  document.addEventListener('mousemove', event => {
    lastPointer = {x:event.clientX, y:event.clientY};
    if (!shiftPressed) return;
    if (insidePopup(event.target)) {
      if (hoverFrame !== null) cancelAnimationFrame(hoverFrame);
      hoverFrame = null;
      return;
    }
    // Schedule at most one hit test per animation frame, using the latest pointer.
    if (hoverFrame !== null) return;
    hoverFrame = requestAnimationFrame(() => {
      hoverFrame = null;
      if (!shiftPressed || !lastPointer) return;
      const {x, y} = lastPointer;
      const element = document.elementFromPoint(x, y);
      if (insidePopup(element) || isEditable(element)) return;
      const result = (isYouTube() ? captionHover(x, y) : null) || normalHover(x, y);
      if (!result?.word) {
        lastHoverKey = '';
        // Do not clear an existing result just because the pointer left the text.
        return;
      }
      const key = JSON.stringify([result.word, result.sentence]);
      if (key === lastHoverKey) return;
      lastHoverKey = key;
      paintHighlight(result);
      executeLookup(result.word, result.sentence);
    });
  });

  function selectionLookup(event) {
    if (insidePopup(event.target) || isEditable(event.target)) return;
    const selection = window.getSelection();
    const text = selection?.toString().trim();
    if (!text) return;
    const sentence = isYouTube() ? getYouTubeCaption() || getSentence() : getSentence();
    if (selection?.rangeCount) {
      const range = selection.getRangeAt(0).cloneRange();
      paintHighlight({range});
    }
    executeLookup(text, sentence);
  }
  document.addEventListener('mouseup', selectionLookup);
  // Mouseup already handles a double-click selection; do not issue a duplicate lookup.

  document.addEventListener('keydown', event => {
    if (event.key === 'Shift') shiftPressed = true;
    if (event.key === 'Escape') {clearInteraction(); return;}
    if (!popup || !insidePopup(document.activeElement) || isEditable(document.activeElement) || event.ctrlKey || event.altKey || event.metaKey || event.repeat) return;
    const key = event.key.toLowerCase();
    if (key === 'a') {event.preventDefault(); saveCurrentToAnki();}
    if (key === 's') {event.preventDefault(); if (popupData) speak(popupData.word);}
  });
  document.addEventListener('keyup', event => {
    if (event.key === 'Shift') {shiftPressed = false; if (hoverFrame !== null) cancelAnimationFrame(hoverFrame); hoverFrame = null; lastHoverKey = '';}
  });
  window.addEventListener('blur', () => {shiftPressed = false; if (hoverFrame !== null) cancelAnimationFrame(hoverFrame); hoverFrame = null; lastHoverKey = '';});
  document.addEventListener('click', event => {
    if (popup && !popup.contains(event.target)) clearInteraction();
  });
  // Reposition the overlay after scrolling or resizing, without editing site text.
  function refreshHighlight() {
    if (!activeRange) return;
    try {
      const range = activeRange.cloneRange();
      if (!range.startContainer.isConnected) {removeHighlight(); return;}
      paintHighlight({range});
    } catch {removeHighlight();}
  }
  window.addEventListener('scroll', refreshHighlight, {passive:true, capture:true});
  window.addEventListener('resize', refreshHighlight);
})();
