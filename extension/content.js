(() => {
  if (window.__easyReadV4Installed) return;
  window.__easyReadV4Installed = true;
  console.log('EasyRead V4 loaded');
  const CACHE_TTL=1800000, CACHE_MAX=300, STUDY_DELAY=500;
  const ANKI_KEY='easyread_anki_saved_v3', STUDY_KEY='easyread_v4_study', NOTE_KEY='easyread_v4_video_notes';
  const cache=new Map(), pending=new Map();
  const norm=s=>String(s||'').trim().toLowerCase().replace(/\s+/g,' ');
  const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const yt=()=>location.hostname==='youtube.com'||location.hostname.endsWith('.youtube.com');
  const editable=e=>!!e?.closest?.('input,textarea,select,[contenteditable],[role="textbox"]');
  const inUI=e=>!!e?.closest?.('#easyread-popup,#easyread-notebook');
  const storage=()=>!!globalThis.chrome?.storage?.local;
  let saved=new Set(),study={},notes={};
  let popup=null,popupData=null,popupSentence='',notebook=null;
  let shift=false,frame=null,lastPointer=null,lastHover='',seq=0,studyTimer=null;
  let overlay=null,activeRange=null,weakTimer=null,videoId=null;

  async function read(k,fallback){if(!storage())return fallback;try{const x=await chrome.storage.local.get(k);return x[k]??fallback;}catch{return fallback;}}
  async function write(k,v){if(storage())try{await chrome.storage.local.set({[k]:v});}catch(e){console.warn('[EasyRead storage]',e);}}
  Promise.all([read(ANKI_KEY,[]),read(STUDY_KEY,{}),read(NOTE_KEY,{})]).then(([a,b,c])=>{
    saved=new Set(Array.isArray(a)?a:[]);study=b&&typeof b==='object'?b:{};notes=c&&typeof c==='object'?c:{};
    refreshAnki();scheduleWeak();
  });
  function send(message){return new Promise(resolve=>{
    if(!globalThis.chrome?.runtime?.id){console.warn('[EasyRead] 拡張機能とページを再読み込みしてください');resolve(null);return;}
    try{chrome.runtime.sendMessage(message,r=>{if(chrome.runtime.lastError){console.warn(chrome.runtime.lastError.message);resolve(null);}else resolve(r??null);});}
    catch(e){console.warn(e);resolve(null);}
  });}
  function lookup(word,sentence){
    const key=JSON.stringify([norm(word),sentence||'']),hit=cache.get(key);
    if(hit&&Date.now()-hit.time<CACHE_TTL){cache.delete(key);cache.set(key,hit);return Promise.resolve(hit.data);}
    cache.delete(key);if(pending.has(key))return pending.get(key);
    const p=send({type:'lookup',word,sentence}).then(data=>{
      if(data?.word&&Array.isArray(data.senses)){cache.set(key,{data,time:Date.now()});while(cache.size>CACHE_MAX)cache.delete(cache.keys().next().value);}
      return data;
    }).finally(()=>pending.delete(key));pending.set(key,p);return p;
  }
  function speak(text){speechSynthesis.cancel();const u=new SpeechSynthesisUtterance(text);u.lang='en-US';speechSynthesis.speak(u);}
  function currentVideo(){if(!yt())return null;const id=new URL(location.href).searchParams.get('v');if(!id||!/^[\w-]{11}$/.test(id))return null;
    return {id,title:document.title.replace(/\s*-\s*YouTube\s*$/,''),url:`https://www.youtube.com/watch?v=${id}`,seconds:Math.floor(document.querySelector('video')?.currentTime||0)};
  }
  function recordStudy(word){const key=norm(word);if(!key)return;const old=study[key]||{count:0};study[key]={count:Math.min(9999,(old.count||0)+1),last:Date.now()};
    const keys=Object.keys(study);if(keys.length>1000)delete study[keys.sort((a,b)=>(study[a].last||0)-(study[b].last||0))[0]];
    write(STUDY_KEY,study);scheduleWeak();
  }
  function cancelStudy(){clearTimeout(studyTimer);studyTimer=null;}
  function scheduleStudy(word,id){cancelStudy();studyTimer=setTimeout(()=>{
    studyTimer=null;if(id!==seq||!popup?.isConnected||norm(popupData?.word)!==norm(word))return;
    recordStudy(word);
  },STUDY_DELAY);}
  function recordVideo(data,sentence,video){if(!video)return;const list=Array.isArray(notes[video.id]?.items)?notes[video.id].items:[];
    const item={word:data.word,sentence:sentence.slice(0,500),meaning:data.senses?.[0]?.meanings?.[0]||'',seconds:video.seconds,at:Date.now()};
    const i=list.findIndex(x=>norm(x.word)===norm(item.word)&&x.sentence===item.sentence);
    if(i>=0)list[i]=item;else list.unshift(item);
    notes[video.id]={title:video.title,url:video.url,items:list.slice(0,200)};
    const ids=Object.keys(notes);if(ids.length>60)delete notes[ids[0]];
    write(NOTE_KEY,notes);renderNotebook();
  }
  async function saveHistory(word){const key=`history_${location.hostname}`,history=await read(key,[]);await write(key,[...new Set([word,...(Array.isArray(history)?history:[])])].slice(0,30));}
  function clearHighlight(){overlay?.remove();overlay=null;activeRange=null;}
  function paint(range){clearHighlight();if(!range)return;let rects;
    try{rects=[...range.getClientRects()].filter(r=>r.width>0&&r.height>0);}catch{return;}
    if(!rects.length)return;const layer=document.createElement('div');layer.id='easyread-active-highlight';
    Object.assign(layer.style,{position:'fixed',inset:'0',pointerEvents:'none',zIndex:'2147483645'});
    for(const r of rects){const m=document.createElement('div');Object.assign(m.style,{position:'absolute',left:`${r.left}px`,top:`${r.top}px`,width:`${r.width}px`,height:`${r.height}px`,background:'rgba(75,165,255,.42)',borderRadius:'3px'});layer.appendChild(m);}
    document.body.appendChild(layer);overlay=layer;activeRange=range.cloneRange();
  }
  function closePopup(){cancelStudy();popup?.remove();popup=null;popupData=null;popupSentence='';}
  function clearInteraction(){if(frame!==null)cancelAnimationFrame(frame);frame=null;++seq;lastHover='';clearHighlight();closePopup();}
  function refreshAnki(){if(!popup||!popupData)return;const b=popup.querySelector('#easyread-anki-btn');if(!b)return;
    const done=saved.has(norm(popupData.word));b.textContent=done?'✅ Anki登録済み':'Ankiに保存';b.disabled=done;
  }
  async function saveAnki(){if(!popup||!popupData)return;const data=popupData,sentence=popupSentence,b=popup.querySelector('#easyread-anki-btn');if(!b||b.disabled)return;
    b.disabled=true;b.textContent='保存中...';const result=await send({type:'anki',data:{word:data.word,meaning:data.senses?.[0]?.meanings?.[0]||'',sentence}});
    if(result?.status==='ok'){saved.add(norm(data.word));await write(ANKI_KEY,[...saved]);if(popupData===data)refreshAnki();scheduleWeak();}
    else if(popupData===data){b.disabled=false;b.textContent='保存失敗・再試行';}
  }
  function explanation(data,sentence){const phrase=String(data.word||''),type=data.senses?.[0]?.type_ja||data.senses?.[0]?.type||'',meaning=data.senses?.[0]?.meanings?.[0]||'';
    if(!meaning)return '辞書情報がありません。';
    if(phrase.includes(' '))return `「${phrase}」は${type?type+'として':'ひとまとまりの表現として'}辞書に登録されています。意味は「${meaning}」です。${norm(sentence).includes(norm(phrase))?'検索した文にもこの表現が含まれています。':'文脈検索でこの表現が返されました。'}`;
    return `辞書では${type?type+'として':''}「${meaning}」と説明されています。細かな文法的理由は既存APIだけでは確定できません。`;
  }
  async function showPopup(data,sentence,video){const history=await read(`history_${location.hostname}`,[]);closePopup();
    const el=document.createElement('div');el.id='easyread-popup';el.tabIndex=0;
    const senses=Array.isArray(data.senses)?data.senses:[],examples=Array.isArray(data.examples)?data.examples:[];
    // Use the backend's spaCy inflection result; never guess from spelling.
    const inflection=data.inflection;
    const inflectionHTML=(inflection && typeof inflection.form==='string' && inflection.form.trim() && norm(inflection.form)!==norm(data.word))
      ? `<div style="font-size:14px;color:#555;margin-bottom:5px;overflow-wrap:anywhere"><strong>${esc(inflection.form)}</strong>：${esc(inflection.kind_ja || inflection.kind || '活用形')}</div>`
      : '';
    el.innerHTML=`${inflectionHTML}<div style="display:flex;justify-content:space-between;align-items:center;gap:8px"><strong style="font-size:22px;overflow-wrap:anywhere">${esc(data.word)}</strong><button type="button" id="easyread-speak">🔊</button></div>
      ${data.ai_generated?'<div style="color:#2457a6;font-size:12px">✨ AI生成データを含みます</div>':''}
      ${data.word.includes(' ')?'<div style="color:#2457a6;font-size:12px"></div>':''}<hr>
      ${senses.map(s=>`<div style="margin-bottom:12px"><strong>${esc(s.type)}${s.type_ja?' / '+esc(s.type_ja):''}</strong><ul>${(s.meanings||[]).map(m=>`<li>${esc(m)}</li>`).join('')}</ul></div>`).join('')}
      ${examples.length?'<hr><strong>例文</strong>'+examples.map(e=>`<div style="margin:8px 0"><div>${esc(e.english)}</div><div style="color:#666">${esc(e.japanese)}</div></div>`).join(''):''}
      <details style="margin:12px 0"><summary style="cursor:pointer;font-weight:bold">この文での意味を確認</summary><p style="background:#f5f5f5;padding:9px;border-radius:6px">${esc(explanation(data,sentence))}</p><small>辞書情報に基づく説明です。新しいAI解説ではありません。</small></details>
      <button type="button" id="easyread-anki-btn" style="width:100%;padding:9px;cursor:pointer">Ankiに保存</button>
      ${video?'<button type="button" id="easyread-notes-btn" style="width:100%;padding:9px;margin-top:8px;cursor:pointer">この動画の学習ノート</button>':''}
      ${Array.isArray(history)&&history.length?'<hr><strong>最近調べた表現</strong><div id="easyread-history"></div>':''}
      <div style="font-size:11px;color:#666;margin-top:10px">ポップアップ内で A: Anki / S: 発音 / Esc: 閉じる</div>`;
    Object.assign(el.style,{position:'fixed',right:'20px',bottom:'20px',width:'min(380px,calc(100vw - 40px))',maxHeight:'min(500px,calc(100vh - 40px))',boxSizing:'border-box',overflowY:'auto',overscrollBehavior:'contain',background:'#fff',color:'#000',padding:'15px',borderRadius:'10px',border:'1px solid #ccc',boxShadow:'0 4px 15px rgba(0,0,0,.25)',zIndex:'2147483647',fontFamily:'Arial,sans-serif',fontSize:'14px',lineHeight:'1.5'});
    for(const name of ['mousedown','mouseup','click','dblclick','wheel'])el.addEventListener(name,e=>e.stopPropagation(),{passive:name==='wheel'});
    el.addEventListener('mouseenter',()=>{if(frame!==null)cancelAnimationFrame(frame);frame=null;});
    document.body.appendChild(el);popup=el;popupData=data;popupSentence=sentence;
    el.querySelector('#easyread-speak').addEventListener('click',()=>speak(data.word));
    el.querySelector('#easyread-anki-btn').addEventListener('click',saveAnki);
    el.querySelector('#easyread-notes-btn')?.addEventListener('click',openNotebook);refreshAnki();
    const box=el.querySelector('#easyread-history');if(box&&Array.isArray(history)){
      let expanded=false;const render=()=>{box.replaceChildren();for(const word of (expanded?history:history.slice(0,3))){
        const b=document.createElement('button');b.type='button';b.textContent=word;Object.assign(b.style,{display:'block',border:'none',background:'transparent',color:'#06c',cursor:'pointer',padding:'4px 0'});
        b.addEventListener('click',()=>executeLookup(word,word));box.appendChild(b);
      }if(!expanded&&history.length>3){const b=document.createElement('button');b.type='button';b.textContent='さらに見る';b.addEventListener('click',()=>{expanded=true;render();});box.appendChild(b);}};render();
    }
  }

  // Find the returned dictionary phrase in the original visible text. The
  // hovered word must be part of the match to avoid highlighting another occurrence.
  const irregular={ran:'run',running:'run',went:'go',gone:'go',took:'take',taken:'take',gave:'give',given:'give',got:'get',gotten:'get',made:'make',came:'come',brought:'bring',thought:'think',found:'find',felt:'feel',kept:'keep',held:'hold',stood:'stand',sat:'sit',saw:'see',seen:'see',wrote:'write',written:'write',put:'put',set:'set'};
  function lemma(w){w=norm(w);if(irregular[w])return irregular[w];if(w.endsWith('ies')&&w.length>4)return w.slice(0,-3)+'y';
    if(w.endsWith('ing')&&w.length>5){let b=w.slice(0,-3);if(b.length>2&&b.at(-1)===b.at(-2))b=b.slice(0,-1);return b;}
    if(w.endsWith('ed')&&w.length>4){let b=w.slice(0,-2);if(b.length>2&&b.at(-1)===b.at(-2))b=b.slice(0,-1);return b;}
    if(w.endsWith('es')&&w.length>4)return w.slice(0,-2);if(w.endsWith('s')&&w.length>3)return w.slice(0,-1);return w;
  }
  function equivalent(actual,expected){actual=norm(actual);expected=norm(expected);if(actual===expected)return true;
    if(irregular[actual]===expected)return true;
    const base=lemma(actual);
    return base===expected||base+'e'===expected||base+'y'===expected;
  }
  function phraseRange(result,phrase){
    if(!result?.range||!phrase?.includes(' '))return null;
    const anchor=result.range.startContainer,root=anchor.parentElement?.closest('.ytp-caption-window-container')||anchor.parentElement?.closest('p,li,blockquote,div,span,h1,h2,h3,h4,td');
    if(!root||inUI(root))return null;
    const walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT,{acceptNode(n){return n.parentElement?.closest('script,style,button,[contenteditable],#easyread-popup')?NodeFilter.FILTER_REJECT:NodeFilter.FILTER_ACCEPT;}});
    const tokens=[];let node;
    while((node=walker.nextNode())&&tokens.length<400){for(const m of (node.textContent||'').matchAll(/[A-Za-z]+(?:'[A-Za-z]+)?/g))tokens.push({text:m[0],node,start:m.index,end:m.index+m[0].length});}
    const expected=phrase.match(/[A-Za-z]+(?:'[A-Za-z]+)?/g)||[];if(expected.length<2)return null;
    for(let i=0;i<=tokens.length-expected.length;i++){
      const part=tokens.slice(i,i+expected.length);
      if(!part.every((t,j)=>equivalent(t.text,expected[j])))continue;
      const contains=part.some(t=>t.node===anchor&&t.start<=result.range.startOffset&&t.end>=result.range.endOffset);
      if(!contains)continue;
      const range=document.createRange();range.setStart(part[0].node,part[0].start);range.setEnd(part.at(-1).node,part.at(-1).end);
      return range;
    }
    return null;
  }
  async function executeLookup(word,sentence='',hover=null){word=String(word||'').trim();if(!word||word.length>100)return;
    const id=++seq;cancelStudy();const data=await lookup(word,sentence);if(id!==seq||!data)return;
    // Highlight the phrase only after the backend confirms its dictionary entry.
    if(hover?.range){const phrase=phraseRange(hover,data.word);paint(phrase||hover.range);}
    await saveHistory(data.word);if(id!==seq)return;
    const video=currentVideo();recordVideo(data,sentence,video);
    await showPopup(data,sentence,video);
    if(id!==seq){closePopup();return;}
    scheduleStudy(data.word,id);
  }
  function getSentence(){const s=window.getSelection();if(!s?.rangeCount)return '';const n=s.getRangeAt(0).commonAncestorContainer,e=n.nodeType===Node.ELEMENT_NODE?n:n.parentElement;return e?.innerText||e?.textContent||'';}
  function caption(){return [...document.querySelectorAll('.ytp-caption-segment')].map(e=>e.textContent||'').join(' ').replace(/\s+/g,' ').trim();}
  function bounds(text,offset){if(!text||!Number.isFinite(offset))return null;let a=Math.max(0,Math.min(offset,text.length)),b=a;
    while(a>0&&/[A-Za-z'-]/.test(text[a-1]))a--;while(b<text.length&&/[A-Za-z'-]/.test(text[b]))b++;
    while(a<b&&/[-']/.test(text[a]))a++;while(b>a&&/[-']/.test(text[b-1]))b--;return b>a?{word:text.slice(a,b),a,b}:null;
  }
  function caretAt(x,y){const p=document.caretPositionFromPoint?.(x,y);if(p)return{node:p.offsetNode,offset:p.offset};const r=document.caretRangeFromPoint?.(x,y);return r?{node:r.startContainer,offset:r.startOffset}:null;}
  function captionHover(x,y){for(const segment of document.querySelectorAll('.ytp-caption-segment')){const box=segment.getBoundingClientRect();if(x<box.left||x>box.right||y<box.top||y>box.bottom)continue;
    const walker=document.createTreeWalker(segment,NodeFilter.SHOW_TEXT);let node;
    while((node=walker.nextNode())){const text=node.textContent||'';for(let i=0;i<text.length;i++){
      if(!/[A-Za-z]/.test(text[i]))continue;const r=document.createRange();r.setStart(node,i);r.setEnd(node,i+1);const rect=r.getBoundingClientRect();
      if(x>=rect.left&&x<=rect.right&&y>=rect.top&&y<=rect.bottom){const b=bounds(text,i);if(!b)return null;
        const range=document.createRange();range.setStart(node,b.a);range.setEnd(node,b.b);return{word:b.word,sentence:caption(),range};}
    }}}
    return null;
  }
  function normalHover(x,y){const p=caretAt(x,y);if(!p||p.node.nodeType!==Node.TEXT_NODE)return null;const text=p.node.textContent||'',b=bounds(text,p.offset);if(!b)return null;
    const range=document.createRange();range.setStart(p.node,b.a);range.setEnd(p.node,b.b);
    if(![...range.getClientRects()].some(r=>x>=r.left-2&&x<=r.right+2&&y>=r.top-2&&y<=r.bottom+2))return null;
    return{word:b.word,sentence:p.node.parentElement?.innerText||text,range};
  }
  document.addEventListener('mousemove',e=>{lastPointer={x:e.clientX,y:e.clientY};if(!shift)return;
    if(inUI(e.target)){if(frame!==null)cancelAnimationFrame(frame);frame=null;return;}
    if(frame!==null)return;frame=requestAnimationFrame(()=>{frame=null;if(!shift||!lastPointer)return;
      const{x,y}=lastPointer,el=document.elementFromPoint(x,y);if(inUI(el)||editable(el))return;
      const result=(yt()?captionHover(x,y):null)||normalHover(x,y);if(!result?.word){lastHover='';return;}
      const key=JSON.stringify([result.word,result.sentence]);if(key===lastHover)return;
      lastHover=key;paint(result.range);executeLookup(result.word,result.sentence,result);
    });
  });
  document.addEventListener('mouseup',e=>{if(inUI(e.target)||editable(e.target))return;
    const selection=window.getSelection(),text=selection?.toString().trim();if(!text||text.length>100)return;
    const sentence=yt()?caption()||getSentence():getSentence();if(selection.rangeCount)paint(selection.getRangeAt(0).cloneRange());
    executeLookup(text,sentence);
  });
  document.addEventListener('keydown',e=>{if(e.key==='Shift')shift=true;if(e.key==='Escape'){clearInteraction();closeNotebook();return;}
    if(!popup||!inUI(document.activeElement)||editable(document.activeElement)||e.ctrlKey||e.altKey||e.metaKey||e.repeat)return;
    if(e.key.toLowerCase()==='a'){e.preventDefault();saveAnki();}if(e.key.toLowerCase()==='s'){e.preventDefault();if(popupData)speak(popupData.word);}
  });
  function stopShift(){shift=false;if(frame!==null)cancelAnimationFrame(frame);frame=null;lastHover='';}
  document.addEventListener('keyup',e=>{if(e.key==='Shift')stopShift();});window.addEventListener('blur',stopShift);
  document.addEventListener('click',e=>{if(popup&&!popup.contains(e.target)&&!inUI(e.target))clearInteraction();});
  function refreshHighlight(){if(!activeRange)return;try{const r=activeRange.cloneRange();if(!r.startContainer.isConnected){clearHighlight();return;}paint(r);}catch{clearHighlight();}}
  window.addEventListener('scroll',refreshHighlight,{passive:true,capture:true});window.addEventListener('resize',refreshHighlight);

  const WEAK_NAME='easyread-weak';
  function scheduleWeak(){clearTimeout(weakTimer);weakTimer=setTimeout(renderWeak,500);}
  function renderWeak(){if(!globalThis.CSS?.highlights||typeof Highlight==='undefined')return;
    const weak=Object.keys(study).filter(k=>study[k].count>=3&&!saved.has(k)).sort((a,b)=>b.length-a.length).slice(0,40);
    CSS.highlights.delete(WEAK_NAME);if(!weak.length||!document.body)return;
    const ranges=[],walker=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT,{acceptNode(n){const e=n.parentElement;
      return !e||e.closest('script,style,noscript,textarea,input,[contenteditable],#easyread-popup,#easyread-notebook,.ytp-caption-window-container')||!n.textContent?.trim()?NodeFilter.FILTER_REJECT:NodeFilter.FILTER_ACCEPT;
    }});let node,visited=0;
    while((node=walker.nextNode())&&visited++<2000&&ranges.length<150){const text=node.textContent||'';if(text.length>3000)continue;const lower=text.toLowerCase();
      for(const phrase of weak){let start=0,index;while((index=lower.indexOf(phrase,start))!==-1&&ranges.length<150){start=index+phrase.length;
        if((index>0&&/[a-z'-]/i.test(text[index-1]))||(start<text.length&&/[a-z'-]/i.test(text[start])))continue;
        const r=document.createRange();r.setStart(node,index);r.setEnd(node,start);ranges.push(r);
      }}
    }
    if(ranges.length)CSS.highlights.set(WEAK_NAME,new Highlight(...ranges));
  }
  const style=document.createElement('style');style.textContent='::highlight(easyread-weak){background-color:rgba(255,205,65,.45);color:inherit}';(document.head||document.documentElement).appendChild(style);
  const observer=new MutationObserver(scheduleWeak);observer.observe(document.documentElement,{childList:true,subtree:true});

  function closeNotebook(){notebook?.remove();notebook=null;}
  function openNotebook(){if(!yt())return;closeNotebook();notebook=document.createElement('aside');notebook.id='easyread-notebook';
    Object.assign(notebook.style,{position:'fixed',top:'70px',right:'20px',width:'min(420px,calc(100vw - 40px))',maxHeight:'min(70vh,650px)',overflowY:'auto',background:'#fff',color:'#111',padding:'16px',border:'1px solid #ccc',borderRadius:'10px',boxShadow:'0 4px 20px #0005',zIndex:'2147483647',fontFamily:'Arial,sans-serif',fontSize:'14px'});
    for(const type of ['mousedown','mouseup','click','dblclick','wheel'])notebook.addEventListener(type,e=>e.stopPropagation(),{passive:type==='wheel'});
    document.body.appendChild(notebook);renderNotebook();
  }
  function renderNotebook(){if(!notebook)return;const video=currentVideo(),items=video?(notes[video.id]?.items||[]):[];notebook.replaceChildren();
    const header=document.createElement('div');header.style.cssText='display:flex;justify-content:space-between;align-items:center;gap:8px';
    const title=document.createElement('strong');title.textContent='この動画の学習ノート';const close=document.createElement('button');close.type='button';close.textContent='✕';close.addEventListener('click',closeNotebook);
    header.append(title,close);notebook.appendChild(header);const count=document.createElement('p');count.textContent=`検索した表現: ${items.length}件（最大200件）`;notebook.appendChild(count);
    if(!items.length){const p=document.createElement('p');p.textContent='この動画で表現を検索すると、ここに保存されます。';notebook.appendChild(p);return;}
    for(const item of items){const row=document.createElement('div');row.style.cssText='border-top:1px solid #ddd;padding:10px 0';
      const b=document.createElement('button');b.type='button';b.style.cssText='color:#06c;background:none;border:none;cursor:pointer;font-weight:bold;padding:0;text-align:left';
      b.textContent=`${item.word}  (${Math.floor(item.seconds/60)}:${String(item.seconds%60).padStart(2,'0')})`;
      b.addEventListener('click',()=>{const v=document.querySelector('video');if(v)v.currentTime=item.seconds;else if(video)location.href=`${video.url}&t=${item.seconds}s`;});
      const meaning=document.createElement('div');meaning.textContent=item.meaning;const context=document.createElement('small');context.textContent=item.sentence;
      row.append(b,meaning,context);notebook.appendChild(row);
    }
    const exportButton=document.createElement('button');exportButton.type='button';exportButton.textContent='TSVで書き出す';exportButton.style.cssText='padding:8px;margin-top:10px;cursor:pointer';
    exportButton.addEventListener('click',()=>{const clean=s=>String(s||'').replace(/[\t\r\n]+/g,' ');
      const tsv=['Expression\tMeaning\tContext\tVideoURL',...items.map(x=>[x.word,x.meaning,x.sentence,`${video.url}&t=${x.seconds}s`].map(clean).join('\t'))].join('\n');
      const blob=new Blob(['\uFEFF'+tsv],{type:'text/tab-separated-values;charset=utf-8'}),url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=`EasyRead_${video.id}.tsv`;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
    });notebook.appendChild(exportButton);
  }
  setInterval(()=>{const id=currentVideo()?.id||null;if(id!==videoId){videoId=id;closeNotebook();}},2000);
})();