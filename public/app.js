const $ = (selector) => document.querySelector(selector);
// All player modules share the same per-tab credential, including private identity requests.
const originalFetch = window.fetch.bind(window);
window.fetch = async function(input, options = {}) {
  const url = new URL(typeof input === 'string' ? input : input.url, location.href);
  const isPlayerRequest = url.origin === location.origin && /^\/api\/(identity|preview|submit|confirm|report|use-item|crown-action|skill|evil-message)$/.test(url.pathname);
  if (isPlayerRequest) {
    const headers = new Headers(options.headers);
    headers.set('X-Player-Token', sessionStorage.getItem('pandemic-player-token') || '');
    options = { ...options, headers };
  }
  const response = await originalFetch(input, options);
  if (isPlayerRequest && response.status === 401 && sessionStorage.getItem('pandemic-player-id')) {
    sessionStorage.removeItem('pandemic-player-id'); sessionStorage.removeItem('pandemic-player-token');
    location.replace('/player.html?recover=1');
  }
  return response;
};
const liveSubscribers = [];
let liveConnection = null, lastLiveEvent = null;
function sharedEvents(){
  const subscriber = { onmessage: null }; liveSubscribers.push(subscriber);
  if(!liveConnection){liveConnection=new EventSource('/events');liveConnection.onmessage=event=>{lastLiveEvent=event;liveSubscribers.forEach(item=>item.onmessage?.(event));};}
  if(lastLiveEvent)queueMicrotask(()=>subscriber.onmessage?.(lastLiveEvent));
  return subscriber;
}
let latest = null;
function esc(value){return String(value).replace(/[&<>'"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;',"'":'&#39;','"':'&quot;'}[c]));}
function sampleChips(samples){return samples.length ? `<div class="chips">${samples.map(s=>`<span class="chip ${s.eliminated?'eliminated':''} ${s.naturalMutation?'natural-mutation':''} ${s.sabotaged?'sabotaged':''} ${s.drugNeutralized?'drug-neutralized':''}">${esc(s.typeLabel||s.type)}｜${esc(s.code)} <span class="risk">−${s.risk}</span>${s.eliminated?' ✓已消除':''}${s.drugNeutralized?' 💉已中和':''}${s.naturalMutation?' ☣變異':''}${s.sabotaged?' ⚠破壞':''}${s.locked?' 🔒鎖定':''}</span>`).join('')}</div>` : '<span class="mono">無樣本</span>';}
function renderMarkets(state, root){root.innerHTML=state.markets.length?state.markets.map(m=>{const hidden=m.sample.hiddenType,alerts=[m.sample.naturalMutation?'☣ 變異｜本次無人收容會額外失控 +1':'',m.sample.sabotaged?'⚠ 內部破壞｜危險 +30、不可減傷、不可消除':'',m.sample.noReduction&&!m.sample.sabotaged?'⚠ 已變異／不可減傷':'',m.sample.locked?'🔒 宿主鎖定／不可消除':''].filter(Boolean).join('　'),style=m.sample.naturalMutation?'border:3px solid #d948ff;background:#3b1048;box-shadow:0 0 18px #d948ff88':m.sample.sabotaged?'border:3px solid #ff667a;background:#49101a':'';return `<article class="market panel ${m.status}" data-type="${esc(m.sample.type)}" style="${style}"><div class="market-head"><span>樣本轉運站 ${String.fromCharCode(64+m.id)}</span><span>${m.status==='active'?'開放收容':'已收容'}</span></div><div class="mono">${hidden?'機密樣本':`${esc(m.sample.typeLabel)}樣本`}</div><div class="sample">${esc(m.sample.code)} ${hidden?'<span class="risk">危險係數：機密</span>':`<span class="risk">−${m.sample.risk}</span>`}</div>${alerts?`<div class="error">${alerts}</div>`:''}${m.supply?`<div class="supply">物資競標：<b>${esc(m.supply.title)}</b><small>${esc(m.supply.description)}</small></div>`:''}<div class="pot">收容補助金：${m.pot} 點</div><div class="turn">${m.status==='active'?'等待全場決策':`樣本歸屬：${esc(m.winnerName)}`}</div></article>`}).join(''):'<p class="waiting">樣本轉運站尚未開放。</p>';}
function renderRanking(state, root){root.innerHTML=state.players.map((p,i)=>`<div class="row"><b>#${i+1}</b><div><strong>${esc(p.name)}</strong>${p.publicCrown?`<div class="crown">${p.publicCrown}｜公共衛生陣營已確認</div>`:''}${p.revealed?`<div class="error">已公開：${p.faction==='evil'?'非法研究集團':'公共衛生陣營'}｜${esc(p.role)}</div>`:''}<small class="mono">持有樣本</small>${sampleChips(p.samples)}</div><span class="resource">◎${p.resources}</span><span class="score">${p.score}</span></div>`).join('')||'<p class="waiting">尚無實驗室加入。</p>';}
function watch(onUpdate){const eventSource=sharedEvents();eventSource.onmessage=e=>{latest=JSON.parse(e.data);onUpdate(latest);};}
async function post(url, body={}, extraHeaders={}){const res=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json',...extraHeaders},body:JSON.stringify(body)});const data=await res.json();if(!res.ok)throw new Error(data.error||'操作失敗');return data;}
