(() => {
  const panel = document.createElement('article'); panel.className = 'decision crown-panel'; panel.hidden = true;
  document.querySelector('#game')?.appendChild(panel);
  let state = null, info = null;
  async function identity() { const playerId=localStorage.getItem('pandemic-player-id'); if(!playerId)return null; const r=await fetch('/api/identity',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({playerId})}); return r.ok?r.json():null; }
  async function render() {
    if (!info || info.crown !== 'records-manipulator' || info.revealed || !['active','between'].includes(state?.phase)) { panel.hidden=true; return; }
    const candidates=state.players.filter(p=>info.allies.includes(p.name));
    panel.hidden=false; panel.innerHTML=`<h3>內部接應者｜滅證行動</h3><p>選擇另一位非法研究集團成員同伴，移除其 2 點檢舉紀錄。使用後本輪與接下來兩輪不能再使用。</p>${candidates.map(p=>`<button class="choice" data-target="${p.id}">對 ${esc(p.name)} 使用滅證行動（目前 ${p.reports} 點）</button>`).join('')||'<p class="waiting">目前沒有符合條件的目標。</p>'}`;
    panel.querySelectorAll('[data-target]').forEach(btn=>btn.onclick=async()=>{if(!confirm('確定要使用滅證行動嗎？'))return;const r=await fetch('/api/crown-action',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({playerId:localStorage.getItem('pandemic-player-id'),targetId:btn.dataset.target})});const d=await r.json();if(!r.ok)alert(d.error||'行動失敗');else{info=await identity();render();}});
  }
  const es=new EventSource('/events');es.onmessage=async e=>{state=JSON.parse(e.data);info=await identity();render();};
})();
