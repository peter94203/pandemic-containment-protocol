(() => {
  const panel = document.createElement('article');
  panel.className = 'decision item-panel'; panel.hidden = true;
  document.querySelector('#game')?.appendChild(panel);
  let state = null, info = null;
  async function identity() { const playerId = sessionStorage.getItem('pandemic-player-id'); if (!playerId) return null; const r = await fetch('/api/identity', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ playerId }) }); return r.ok ? r.json() : null; }
  async function use(itemInstanceId, target) { const playerId = sessionStorage.getItem('pandemic-player-id'); const r = await fetch('/api/use-item', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ playerId, itemInstanceId, target }) }); const body = await r.json(); if (!r.ok) throw Error(body.error || '物資未能使用'); }
  function unresolved() { return info.samples.filter(s => !s.eliminated && !s.drugNeutralized); }
  function render() {
    if (!info?.inventory?.length) { panel.hidden = true; return; }
    panel.hidden = false;
    panel.innerHTML = `<h3>私人物資庫</h3><p>物資僅你可見；選擇一項後確認使用。</p>${info.inventory.map(item => `<div class="item"><b>${item.title}</b><small>${item.description}</small>${controls(item)}</div>`).join('')}`;
    panel.querySelectorAll('[data-use]').forEach(button => button.onclick = async () => { try { if (!confirm(`確定要使用「${button.dataset.title}」嗎？`)) return; await use(button.dataset.use, button.dataset.target ? JSON.parse(button.dataset.target) : undefined); info = await identity(); render(); } catch (e) { alert(e.message); } });
  }
  function controls(item) {
    if (['antibiotic','virus-vaccine','antiparasitic','broad-neutralizer'].includes(item.id)) return `<button class="btn" data-use="${item.instanceId}" data-title="${item.title}">立即中和最高危險樣本</button>`;
    if (item.id === 'golden-containment') { const markets = state?.markets.filter(m => m.sample && m.status === 'active') || []; return markets.length ? markets.map(m => `<button class="choice" data-use="${item.instanceId}" data-title="${item.title}" data-target="${m.id}">直接收容 ${String.fromCharCode(64 + m.id)}：${m.sample.hiddenType ? '機密樣本' : m.sample.code}</button>`).join('') : '<small>僅能在開放期間、提交決策前使用。</small>'; }
    if (item.id === 'unlock-serum') { const locked = info.samples.filter(s => s.hostLock); return locked.length ? locked.map(s => `<button class="choice" data-use="${item.instanceId}" data-title="${item.title}" data-target='"${s.id}"'>解除 ${s.code} 的鎖定</button>`).join('') : '<small>目前沒有遭鎖定的樣本。</small>'; }
    const cards = unresolved(); const pairs=[];
    for(let i=0;i<cards.length;i++) for(let j=i+1;j<cards.length;j++) { const a=cards[i],b=cards[j]; const valid=item.id==='synthetic-antigen' ? a.type!==b.type&&a.sequenceRisk===b.sequenceRisk : a.type===b.type&&Math.abs(a.sequenceRisk-b.sequenceRisk)===2; if(valid)pairs.push([a,b]); }
    return pairs.length ? pairs.map(([a,b]) => `<button class="choice" data-use="${item.instanceId}" data-title="${item.title}" data-target='${JSON.stringify([a.id,b.id])}'>消除 ${a.code} ＋ ${b.code}</button>`).join('') : '<small>目前沒有符合條件的樣本組合。</small>';
  }
  const es = sharedEvents(); es.onmessage = async e => { state = JSON.parse(e.data); if (!sessionStorage.getItem('pandemic-player-id')) return; info = await identity(); render(); };
})();
