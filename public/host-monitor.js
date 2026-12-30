(() => {
  const panel = document.createElement('section');
  panel.className = 'panel rankings'; panel.style.marginTop = '18px';
  document.querySelector('.app')?.appendChild(panel);
  const recoveryPanel = document.createElement('section');
  recoveryPanel.className = 'panel'; recoveryPanel.style.marginTop = '18px';
  recoveryPanel.innerHTML = '<h2>玩家連線恢復（僅主持人可見）</h2><p>在下方玩家列按「產生恢復碼」，確認本人後私下告知。恢復碼五分鐘內有效、只能用一次；再次產生會作廢上一組。請勿將主持人畫面投影。</p><p id="hostRecoveryResult" class="mono" role="status">尚未產生恢復碼。</p>';
  panel.before(recoveryPanel);
  async function refresh() {
    const key = localStorage.getItem('pandemic-host-key');
    if (!key) { panel.innerHTML = '<p class="waiting">輸入主持人密鑰並開始遊戲後，監控面板會顯示。</p>'; return; }
    const response = await fetch('/api/host/state',{headers:{'X-Host-Key':key}});
    if (!response.ok) return;
    const state = await response.json();
    const delayed = state.delayedEffects?.length ? `<p>延遲異常：${state.delayedEffects.map(x=>`${x.sourceName || '未知'} → 第 ${x.dueRound} 輪 +${x.amount}`).join('；')}</p>` : '<p>延遲異常：無</p>';
    const result = state.result ? `<h2>${state.result.winningFaction==='evil'?'非法研究集團勝利':'公共衛生陣營勝利'}</h2>${state.result.scores.map((player,index)=>`<div class="row"><b>#${index+1}</b><span>${player.name}｜${player.faction==='evil'?'非法研究集團':'公共衛生陣營'} ${player.role}</span><span>${player.base}+${player.adjustment.total}+${player.bonus}=${player.total}</span></div>`).join('')}` : `<button class="btn danger" id="finalizeGame">強制提前結算（鎖定疫情風險指數）</button><p class="host-note">可在樣本轉運站進行中使用；尚未收容的樣本不計入任何玩家持有物。</p>`;
    const canRemove = state.phase === 'lobby' || state.phase === 'identity';
    panel.innerHTML = `<h2>主持人私有監控｜疫情風險指數 ${state.outbreak}</h2>${canRemove?'<p>尚未開啟分配所：可移除已離線、無法確認身份的玩家。</p>':''}${delayed}${state.players.map(player=>`<div class="row"><b>${player.name}</b><span>${player.faction==='evil'?'非法研究集團':'公共衛生陣營'}｜${player.role}</span><span>確認:${player.confirmed?'✓':'—'}｜舉報:${player.reports}</span><span>${player.actions?JSON.stringify(player.actions):'未送出'}</span>${canRemove?`<button class="choice" data-remove="${player.id}">移除</button>`:''}</div>`).join('')}${result}`;
    const rows = panel.querySelectorAll('.row');
    (state.result ? state.result.scores : state.players).forEach((player, index) => {
      const row = rows[index]; if (!row) return;
      const recover = document.createElement('button'); recover.className = 'choice'; recover.textContent = '產生恢復碼';
      recover.onclick = async () => {
        if (!confirm(`為「${player.name}」產生恢復碼？\n請確認本人，並私下告知；輸入成功後舊分頁將失去操作權。`)) return;
        recover.disabled = true;
        try {
          const response = await fetch('/api/host/recovery-code', { method: 'POST', headers: { 'Content-Type':'application/json', 'X-Host-Key':key }, body:JSON.stringify({playerId:player.id}) });
          const data = await response.json(); if (!response.ok) throw new Error(data.error || '產生失敗');
          recoveryPanel.querySelector('#hostRecoveryResult').textContent = `${data.name}：${data.code}（有效至 ${new Date(data.expiresAt).toLocaleTimeString()}；僅供本人使用）`;
        } catch (error) { alert(error.message); } finally { recover.disabled = false; }
      };
      row.appendChild(recover);
    });
    const button = document.querySelector('#finalizeGame');
    if (button) button.onclick = async () => { if (!confirm('確定強制提前結算？\n樣本轉運站中尚未收容的樣本不會計入分數，且無法復原。')) return; const response = await fetch('/api/host/finalize',{method:'POST',headers:{'X-Host-Key':key}}); if (!response.ok) alert((await response.json()).error || '結算失敗'); };
    panel.querySelectorAll('[data-remove]').forEach((button) => button.onclick = async () => {
      const player = state.players.find((item) => item.id === button.dataset.remove);
      if (!confirm(`確定移除「${player?.name || '這位玩家'}」？`)) return;
      const response = await fetch('/api/host/remove-player',{method:'POST',headers:{'Content-Type':'application/json','X-Host-Key':key},body:JSON.stringify({playerId:button.dataset.remove})});
      if (!response.ok) alert((await response.json()).error || '移除失敗');
    });
  }
  setInterval(refresh, 1500); refresh();
})();
