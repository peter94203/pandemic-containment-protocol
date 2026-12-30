const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = Number(process.env.PORT || 3000);
const HOST_KEY = process.env.HOST_KEY || '';
const PUBLIC = path.join(__dirname, 'public');
const clients = new Set();
const playerSessions = new Map();
const recoveryCodes = new Map();
const recoveryAttempts = new Map();
const PLAYER_ROUTES = new Set(['/api/identity','/api/preview','/api/submit','/api/confirm','/api/report','/api/use-item','/api/crown-action','/api/skill','/api/evil-message']);

function issueRecoveryCode(playerId, now = Date.now()) {
  if (!state.players[playerId]) throw new Error('找不到這位玩家。');
  for (const [code, entry] of recoveryCodes) {
    if (entry.playerId === playerId || entry.expiresAt <= now) recoveryCodes.delete(code);
  }
  let code;
  do { code = crypto.randomBytes(6).toString('hex').toUpperCase(); } while (recoveryCodes.has(code));
  const expiresAt = now + 5 * 60 * 1000;
  recoveryCodes.set(code, { playerId, expiresAt });
  return { code: code.match(/.{4}/g).join('-'), expiresAt, name: state.players[playerId].name };
}

function recoverPlayer(input, now = Date.now()) {
  const code = String(input || '').replace(/[\s-]/g, '').toUpperCase();
  const entry = recoveryCodes.get(code);
  if (!entry || entry.expiresAt <= now || !state.players[entry.playerId]) {
    if (entry) recoveryCodes.delete(code);
    throw new Error('恢復碼不正確或已過期，請向主持人索取新的恢復碼。');
  }
  recoveryCodes.delete(code);
  const token = crypto.randomBytes(32).toString('hex');
  playerSessions.set(entry.playerId, token);
  return { id: entry.playerId, token, name: state.players[entry.playerId].name };
}

function requirePlayer(request, playerId) {
  const token = playerSessions.get(playerId);
  if (!state.players[playerId] || !token || request.headers['x-player-token'] !== token) {
    const error = new Error('玩家連線已失效，請使用主持人提供的恢復碼重新連線。');
    error.status = 401;
    throw error;
  }
}
const SAMPLE_TYPES = [
  { id: 'virus', label: '病毒', prefix: 'V' },
  { id: 'bacteria', label: '細菌', prefix: 'B' },
  { id: 'parasite', label: '寄生蟲', prefix: 'P' },
];
const MARKET_COUNT = 8;
const INITIAL_RESOURCES = 30;
const GOOD_ROLES = ['病毒專家','細菌專家','寄生蟲專家','免疫學家','研發天才','疫苗開發員','流行病學專家','病原體獵人'];
const EVIL_ROLES = ['變異工程師','黑市走私商','內部破壞者','假情報員','失控宿主'];
const SUPPLY_TEMPLATES = [
  ...Array(3).fill({ id: 'antibiotic', title: '抗生素', description: '中和你持有的最高危險未消除細菌樣本。' }),
  ...Array(3).fill({ id: 'virus-vaccine', title: '病毒疫苗', description: '中和你持有的最高危險未消除病毒樣本。' }),
  ...Array(3).fill({ id: 'antiparasitic', title: '抗寄生蟲藥', description: '中和你持有的最高危險未消除寄生蟲樣本。' }),
  ...Array(2).fill({ id: 'broad-neutralizer', title: '廣譜中和藥劑', description: '中和你持有的最高危險未消除樣本。' }),
  ...Array(2).fill({ id: 'unlock-serum', title: '解鎖血清', description: '解除一張失控宿主鎖定的樣本。' }),
  { id: 'golden-containment', title: '優先接收許可', description: '在提交決策前，直接收容一個開放分配所的樣本。' },
  { id: 'synthetic-antigen', title: '合成抗原晶片', description: '消除兩張同編號、不同類型的未消除樣本。' },
  { id: 'sequence-repair', title: '序列修復劑', description: '消除兩張同類型、編號相差 2 的未消除樣本。' },
];

const state = {
  players: {},
  round: 0,
  phase: 'lobby',
  markets: [],
  deck: [],
  deckInitialized: false,
  submissions: {},
  outbreak: 0,
  outbreakEvents: [],
  result: null,
  delayedEffects: [],
  evilMessages: [],
  supplyDeck: [],
  revealAnnouncement: null,
  config: { samplesPerType: 35, decisionSeconds: 60, followupSeconds: 20 },
  decisionDeadline: null,
  timerHandle: null,
  notice: '等待主持人啟動收容協議。',
};

function shuffle(items) {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function buildDeck() {
  return shuffle(SAMPLE_TYPES.flatMap((type) => ['α', 'β'].flatMap((variant) => Array.from({ length: state.config.samplesPerType }, (_, index) => ({
    id: crypto.randomUUID(), type: type.id, typeLabel: type.label, variant,
    code: `${type.prefix}-${String(index + 1).padStart(2, '0')}`,
    risk: index + 1, baseRisk: index + 1, sequenceRisk: index + 1,
  })))));
}

function drawSupply() {
  if (!state.supplyDeck.length) state.supplyDeck = shuffle(SUPPLY_TEMPLATES.map((item) => ({ ...item })));
  return { ...state.supplyDeck.pop(), instanceId: crypto.randomUUID() };
}

function drawSamples(count) {
  if (!state.deckInitialized) { state.deck = buildDeck(); state.deckInitialized = true; }
  const drawCount = Math.min(count, state.deck.length);
  return Array.from({ length: drawCount }, () => {
    const sample = state.deck.pop();
    if (sample.risk > 20 && Math.random() < 0.3) sample.naturalMutation = true;
    return sample;
  });
}

function isExternallyResolved(sample) { return Boolean(sample.drugNeutralized || sample.specialEliminated); }
const eliminationCache = new WeakMap();
const runStateGraphs = new Map();

// A lane is an unfinished run of length 1 or 2, or a completed run (3+).
// With the two-copy deck there are only ten possible lane-count states per type.
function runStateGraph(capacity) {
  if (runStateGraphs.has(capacity)) return runStateGraphs.get(capacity);
  const states = [], indices = new Map();
  for (let one = 0; one <= capacity; one += 1) {
    for (let two = 0; two <= capacity - one; two += 1) {
      for (let mature = 0; mature <= capacity - one - two; mature += 1) {
        indices.set(`${one},${two},${mature}`, states.length);
        states.push({ one, two, mature });
      }
    }
  }
  const options = Array.from({ length: capacity + 1 }, (_, available) => states.map((previous) => {
    const moves = [];
    for (let keep = 0; keep <= previous.mature; keep += 1) {
      const mandatory = previous.one + previous.two + keep;
      for (let starts = 0; starts <= available - mandatory; starts += 1) {
        const next = indices.get(`${starts},${previous.one},${previous.two + keep}`);
        moves.push({ next, keep, starts, taken: mandatory + starts, completed: previous.two });
      }
    }
    return moves;
  }));
  const graph = { states, options, size: states.length };
  runStateGraphs.set(capacity, graph);
  return graph;
}

function betterElimination(saved, groups, count, previous) {
  return !previous || saved > previous.saved || (saved === previous.saved &&
    (groups > previous.groupCount || (groups === previous.groupCount && count > previous.count)));
}

function bestElimination(samples) {
  // Cache only the calculation. Return fresh sets/arrays because callers add
  // externally cleared IDs, and item use can mutate a sample in place.
  const signature = JSON.stringify(samples.map((sample) => [sample.id, sample.type,
    sample.sequenceRisk ?? sample.baseRisk ?? sample.risk, sample.risk,
    Boolean(sample.locked), Boolean(sample.drugNeutralized), Boolean(sample.specialEliminated)]));
  const unpack = (cached) => {
    const byId = new Map(samples.map((sample) => [sample.id, sample]));
    const groups = cached.groups.map((ids) => ids.map((id) => byId.get(id)));
    return { saved: cached.saved, ids: new Set(groups.flat().map((sample) => sample.id)), groups };
  };
  const cached = eliminationCache.get(samples);
  if (cached?.signature === signature) return unpack(cached);

  const buckets = new Map(), capacities = [0, 0, 0];
  for (const sample of samples) {
    const type = SAMPLE_TYPES.findIndex((entry) => entry.id === sample.type);
    if (type < 0 || sample.locked || isExternallyResolved(sample)) continue;
    // Runs and cross-type groups use the original number, never reduced damage.
    const number = sample.sequenceRisk ?? sample.baseRisk ?? sample.risk;
    if (!buckets.has(number)) buckets.set(number, [[], [], []]);
    const cards = buckets.get(number)[type];
    cards.push(sample);
    capacities[type] = Math.max(capacities[type], cards.length);
  }
  if (!buckets.size) {
    const result = { signature, saved: 0, groups: [] };
    eliminationCache.set(samples, result);
    return unpack(result);
  }
  for (const cards of buckets.values()) {
    // Cards sharing type/number have identical eligibility, but may have
    // different damage after skills. Prefer the highest actual damage.
    cards.forEach((type) => type.sort((left, right) => right.risk - left.risk || String(left.id).localeCompare(String(right.id))));
  }
  const graphs = capacities.map(runStateGraph), stride = graphs[0].size;
  const plane = stride * graphs[1].size;
  const numbers = [...buckets.keys()].sort((left, right) => left - right);
  const empty = [[], [], []];
  const start = { saved: 0, groupCount: 0, count: 0, parent: null };
  let frontier = new Map([[0, start]]);

  // Sweep numbers instead of enumerating every physical-card combination.
  // Incomplete runs must continue; mature runs may continue or end. Cross-type
  // triples compete for the same physical copies at each number.
  for (let number = numbers[0]; number <= numbers[numbers.length - 1]; number += 1) {
    const cards = buckets.get(number) || empty;
    const nextCards = buckets.get(number + 1) || empty;
    const laterCards = buckets.get(number + 2) || empty;
    const prefix = cards.map((type) => type.reduce((sums, sample) => [...sums, sums[sums.length - 1] + sample.risk], [0]));
    const next = new Map();
    for (const [packed, previous] of frontier) {
      const old = [packed % stride, Math.floor(packed / stride) % graphs[1].size, Math.floor(packed / plane)];
      const crossLimit = Math.min(...cards.map((type) => type.length));
      for (let cross = 0; cross <= crossLimit; cross += 1) {
        const moves = graphs.map((graph, type) => graph.options[cards[type].length - cross][old[type]].filter((move) => {
          const status = graph.states[move.next];
          return status.one + status.two <= nextCards[type].length && status.one <= laterCards[type].length;
        }));
        for (const a of moves[0]) for (const b of moves[1]) for (const c of moves[2]) {
          const id = a.next + stride * b.next + plane * c.next;
          const saved = previous.saved + prefix[0][cross + a.taken] + prefix[1][cross + b.taken] + prefix[2][cross + c.taken];
          const groupCount = previous.groupCount + cross + a.completed + b.completed + c.completed;
          const count = previous.count + cross * 3 + a.taken + b.taken + c.taken;
          if (betterElimination(saved, groupCount, count, next.get(id))) {
            next.set(id, { saved, groupCount, count, parent: previous, number, cross, moves: [a, b, c] });
          }
        }
      }
    }
    frontier = next;
  }
  let best = null;
  for (const candidate of frontier.values()) {
    if (betterElimination(candidate.saved, candidate.groupCount, candidate.count, best)) best = candidate;
  }
  const steps = [];
  for (let node = best; node?.parent; node = node.parent) steps.push(node);
  steps.reverse();
  const groups = [], open = [[], [], []];
  for (const step of steps) {
    const cards = buckets.get(step.number) || empty;
    for (let copy = 0; copy < step.cross; copy += 1) groups.push(cards.map((type) => type[copy]));
    step.moves.forEach((move, type) => {
      const mandatory = open[type].filter((run) => run.age < 3);
      const mature = open[type].filter((run) => run.age === 3).slice(0, move.keep);
      const continued = [...mandatory, ...mature];
      let used = step.cross;
      for (const run of continued) {
        run.cards.push(cards[type][used++]);
        if (run.age === 2) groups.push(run.cards);
        run.age = Math.min(3, run.age + 1);
      }
      for (let copy = 0; copy < move.starts; copy += 1) continued.push({ age: 1, cards: [cards[type][used++]] });
      open[type] = continued;
    });
  }
  const result = { signature, saved: best.saved, groups: groups.map((group) => group.map((sample) => sample.id)) };
  eliminationCache.set(samples, result);
  return unpack(result);
}

function resolvedSampleIds(player) {
  const normal = bestElimination(player.samples).ids;
  player.samples.filter((sample) => sample.specialEliminated).forEach((sample) => normal.add(sample.id));
  return normal;
}

function calculateScore(player) {
  const totalRisk = player.samples.filter((sample) => !isExternallyResolved(sample)).reduce((sum, sample) => sum + sample.risk, 0);
  return player.resources - totalRisk + bestElimination(player.samples).saved;
}

// Keep every public outbreak change explainable on the projection screen.
function changeOutbreak(amount, reason) {
  const before = state.outbreak;
  state.outbreak = Math.max(0, state.outbreak + amount);
  const actual = state.outbreak - before;
  const event = { id: crypto.randomUUID(), amount: actual, requestedAmount: amount, reason, round: state.round, at: Date.now() };
  state.outbreakEvents = [event, ...(state.outbreakEvents || [])].slice(0, 6);
  return actual;
}

function endgameAdjustment(player) {
  const elimination = { ids: resolvedSampleIds(player) };
  const highRisk = player.samples.filter((sample) => sample.risk >= 25 && !sample.drugNeutralized);
  const lowSamplePenalty = player.samples.length < 2 ? -300 : 0;
  const highRiskBonus = highRisk.length >= 3 ? highRisk.length * 3 : 0;
  const eliminatedHighRiskBonus = highRisk.filter((sample) => elimination.ids.has(sample.id)).length * 2;
  const acquired = player.totalAcquired || 0;
  const uneliminated = player.samples.filter((sample) => !elimination.ids.has(sample.id) && !sample.drugNeutralized).length;
  const achievementBonus = [];
  if (acquired >= 5 && player.samples.length > 0 && player.samples.every((sample) => elimination.ids.has(sample.id))) achievementBonus.push({ id: 'total-elimination', title: '零殘留收容', points: 100 });
  if (acquired >= 10 && uneliminated < 2) achievementBonus.push({ id: 'high-throughput', title: '高效收容網', points: 250 });
  const achievementTotal = achievementBonus.reduce((sum, item) => sum + item.points, 0);
  return {
    lowSamplePenalty,
    highRiskBonus,
    eliminatedHighRiskBonus,
    achievements: achievementBonus,
    achievementTotal,
    total: lowSamplePenalty + highRiskBonus + eliminatedHighRiskBonus + achievementTotal,
  };
}

function publicSample(sample, marketIsActive = false) {
  if (!sample) return null;
  const visible = { ...sample };
  if (!visible.noReduction) delete visible.reductionNote;
  if (marketIsActive && visible.hostLock) { delete visible.locked; delete visible.hostLock; }
  if (marketIsActive && visible.hiddenType) return { id: visible.id, type: 'unknown', typeLabel: '機密', code: 'CLASSIFIED', risk: null, hiddenType: true };
  return visible;
}

function playerView(player) {
  const eliminated = resolvedSampleIds(player);
  return {
    id: player.id,
    name: player.name,
    resources: player.resources,
    samples: player.samples.map((sample) => ({ ...publicSample(sample), eliminated: eliminated.has(sample.id) })),
    sampleCount: player.samples.length,
    score: calculateScore(player),
    submitted: Boolean(state.submissions[player.id]),
    role: player.revealed || state.phase === 'final' ? player.role : '未知',
    faction: player.revealed ? player.faction : 'unknown',
    reports: player.reports || 0,
    achievements: player.achievements || [],
    totalAcquired: player.totalAcquired || 0,
    crown: player.crown === 'chief-auditor' ? player.crown : null,
    passReceivedCount: player.passReceivedCount || 0,
  };
}

function publicState() {
  return {
    round: state.round,
    phase: state.phase,
    notice: state.notice,
    submissionCount: Object.keys(state.submissions).length,
    playerCount: Object.keys(state.players).length,
    outbreak: state.outbreak,
    outbreakEvents: state.outbreakEvents || [],
    decisionDeadline: state.decisionDeadline,
    decisionSeconds: state.config.decisionSeconds,
    followupSeconds: state.config.followupSeconds,
    minorRound: state.phase === 'active' ? (state.marketPass || 0) + 1 : state.marketPass || 0,
    revealAnnouncement: state.revealAnnouncement,
    result: state.result,
    players: Object.values(state.players).map((player) => ({ ...playerView(player), publicCrown: player.crown === 'chief-auditor' ? '防疫督察' : null })).sort((a, b) => b.score - a.score || b.resources - a.resources || a.name.localeCompare(b.name, 'zh-Hant')),
    markets: state.markets.map((market) => ({
      id: market.id,
      sample: publicSample(market.sample, market.status === 'active'),
      pot: market.pot,
      status: market.status,
      winnerName: market.winnerId ? state.players[market.winnerId]?.name : null,
      supply: market.supply ? { id: market.supply.id, title: market.supply.title, description: market.supply.description } : null,
      winningBid: market.winningBid || 0,
    })),
  };
}

function assignRoles() {
  let players = shuffle(Object.values(state.players));
  const designated = state.players[state.config.chiefPlayerId];
  if (state.config.chiefPlayerId && !designated) throw new Error('指定的防疫督察已離開，請重新選擇。');
  if (designated && players.length < 2) throw new Error('指定防疫督察至少需要兩位玩家。');
  if (designated) players = [...players.filter((player) => player.id !== designated.id), designated];
  const evilCount = Math.ceil(players.length / 4);
  const evilRoles = shuffle(EVIL_ROLES);
  const goodRoles = shuffle(GOOD_ROLES);
  players.forEach((player, index) => {
    player.faction = index < evilCount ? 'evil' : 'good';
    // 每種陣營先完整發過一輪不重複身份，之後才從下一輪重新使用。
    player.role = index < evilCount
      ? evilRoles[index % evilRoles.length]
      : goodRoles[(index - evilCount) % goodRoles.length];
    player.reports = 0; player.reportUses = 0; player.revealed = false; player.reportUsedRound = 0; player.confirmed = false; player.skillUses = 0; player.skillUsedRound = null;
    player.roundCollected = false; player.roundReceivedCount = 0; player.passReceivedCount = 0; player.roundNaturalMutationCollected = 0; player.totalAcquired = 0; player.achievements = [];
    player.inventory = []; player.crown = null; player.lastEvidenceActionRound = null;
  });
  const good = players.filter((player) => player.faction === 'good');
  const evil = players.filter((player) => player.faction === 'evil');
  if (good.length) (designated || shuffle(good)[0]).crown = 'chief-auditor';
  if (evil.length) shuffle(evil)[0].crown = 'records-manipulator';
}

function hostState() {
  return {
    ...publicState(),
    markets: state.markets.map((market) => ({
      id: market.id, sample: market.sample ? { ...market.sample } : null, supply: market.supply, winningBid: market.winningBid || 0, pot: market.pot, status: market.status,
      winnerName: market.winnerId ? state.players[market.winnerId]?.name : null,
      smuggledBy: market.smuggledBy ? state.players[market.smuggledBy]?.name : null,
    })),
    players: Object.values(state.players).map((player) => ({ ...playerView(player), role: player.role, faction: player.faction, confirmed: player.confirmed, actions: state.submissions[player.id] || null })),
    delayedEffects: (state.delayedEffects || []).map((effect) => ({ ...effect, sourceName: state.players[effect.sourceId]?.name })),
  };
}
function identityView(playerId) {
  const player = state.players[playerId];
  if (!player) throw new Error('找不到玩家。');
  const evilLeader = Object.values(state.players).find((item) => item.crown === 'records-manipulator');
  return { role: player.role, faction: player.faction, crown: player.crown || null, confirmed: player.confirmed, revealed: player.revealed, reportUses: player.reportUses || 0, pendingHiddenAll: Boolean(player.pendingHiddenAll), pendingSmuggledSampleId: player.pendingSmuggledSampleId || null, smugglerPreview: player.nextSmugglerPreview || [], inventory: player.inventory || [], samples: player.samples.map((sample) => ({ ...sample, eliminated: resolvedSampleIds(player).has(sample.id) })), allies: player.faction === 'evil' ? Object.values(state.players).filter((item) => item.faction === 'evil' && item.id !== playerId).map((item) => item.name) : [], evilLeader: player.faction === 'evil' && evilLeader ? { name: evilLeader.name, title: '內部接應者' } : null, evilMessages: player.faction === 'evil' ? (state.evilMessages || []) : [] };
}

const EVIL_QUICK_MESSAGES = [
  '我這一輪要拿 A', '我這一輪要拿 B', '我這一輪要拿 C', '我這一輪要拿 D', '我這一輪要拿 E',
  '我這一輪有使用技能', '我技能次數用完了', '我還有技能次數',
];

function sendEvilQuickMessage(playerId, messageIndex) {
  const player = state.players[playerId];
  const text = EVIL_QUICK_MESSAGES[Number(messageIndex)];
  if (!player) throw new Error('找不到玩家，請重新加入。');
  if (player.faction !== 'evil') throw new Error('只有非法研究集團可使用內部通訊。');
  if (!text) throw new Error('無效的快捷訊息。');
  if (state.phase === 'lobby' || state.phase === 'final') throw new Error('目前無法使用內部通訊。');
  state.evilMessages = [...(state.evilMessages || []), { id: crypto.randomUUID(), playerId, name: player.name, role: player.role, text, round: state.round, createdAt: Date.now() }].slice(-50);
  state.notice = '非法研究集團內部通訊已更新。';
}

function previewView(playerId) {
  const player = state.players[playerId];
  if (!player) throw new Error('找不到玩家。');
  if (player.role !== '流行病學專家' || !player.nextPreview?.length) return { preview: [] };
  return { preview: player.nextPreview.map((sample) => ({ ...sample })) };
}

function prepareNextRoundIntel() {
  const nextRound = state.deck.slice(Math.max(0, state.deck.length - MARKET_COUNT)).reverse();
  Object.values(state.players).forEach((player) => {
    player.nextSmugglerPreview = player.role === '黑市走私商' ? nextRound.slice(0, 2).map((sample) => ({ ...sample })) : null;
  });
}

function broadcast() {
  const message = `data: ${JSON.stringify(publicState())}\n\n`;
  for (const response of clients) response.write(message);
}

function clearDecisionTimer() {
  if (state.timerHandle) clearTimeout(state.timerHandle);
  state.timerHandle = null;
  state.decisionDeadline = null;
}

function scheduleDecisionTimer() {
  clearDecisionTimer();
  const seconds = (state.marketPass || 0) === 0 ? state.config.decisionSeconds : state.config.followupSeconds;
  state.decisionDeadline = Date.now() + seconds * 1000;
  state.timerHandle = setTimeout(() => {
    try { forceMarketPass('時間到，未送出的決策已視為全部拒絕。'); broadcast(); } catch (_) {}
  }, seconds * 1000);
}

function startRound() {
  if (state.phase === 'active') throw new Error('本回合仍有尚未售出的樣本。');
  if (state.phase === 'final') throw new Error('本局已結算，請先重置後再開始。');
  if (Object.keys(state.players).length < 1) throw new Error('至少需要一位玩家才能開始。');
  if (state.phase === 'lobby') {
    assignRoles(); state.phase = 'identity'; state.notice = '身份已發放，等待所有玩家確認。'; return;
  }
  if (state.phase === 'identity') {
    if (Object.values(state.players).some((player) => !player.confirmed)) throw new Error('仍有玩家尚未確認身份。');
  }
  state.round += 1;
  const dueEffects = (state.delayedEffects || []).filter((effect) => effect.dueRound <= state.round);
  dueEffects.forEach((effect) => { changeOutbreak(effect.amount, `延遲異常：${state.players[effect.sourceId]?.name || '未知來源'}`); });
  state.delayedEffects = (state.delayedEffects || []).filter((effect) => effect.dueRound > state.round);
  const maintenanceNotes = [];
  Object.values(state.players).forEach((player) => {
    player.roundCollected = false; player.roundReceivedCount = 0; player.passReceivedCount = 0; player.roundNaturalMutationCollected = 0;
    const activeSamples = player.samples.filter((sample) => !isExternallyResolved(sample) && !resolvedSampleIds(player).has(sample.id)).length;
    const maintenance = Math.max(0, activeSamples - 5);
    if (maintenance) { player.resources -= maintenance; maintenanceNotes.push(`${player.name} 維護費 −${maintenance}`); }
  });
  state.phase = 'active';
  state.submissions = {};
  state.marketPass = 0; state.sampleRoundBonusApplied = false;
  const slotKinds = Array.from({ length: Math.min(MARKET_COUNT, state.deckInitialized ? state.deck.length : state.config.samplesPerType * 6) }, () => Math.random() < 0.08);
  if (slotKinds.length && slotKinds.every(Boolean)) slotKinds[0] = false;
  const drawn = drawSamples(slotKinds.filter((supply) => !supply).length);
  state.markets = slotKinds.map((supply, index) => ({
    id: index + 1, sample: supply ? null : drawn.shift(), pot: 0, status: 'active', winnerId: null,
    supply: supply ? drawSupply() : null,
  }));
  Object.values(state.players).filter((player) => player.role === '假情報員' && player.pendingHiddenAll).forEach((player) => {
    state.markets.filter((market) => market.sample).forEach((market) => { market.sample.hiddenType = true; });
    player.pendingHiddenAll = false;
  });
  Object.values(state.players).filter((player) => player.role === '黑市走私商' && player.pendingSmuggledSampleId).forEach((player) => {
    const target = state.markets.find((market) => market.sample?.id === player.pendingSmuggledSampleId);
    if (target) target.smuggledBy = player.id;
    player.pendingSmuggledSampleId = null;
  });
  const nextRound = state.deck.slice(Math.max(0, state.deck.length - MARKET_COUNT)).reverse();
  Object.values(state.players).forEach((player) => { player.nextPreview = player.role === '流行病學專家' ? nextRound.slice(0, 3).map((sample) => ({ ...sample })) : null; });
  state.notice = `第 ${state.round} 輪開啟：請決定八個樣本轉運站中想收容的樣本。${maintenanceNotes.length ? ` ${maintenanceNotes.join('；')}。` : ''}${dueEffects.length ? ` ${dueEffects.length} 項延遲異常已計入疫情風險指數。` : ''}`;
  scheduleDecisionTimer();
}

function confirmIdentity(playerId) {
  const player = state.players[playerId];
  if (!player || state.phase !== 'identity') throw new Error('目前沒有待確認的身份。');
  player.confirmed = true;
  state.notice = `已確認 ${Object.values(state.players).filter((item) => item.confirmed).length}／${Object.keys(state.players).length} 位玩家身份。`;
}

function selectWinner(candidateIds) {
  let finalists = candidateIds.filter((id) => state.players[id].samples.length === 0);
  if (!finalists.length) finalists = [...candidateIds];
  const highestResources = Math.max(...finalists.map((id) => state.players[id].resources));
  finalists = finalists.filter((id) => state.players[id].resources === highestResources);
  const fewestSamples = Math.min(...finalists.map((id) => state.players[id].samples.length));
  finalists = finalists.filter((id) => state.players[id].samples.length === fewestSamples);
  return shuffle(finalists)[0];
}

function grantSample(player, market, outcomes = []) {
  applyCollectionEffects(player, market.sample);
  player.samples.push(market.sample);
  player.roundReceivedCount = (player.roundReceivedCount || 0) + 1;
  player.passReceivedCount = (player.passReceivedCount || 0) + 1;
  player.totalAcquired = (player.totalAcquired || 0) + 1;
  if (market.sample.naturalMutation) {
    player.roundNaturalMutationCollected = (player.roundNaturalMutationCollected || 0) + 1;
    if (player.roundNaturalMutationCollected >= 2 && !(player.achievements || []).some((item) => item.id === 'double-natural-mutation')) {
      player.resources += 20;
      player.achievements = [...(player.achievements || []), { id: 'double-natural-mutation', title: '突變雙重收容', points: 20, round: state.round }];
      outcomes.push(`${player.name} 達成「突變雙重收容」：實驗室經費 +20`);
    }
  }
  if (player.role === '疫苗開發員') {
    const elimination = bestElimination(player.samples);
    const completedGroups = elimination.groups.filter((group) => group.some((sample) => sample.id === market.sample.id)).length;
    if (completedGroups) player.resources += completedGroups * 4;
  }
  player.resources += market.pot;
  player.roundCollected = true;
  market.status = 'sold'; market.winnerId = player.id;
  outcomes.push(`${player.name} 收容 ${market.sample.code}`);
}

function resolveSupplyAuctions(outcomes) {
  for (const market of state.markets) {
    if (!market.supply || market.status !== 'active') continue;
    const bids = Object.entries(state.submissions)
      .map(([playerId, actions]) => ({ playerId, bid: Number(actions[`bid-${market.id}`] || 0) }))
      .filter((entry) => entry.bid > 0);
    if (!bids.length) {
      outcomes.push(`${market.supply.title} 未得標，保留至下一小回合`);
      continue;
    }
    const highest = Math.max(...bids.map((entry) => entry.bid));
    const winner = state.players[shuffle(bids.filter((entry) => entry.bid === highest))[0].playerId];
    winner.resources -= highest;
    winner.inventory = [...(winner.inventory || []), { ...market.supply }];
    outcomes.push(`${winner.name} 以 ${highest} 點取得物資「${market.supply.title}」`);
    market.status = 'sold'; market.winnerId = winner.id; market.winningBid = highest;
  }
}

function resolveMarketPass() {
  clearDecisionTimer();
  const outcomes = [];
  const firstPass = (state.marketPass || 0) === 0;
  state.marketPass = (state.marketPass || 0) + 1;
  // A→H 依序判定；每小回合最多兩份，整個大回合仍累計收容數以判斷拒絕費。
  for (const market of state.markets.filter((item) => item.sample && item.status === 'active')) {
    const applicants = Object.entries(state.submissions)
      .filter(([playerId, actions]) => actions[market.id] === 'accept' && (state.players[playerId].passReceivedCount || 0) < 2)
      .map(([id]) => id);
    if (applicants.length) {
      const winnerId = selectWinner(applicants);
      const winner = state.players[winnerId];
      grantSample(winner, market, outcomes);
      if (market.smuggledBy && firstPass) { changeOutbreak(1, `黑市走私標記：${market.sample.code} 在首輪被收容`); state.players[market.smuggledBy].resources += 2; outcomes.push('走私標記在首輪成功流入，失控 +1'); }
    }
  }
  const unsoldMarkets = state.markets.filter((market) => market.sample && market.status === 'active');
  if (unsoldMarkets.length) {
    let deducted = 0;
    Object.values(state.players).filter((player) => (player.roundReceivedCount || 0) === 0).forEach((player) => { player.resources -= 1; deducted += 1; });
    const each = Math.floor(deducted / unsoldMarkets.length);
    const remainder = deducted % unsoldMarkets.length;
    unsoldMarkets.forEach((market, index) => {
      market.pot += each + (index < remainder ? 1 : 0);
      market.uncollectedPasses = (market.uncollectedPasses || 0) + 1;
      const chance = market.uncollectedPasses === 1 ? 0.4 : market.uncollectedPasses === 2 ? 0.8 : 1;
      if (Math.random() < chance) changeOutbreak(1, `${market.sample.code} 第 ${market.uncollectedPasses} 小回合滯留樣本轉運站（${Math.round(chance * 100)}% 失控檢定）`);
      if (market.sample.naturalMutation) changeOutbreak(1, `變異樣本 ${market.sample.code} 未在本小回合收容`);
      outcomes.push(`${market.sample.code} 未分配，收容補助金累積至 ${market.pot}；滯留失控檢定 ${Math.round(chance * 100)}%${market.sample.naturalMutation ? '；變異樣本額外造成失控' : ''}`);
    });
    if (deducted) outcomes.push(`${deducted} 點實驗室經費已依 A→H 順序平均分入滯留分配所`);
  }
  if (state.sabotageArmedBy && firstPass && unsoldMarkets.length) {
    unsoldMarkets.forEach((market) => {
      market.sample.risk += 30; market.sample.noReduction = true; market.sample.locked = true; market.sample.sabotaged = true;
    });
    outcomes.push('內部破壞生效：未收容樣本 +30，且不可減傷、不可消除');
  }
  if (firstPass) state.sabotageArmedBy = null;
  resolveSupplyAuctions(outcomes);
  const sampleMarkets = state.markets.filter((market) => market.sample);
  if (!state.sampleRoundBonusApplied && sampleMarkets.length && sampleMarkets.every((market) => market.status === 'sold')) {
    state.sampleRoundBonusApplied = true;
    if (firstPass) changeOutbreak(-2, '本大回合全部病原體樣本皆在第一小回合完成收容');
    const evilWins = sampleMarkets.filter((market) => state.players[market.winnerId]?.faction === 'evil').length;
    if (evilWins >= 3) changeOutbreak(1, `本大輪有 ${evilWins} 張樣本由非法研究集團收容`);
  }
  state.submissions = {};
  Object.values(state.players).forEach((player) => { player.passReceivedCount = 0; });
  if (state.markets.every((market) => market.status === 'sold')) {
    if (state.deck.length === 0) { state.phase = 'between'; finalizeGame(); return; }
    state.phase = 'between';
    prepareNextRoundIntel();
    state.notice = `第 ${state.round} 輪結束：${outcomes.join('；')}。`;
  } else {
    state.notice = `仍有樣本未售出：${outcomes.join('；')}。請重新決策。`;
    scheduleDecisionTimer();
  }
}

function forceMarketPass(reason = '主持人已結算本次決策。') {
  if (state.phase !== 'active') throw new Error('目前沒有需要結算的樣本轉運站決策。');
  const activeMarkets = state.markets.filter((market) => market.status === 'active');
  Object.values(state.players).forEach((player) => {
    if (state.submissions[player.id]) return;
    state.submissions[player.id] = Object.fromEntries(activeMarkets.flatMap((market) => [[market.id, 'decline'], [`bid-${market.id}`, 0]]));
    if (player.faction === 'good') player.reportUsedRound = state.round;
  });
  resolveMarketPass();
  state.notice = `${reason} ${state.notice}`;
}

function applyCollectionEffects(player, sample) {
  // 收容時固定危險係數；被變異或破壞的樣本不能再減傷。
  if (sample.noReduction) return;
  let reduction = 0;
  if ((player.role === '病毒專家' && sample.type === 'virus') || (player.role === '細菌專家' && sample.type === 'bacteria') || (player.role === '寄生蟲專家' && sample.type === 'parasite')) reduction += 4;
  if (player.role === '免疫學家') reduction += 2;
  if (player.role === '病原體獵人' && sample.risk >= 25) reduction += 5;
  if (player.role === '研發天才' && Math.random() < 0.25) { sample.risk = 0; sample.reductionNote = '研發天才：風險歸零'; return; }
  if (reduction) { const actual = Math.min(sample.risk, reduction); sample.risk = Math.max(0, sample.risk - reduction); sample.reductionNote = `${player.role}影響｜扣分減少 ${actual}`; }
}

function reportPlayer(reporterId, targetId) {
  const reporter = state.players[reporterId], target = state.players[targetId];
  if (!reporter || !target) throw new Error('找不到實驗室。');
  if (state.round < 2 || reporter.faction !== 'good') throw new Error('目前無法使用舉報。');
  if (reporter.reportUsedRound === state.round) throw new Error('每回合只能舉報一次。');
  if (target.revealed || target.crown === 'chief-auditor') throw new Error('該玩家的陣營已公開。');
  reporter.reportUsedRound = state.round;
  reporter.reportUses = (reporter.reportUses || 0) + 1;
  reporter.resources -= reporter.reportUses;
  target.reports += reporter.crown === 'chief-auditor' ? 2 : 1;
  if (target.reports >= 9) {
    target.revealed = true;
    const change = target.faction === 'evil' ? -4 : 3;
    changeOutbreak(change, `九票舉報公開 ${target.name} 為${target.faction === 'evil' ? '非法研究集團' : '公共衛生陣營'}`);
    state.revealAnnouncement = `舉報門檻達成：${target.name} 已公開為${target.faction === 'evil' ? '非法研究集團' : '公共衛生陣營'}（${target.role}）；疫情風險指數 ${change > 0 ? '+' : ''}${change}。`;
    state.notice = state.revealAnnouncement;
  }
}

function submitActions(playerId, actions, bids = {}) {
  if (state.phase !== 'active') throw new Error('目前沒有進行中的樣本轉運站。');
  if (!state.players[playerId]) throw new Error('找不到玩家，請重新加入。');
  if (state.submissions[playerId]) throw new Error('你已提交本輪決策。');
  const activeMarkets = state.markets.filter((market) => market.status === 'active');
  if (!actions || typeof actions !== 'object' || activeMarkets.some((market) => market.sample && !['accept', 'decline'].includes(actions[market.id]))) {
    throw new Error('請為每一個尚未分配的樣本作出決定。');
  }
  const normalized = { ...actions };
  const totalBid = activeMarkets.reduce((sum, market) => {
    const bid = Number(bids[market.id] || 0);
    if (bid && !market.supply) throw new Error('只有獨立物資可以競標。');
    if (!Number.isInteger(bid) || bid < 0) throw new Error('物資競標金額必須為非負整數。');
    normalized[`bid-${market.id}`] = bid;
    return sum + bid;
  }, 0);
  if (totalBid > Math.max(0, state.players[playerId].resources)) throw new Error('所有物資競標的總額不能超過你的實驗室經費。');
  state.submissions[playerId] = normalized;
  if (Object.keys(state.submissions).length === Object.keys(state.players).length) resolveMarketPass();
  else state.notice = `已收到 ${Object.keys(state.submissions).length}／${Object.keys(state.players).length} 位實驗室的加密決策。`;
}

function useItem(playerId, itemInstanceId, target) {
  const player = state.players[playerId];
  if (!player) throw new Error('找不到你的實驗室。');
  const itemIndex = (player.inventory || []).findIndex((item) => item.instanceId === itemInstanceId);
  if (itemIndex < 0) throw new Error('找不到這項物資。');
  const item = player.inventory[itemIndex];
  const unresolved = player.samples.filter((sample) => !isExternallyResolved(sample) && !resolvedSampleIds(player).has(sample.id));
  const highest = (samples) => [...samples].sort((a, b) => b.risk - a.risk || a.code.localeCompare(b.code))[0];
  if (['antibiotic', 'virus-vaccine', 'antiparasitic', 'broad-neutralizer'].includes(item.id)) {
    const desired = item.id === 'antibiotic' ? 'bacteria' : item.id === 'virus-vaccine' ? 'virus' : item.id === 'antiparasitic' ? 'parasite' : null;
    const sample = highest(desired ? unresolved.filter((entry) => entry.type === desired) : unresolved);
    if (!sample) throw new Error('你目前沒有可由這項物資中和的未消除樣本。');
    sample.drugNeutralized = true; sample.drugNote = item.title;
    state.notice = `${player.name} 使用了醫療物資，已中和一份樣本。`;
  } else if (item.id === 'golden-containment') {
    if (state.phase !== 'active' || state.submissions[playerId]) throw new Error('優先接收許可只能在開放期間、且提交本輪決策前使用。');
    if ((player.passReceivedCount || 0) >= 2) throw new Error('你本小回合已收容兩份樣本。');
    const market = state.markets.find((entry) => entry.sample && entry.id === Number(target) && entry.status === 'active');
    if (!market) throw new Error('請選擇仍開放的樣本轉運站。');
    grantSample(player, market, []);
    state.notice = `${player.name} 啟用了優先接收許可，直接收容 ${market.sample.code}。`;
  } else if (item.id === 'synthetic-antigen' || item.id === 'sequence-repair') {
    const ids = Array.isArray(target) ? target : [];
    const selected = ids.map((id) => player.samples.find((sample) => sample.id === id)).filter(Boolean);
    if (selected.length !== 2 || selected.some((sample) => !unresolved.some((entry) => entry.id === sample.id))) throw new Error('請選擇兩張尚未消除的樣本。');
    const [left, right] = selected;
    const valid = item.id === 'synthetic-antigen'
      ? left.type !== right.type && left.sequenceRisk === right.sequenceRisk
      : left.type === right.type && Math.abs(left.sequenceRisk - right.sequenceRisk) === 2;
    if (!valid) throw new Error(item.id === 'synthetic-antigen' ? '需選擇同編號、不同類型的兩張樣本。' : '需選擇同類型、編號相差 2 的兩張樣本。');
    selected.forEach((sample) => { sample.specialEliminated = true; sample.specialEliminationNote = item.title; });
    state.notice = `${player.name} 使用 ${item.title}，完成兩份樣本的特殊消除。`;
  } else if (item.id === 'unlock-serum') {
    const sample = player.samples.find((entry) => entry.id === target && entry.hostLock);
    if (!sample) throw new Error('請選擇一張遭失控宿主鎖定的樣本。');
    delete sample.locked; delete sample.hostLock; sample.unlockNote = '解鎖血清已解除鎖定';
    state.notice = `${player.name} 使用解鎖血清，已解除一份樣本的鎖定。`;
  }
  player.inventory.splice(itemIndex, 1);
}

function useCrownAction(playerId, targetId) {
  const player = state.players[playerId], target = state.players[targetId];
  if (!player || !target) throw new Error('找不到實驗室。');
  if (player.crown !== 'records-manipulator' || player.revealed) throw new Error('你無法使用滅證行動。');
  if (playerId === targetId || target.faction !== 'evil' || target.revealed) throw new Error('只能對其他尚未公開的非法研究集團成員使用。');
  if (player.lastEvidenceActionRound && state.round < player.lastEvidenceActionRound + 3) throw new Error('滅證行動冷卻中，需間隔兩個大回合。');
  if (target.reports < 1) throw new Error('目標目前沒有可移除的檢舉紀錄。');
  target.reports = Math.max(0, target.reports - 2); player.lastEvidenceActionRound = state.round;
  state.notice = '舉報資料偵測到異常竄改。';
}

function useSkill(playerId, marketId) {
  const player = state.players[playerId];
  if (!player) throw new Error('找不到你的實驗室，請重新登入。');
  if (player.faction !== 'evil') throw new Error('只有非法研究集團可使用隱密行動。');
  if (player.revealed) throw new Error('你的陣營已公開，所有隱密技能均已失效。');
  if (player.skillUsedRound === state.round) throw new Error('每一大回合最多只能使用一次技能。');
  if (player.role === '假情報員' && state.phase === 'between') {
    if (player.pendingHiddenAll) throw new Error('你已預先偽造下一回合全部樣本轉運站，請等待下一回合開啟。');
    player.skillUses = player.skillUses || 0;
    if (player.skillUses >= 2) throw new Error('技能次數已用完。');
    player.pendingHiddenAll = true;
    player.skillUses += 1; player.skillUsedRound = state.round;
    state.notice = '樣本轉運站偵測到異常操作。';
    return;
  }
  if (player.role === '黑市走私商' && state.phase === 'between') {
    const targetId = String(marketId || '');
    if (!player.nextSmugglerPreview?.some((sample) => sample.id === targetId)) throw new Error('請從你預覽到的兩張下回合樣本中選擇一張。');
    if (player.pendingSmuggledSampleId) throw new Error('你已標記一張下回合樣本，請等待開市。');
    player.skillUses = player.skillUses || 0;
    if (player.skillUses >= 3) throw new Error('技能次數已用完。');
    player.pendingSmuggledSampleId = targetId;
    player.skillUses += 1; player.skillUsedRound = state.round;
    state.notice = '樣本轉運站偵測到異常操作。';
    return;
  }
  if (state.phase !== 'active') throw new Error('技能只能在樣本轉運站開放期間使用。');
  const market = state.markets.find((item) => item.sample && item.id === Number(marketId) && item.status === 'active');
  if (!market) throw new Error('這個樣本轉運站已結算，請選擇仍在開放中的樣本轉運站。');
  player.skillUses = player.skillUses || 0;
  const limits = { '變異工程師': 5, '黑市走私商': 3, '內部破壞者': 2, '假情報員': 2, '失控宿主': 4 };
  if (player.skillUses >= limits[player.role]) throw new Error('技能次數已用完。');
  if (player.role === '變異工程師') { market.sample.risk += 10; market.sample.noReduction = true; market.sample.reductionNote = '變異：禁止減傷'; }
  if (player.role === '黑市走私商') throw new Error('走私商請在本回合結束後標記下回合預覽樣本。');
  if (player.role === '內部破壞者') {
    if (state.marketPass > 0) throw new Error('內部破壞只能在第一小回合啟用。');
    state.sabotageArmedBy = playerId;
  }
  if (player.role === '假情報員') throw new Error('假情報員請在本回合結束後，預先偽造下回合的樣本轉運站資訊。');
  if (player.role === '失控宿主') { market.sample.locked = true; market.sample.hostLock = true; }
  player.skillUses += 1; player.skillUsedRound = state.round;
  state.notice = '樣本轉運站偵測到異常操作。';
}

function resetGame() {
  recoveryCodes.clear(); recoveryAttempts.clear();
  clearDecisionTimer();
  Object.values(state.players).forEach((player) => { player.resources = INITIAL_RESOURCES; player.samples = []; player.role = null; player.faction = 'good'; player.reports = 0; player.reportUses = 0; player.revealed = false; player.confirmed = false; player.skillUses = 0; player.skillUsedRound = null; player.roundCollected = false; player.roundReceivedCount = 0; player.passReceivedCount = 0; player.roundNaturalMutationCollected = 0; player.totalAcquired = 0; player.achievements = []; player.inventory = []; player.crown = null; player.lastEvidenceActionRound = null; player.pendingHiddenAll = false; player.pendingSmuggledSampleId = null; player.nextSmugglerPreview = null; });
  state.round = 0; state.phase = 'lobby'; state.markets = []; state.deck = []; state.supplyDeck = []; state.deckInitialized = false; state.submissions = {}; state.outbreak = 0; state.outbreakEvents = []; state.result = null; state.delayedEffects = []; state.evilMessages = []; state.sabotageArmedBy = null;
  state.revealAnnouncement = null;
  state.config.chiefPlayerId = ''; state.marketPass = 0;
  state.notice = '收容協議已重置，等待主持人啟動。';
}

function validateTiming(decisionSeconds, followupSeconds) {
  const first = Number(decisionSeconds), followup = Number(followupSeconds);
  if (!Number.isInteger(first) || first < 10 || first > 600) throw new Error('首小回合秒數必須是 10 到 600 的整數。');
  if (!Number.isInteger(followup) || followup < 5 || followup > 600) throw new Error('後續小回合秒數必須是 5 到 600 的整數。');
  return { first, followup };
}

function configureTiming(decisionSeconds, followupSeconds) {
  if (state.phase === 'final') throw new Error('本局已結束，請先重置。');
  const { first, followup } = validateTiming(decisionSeconds, followupSeconds);
  state.config.decisionSeconds = first; state.config.followupSeconds = followup;
  state.notice = `計時已更新：首小回合 ${first} 秒，後續小回合 ${followup} 秒；下次開始計時時生效，目前倒數不變。`;
}

function configureGame(samplesPerType, decisionSeconds = state.config.decisionSeconds, chiefPlayerId = '', followupSeconds = state.config.followupSeconds) {
  if (state.phase !== 'lobby') throw new Error('只能在身份發放前設定本場參數。');
  const playerCount = Object.keys(state.players).length;
  const sampleCount = Number(samplesPerType);
  if (!Number.isInteger(sampleCount) || sampleCount < 3 || sampleCount > 99) throw new Error('樣本最大編號必須是 3～99 的整數。');
  const { first: seconds, followup } = validateTiming(decisionSeconds, followupSeconds);
  if (chiefPlayerId && !state.players[chiefPlayerId]) throw new Error('找不到指定的防疫督察。');
  state.config.samplesPerType = sampleCount;
  state.config.decisionSeconds = seconds;
  state.config.followupSeconds = followup;
  state.config.chiefPlayerId = chiefPlayerId;
  const evilCount = Math.ceil(playerCount / 4);
  state.notice = `本場將依 ${playerCount} 位玩家自動分配 ${evilCount} 名非法研究集團成員；三類樣本各 ${sampleCount} 個編號，每編號兩份；首小回合 ${seconds} 秒，後續 ${followup} 秒。等待主持人發放身份。`;
}

function removePlayer(playerId) {
  if (!['lobby', 'identity'].includes(state.phase)) throw new Error('樣本轉運站已開啟，為避免結算錯誤，本回合不能移除玩家。');
  const player = state.players[playerId];
  if (!player) throw new Error('這位玩家已不存在。');
  delete state.players[playerId];
  playerSessions.delete(playerId);
  for (const [code, entry] of recoveryCodes) if (entry.playerId === playerId) recoveryCodes.delete(code);
  if (state.phase === 'identity') {
    const confirmed = Object.values(state.players).filter((item) => item.confirmed).length;
    state.notice = `已移除 ${player.name}。已確認 ${confirmed}／${Object.keys(state.players).length} 位玩家身份。`;
  } else {
    state.notice = `已移除 ${player.name}。目前有 ${Object.keys(state.players).length} 位玩家等待加入。`;
  }
}

function finalizeGame(force = false) {
  if (state.phase === 'active' && !force) throw new Error('請先完成目前所有樣本轉運站。');
  if (state.phase === 'lobby' || state.phase === 'identity') throw new Error('遊戲尚未開始。');
  const forcedDuringMarket = state.phase === 'active';
  if (forcedDuringMarket) { clearDecisionTimer(); state.submissions = {}; }
  const winningFaction = state.outbreak >= 10 ? 'evil' : 'good';
  const scores = Object.values(state.players).map((player) => {
    let bonus = 0;
    if (player.faction === 'good' && winningFaction === 'good') bonus = 60;
    if (player.faction === 'evil' && winningFaction === 'evil') bonus = 120 - ((player.reports || 0) * 10);
    const adjustment = endgameAdjustment(player);
    const achievements = [...(player.achievements || []), ...adjustment.achievements];
    return { id: player.id, name: player.name, faction: player.faction, role: player.role, reports: player.reports || 0, base: calculateScore(player), adjustment, achievements, bonus, total: calculateScore(player) + adjustment.total + bonus };
  }).sort((a,b) => b.total - a.total);
  state.result = { winningFaction, scores };
  state.phase = 'final';
  const ending = winningFaction === 'evil' ? `疫情風險指數 ${state.outbreak}：非法研究集團勝利。` : `疫情風險指數 ${state.outbreak}：公共衛生陣營勝利。`;
  state.notice = forcedDuringMarket ? `主持人已強制提前結算；未收容的分配所樣本不計入持有樣本。${ending}` : ending;
}

function readBody(request) {
  if (request.bodyPromise) return request.bodyPromise;
  request.bodyPromise = new Promise((resolve, reject) => {
    let body = '';
    request.on('data', (chunk) => { body += chunk; if (body.length > 100000) reject(new Error('資料過大')); });
    request.on('end', () => { try { resolve(body ? JSON.parse(body) : {}); } catch { reject(new Error('資料格式錯誤')); } });
  });
  return request.bodyPromise;
}
function json(response, status, payload) { response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); response.end(JSON.stringify(payload)); }
function requireHost(request) { if (HOST_KEY && request.headers['x-host-key'] !== HOST_KEY) throw new Error('主持人密鑰不正確。'); }

const server = http.createServer(async (request, response) => {
  const url = new URL(request.url, `http://${request.headers.host}`);
  try {
    if (url.pathname === '/events') {
      response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      response.write(`data: ${JSON.stringify(publicState())}\n\n`);
      clients.add(response); request.on('close', () => clients.delete(response)); return;
    }
    if (url.pathname === '/api/state') return json(response, 200, publicState());
    if (url.pathname === '/api/host/state') { requireHost(request); return json(response, 200, hostState()); }
    if (request.method === 'POST' && PLAYER_ROUTES.has(url.pathname)) {
      const body = await readBody(request); requirePlayer(request, body.playerId);
    }
    if (request.method === 'POST' && url.pathname === '/api/host/recovery-code') {
      requireHost(request);
      const { playerId } = await readBody(request);
      return json(response, 200, issueRecoveryCode(playerId));
    }
    if (request.method === 'POST' && url.pathname === '/api/recover') {
      const now = Date.now(), address = request.socket.remoteAddress || 'unknown';
      for (const [key, entry] of recoveryAttempts) if (entry.until <= now) recoveryAttempts.delete(key);
      const attempt = recoveryAttempts.get(address) || { count: 0, until: now + 60000 };
      if (++attempt.count > 30) { const error = new Error('嘗試次數過多，請稍候一分鐘再試。'); error.status = 429; throw error; }
      recoveryAttempts.set(address, attempt);
      const { code } = await readBody(request);
      return json(response, 200, recoverPlayer(code));
    }
    if (request.method === 'POST' && url.pathname === '/api/identity') { const { playerId } = await readBody(request); return json(response, 200, identityView(playerId)); }
    if (request.method === 'POST' && url.pathname === '/api/preview') { const { playerId } = await readBody(request); return json(response, 200, previewView(playerId)); }
    if (request.method === 'POST' && url.pathname === '/api/join') {
      if (state.phase !== 'lobby') throw new Error('遊戲已開始，請等待下一場收容協議。');
      const { name } = await readBody(request); const clean = String(name || '').trim().slice(0, 16);
      if (!clean) throw new Error('請輸入玩家名稱。');
      const id = crypto.randomUUID(); state.players[id] = { id, name: clean, resources: INITIAL_RESOURCES, samples: [], totalAcquired: 0, achievements: [] };
      const token = crypto.randomBytes(32).toString('hex'); playerSessions.set(id, token);
      broadcast(); return json(response, 201, { id, token });
    }
    if (request.method === 'POST' && url.pathname === '/api/submit') {
      const { playerId, actions, bids } = await readBody(request); submitActions(playerId, actions, bids); broadcast(); return json(response, 200, publicState());
    }
    if (request.method === 'POST' && url.pathname === '/api/confirm') {
      const { playerId } = await readBody(request); confirmIdentity(playerId); broadcast(); return json(response, 200, publicState());
    }
    if (request.method === 'POST' && url.pathname === '/api/report') {
      const { playerId, targetId } = await readBody(request); reportPlayer(playerId, targetId); broadcast(); return json(response, 200, publicState());
    }
    if (request.method === 'POST' && url.pathname === '/api/use-item') { const { playerId, itemInstanceId, target } = await readBody(request); useItem(playerId, itemInstanceId, target); broadcast(); return json(response, 200, publicState()); }
    if (request.method === 'POST' && url.pathname === '/api/crown-action') { const { playerId, targetId } = await readBody(request); useCrownAction(playerId, targetId); broadcast(); return json(response, 200, publicState()); }
    if (request.method === 'POST' && url.pathname === '/api/skill') { const { playerId, marketId } = await readBody(request); useSkill(playerId, marketId); broadcast(); return json(response, 200, publicState()); }
    if (request.method === 'POST' && url.pathname === '/api/evil-message') { const { playerId, messageIndex } = await readBody(request); sendEvilQuickMessage(playerId, messageIndex); broadcast(); return json(response, 200, { ok: true }); }
    if (request.method === 'POST' && url.pathname === '/api/host/start') { requireHost(request); startRound(); broadcast(); return json(response, 200, publicState()); }
    if (request.method === 'POST' && url.pathname === '/api/host/config') { requireHost(request); const { samplesPerType, decisionSeconds, chiefPlayerId, followupSeconds } = await readBody(request); configureGame(samplesPerType, decisionSeconds, chiefPlayerId, followupSeconds); broadcast(); return json(response, 200, publicState()); }
    if (request.method === 'POST' && url.pathname === '/api/host/timing') { requireHost(request); const { decisionSeconds, followupSeconds } = await readBody(request); configureTiming(decisionSeconds, followupSeconds); broadcast(); return json(response, 200, publicState()); }
    if (request.method === 'POST' && url.pathname === '/api/host/force-resolve') { requireHost(request); forceMarketPass(); broadcast(); return json(response, 200, publicState()); }
    if (request.method === 'POST' && url.pathname === '/api/host/remove-player') { requireHost(request); const { playerId } = await readBody(request); removePlayer(playerId); broadcast(); return json(response, 200, publicState()); }
    if (request.method === 'POST' && url.pathname === '/api/host/end') { requireHost(request); if (state.phase === 'active') throw new Error('樣本轉運站尚未全部完成分配。'); return json(response, 200, publicState()); }
    if (request.method === 'POST' && url.pathname === '/api/host/reset') { requireHost(request); resetGame(); broadcast(); return json(response, 200, publicState()); }
    if (request.method === 'POST' && url.pathname === '/api/host/finalize') { requireHost(request); finalizeGame(true); broadcast(); return json(response, 200, publicState()); }
    const filename = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    const file = path.normalize(path.join(PUBLIC, filename));
    if (!file.startsWith(PUBLIC)) return json(response, 403, { error: '禁止存取' });
    let data = fs.readFileSync(file);
    if (filename === 'player.html') data = Buffer.from(data.toString().replace('</body>', '<script src="/identity.js"></script><script src="/report.js"></script><script src="/skills.js"></script><script src="/preview.js"></script><script src="/evil-chat.js"></script><script src="/items.js"></script><script src="/crown.js"></script></body>'));
    if (filename === 'host.html') data = Buffer.from(data.toString().replace('</body>', '<script src="/host-monitor.js"></script></body>'));
    const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.png': 'image/png' };
    response.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' }); response.end(data);
  } catch (error) { json(response, error.status || 400, { error: error.message || '伺服器錯誤' }); }
});

if (require.main === module) server.listen(PORT, '0.0.0.0', () => console.log(`P.A.N.D.E.M.I.C. running on http://localhost:${PORT}`));
module.exports = { server, state, calculateScore, endgameAdjustment, startRound, submitActions, resetGame, bestElimination, confirmIdentity, finalizeGame, configureGame, useSkill, removePlayer, previewView, forceMarketPass, sendEvilQuickMessage, useItem, useCrownAction };
