function specimenCode(value){return String(value||'').replace(/[αβ]/g,'');}
function effectBadges(s){
  if(!s || s.hiddenType)return '';
  const badges=[];
  if(s.naturalMutation)badges.push(['mutation','⌬','變異樣本','滯留額外風險 +1']);
  if(s.sabotaged)badges.push(['sabotage','⚡','內部破壞者影響','危險 +30 · 無法減傷或處理']);
  else if(s.noReduction)badges.push(['engineer','⌬','變異工程師影響','危險 +10 · 無法減傷']);
  if(s.hostLock)badges.push(['locked','⬡','失控宿主影響','樣本鎖定 · 無法處理']);
  else if(s.locked&&!s.sabotaged)badges.push(['locked','⬡','樣本鎖定','無法處理']);
  if(s.reductionNote&&!s.noReduction)badges.push(['shield','⛨',s.reductionNote.split('｜')[0],s.reductionNote.split('｜')[1]||'危險已調整']);
  if(s.drugNeutralized)badges.push(['shield','✚',s.drugNote||'醫療物資','已中和 · 不計危險']);
  return badges.map(([style,icon,title,detail])=>`<div class="effect-badge ${style}"><span class="effect-icon">${icon}</span><span><b>${esc(title)}</b><small>${esc(detail)}</small></span></div>`).join('');
}
function itemArtwork(item){return item?.id==='golden-containment'?'permit':item?.id==='unlock-serum'?'sealed':'medicine';}
function marketCard(m){
  const s=m.sample,item=m.supply,isSupply=!s,type=isSupply?itemArtwork(item):s.hiddenType?'sealed':s.type;
  const title=isSupply?item?.title||'研究物資':s.hiddenType?'機密資訊':`${specimenCode(s.code)} ${s.typeLabel}`;
  return `<article class="specimen-card ${m.status} ${isSupply?'supply-card':''} ${s?.naturalMutation?'mutated':''} ${s?.sabotaged?'damaged':''}" data-type="${type}">
    <header class="card-heading"><span class="station-letter">${String.fromCharCode(64+m.id)}</span><h3>${esc(title)}</h3><span class="card-status">${m.status==='sold'?'已分配':isSupply?'物資':'樣本'}</span></header>
    <div class="card-scene"><div class="specimen-art art-${type}" aria-hidden="true"></div>${isSupply?'<div class="auction-seal">秘密<br>競標</div>':`<div class="danger-number"><small>危險係數</small><strong>${s.hiddenType?'？':s.drugNeutralized||s.eliminated?'0':'−'+s.risk}</strong></div>`}<div class="card-effects">${effectBadges(s)}</div></div>
    ${isSupply?`<div class="item-description">${esc(item?.description||'')}</div>`:''}
    <footer class="card-footer">${m.status==='sold'?`<span>✓ ${isSupply?'得標':'已收容'}：${esc(m.winnerName||'—')}</span>${isSupply?`<b>◎ ${m.winningBid||0}</b>`:''}`:isSupply?'<span>獨立物資 · 出價最高者取得</span>':`<span>⚗ 收容補助金</span><b>◎ ${m.pot}</b>`}</footer>
  </article>`;
}
renderMarkets=function(state,root){root.innerHTML=state.markets.length?state.markets.map(marketCard).join(''):'<div class="empty-stations">⌬<p>等待樣本轉運站開放</p><small>玩家加入並確認身份後，即可啟動收容協議。</small></div>';};
