import { CONFIG } from './config.js';

const PUB = await fetch('data/public.json?v=18d').then((r) => r.json());
const CHAR = Object.fromEntries(PUB.characters.map((c) => [c.id, c]));
let SPACE = {};
const spotName = (sp, spot) => (SPACE[sp]?.spots || []).find((x) => x.id === spot)?.name || '';
const placeName = (sp, spot) => `${SPACE[sp]?.name || sp}${spot ? ' · ' + spotName(sp, spot) : ''}`;

const { createSupabaseTransport } = await import('./transport-supabase.js');
const T = createSupabaseTransport(CONFIG);
const AI_SEATS = new URLSearchParams(location.search).has('ai');
await T.init();

const $app = document.getElementById('app');
const ui = {
  code: null, view: null, offset: 0, unsub: null,
  session: null, joining: false,
  rulebook: false, rbPage: 0, rbAutoShown: false,
  card: null,
  confirmAct: null,
  player: null,
  showOneRef: null,
  voteSel: null,
  guesses: {},
  epilogue: false, epTab: 'cards',
  banner: null, bannerQ: [], lastRound: 0, lastPhase: null,
  drawPop: null,
  pendingRefs: new Set(),
  gameBuilt: false,
};

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const now = () => Date.now() + ui.offset;
function toast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg; t.hidden = false; clearTimeout(toast._t); toast._t = setTimeout(() => (t.hidden = true), 3200);
}
function inline(s) {
  return esc(s).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/(^|[^*])\*([^*]+?)\*/g, '$1<em>$2</em>');
}
function md(src) {
  const lines = String(src || '').split('\n');
  let out = '', i = 0;
  while (i < lines.length) {
    const l = lines[i];
    if (/^\s*\|/.test(l)) {
      const rows = []; while (i < lines.length && /^\s*\|/.test(lines[i])) rows.push(lines[i++]);
      const cells = (r) => r.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
      const body = rows.filter((r) => !/^\s*\|[\s|:-]+\|\s*$/.test(r));
      out += '<table>' + body.map((r, k) => '<tr>' + cells(r).map((c) => (k === 0 ? `<th>${inline(c)}</th>` : `<td>${inline(c)}</td>`)).join('') + '</tr>').join('') + '</table>';
      continue;
    }
    if (/^\s*[-*] /.test(l)) {
      let items = ''; while (i < lines.length && /^\s*[-*] /.test(lines[i])) items += `<li>${inline(lines[i++].replace(/^\s*[-*] /, ''))}</li>`;
      out += `<ul>${items}</ul>`; continue;
    }
    if (/^\s*\d+[.)] /.test(l)) {
      let items = ''; while (i < lines.length && /^\s*\d+[.)] /.test(lines[i])) items += `<li>${inline(lines[i++].replace(/^\s*\d+[.)] /, ''))}</li>`;
      out += `<ol>${items}</ol>`; continue;
    }
    if (/^>/.test(l)) {
      let q = ''; while (i < lines.length && /^>/.test(lines[i])) q += inline(lines[i++].replace(/^>\s?/, '')) + ' ';
      out += `<blockquote>${q}</blockquote>`; continue;
    }
    const hm = l.match(/^(#{1,4})\s+(.*)/);
    if (hm) { const n = Math.min(4, hm[1].length + 2); out += `<h${n}>${inline(hm[2])}</h${n}>`; i++; continue; }
    if (!l.trim()) { i++; continue; }
    let p = ''; while (i < lines.length && lines[i].trim() && !/^(\s*\||\s*[-*] |\s*\d+[.)] |>|#)/.test(lines[i])) p += inline(lines[i++]) + ' ';
    out += `<p>${p}</p>`;
  }
  return out;
}
function fmtLeft(ms) {
  if (ms == null) return '';
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
const player = (pid) => ui.view?.players.find((p) => p.pid === pid);
const nameOf = (pid) => { const p = player(pid); return p ? (p.charId ? CHAR[p.charId].name : p.nick) : '?'; };
const turnName = (pid) => { const p = player(pid); return p ? (p.charId ? `${CHAR[p.charId].name}(${p.nick})` : p.nick) : '?'; };
const nickOf = (pid) => player(pid)?.nick || '';
const isHost = () => ui.view && ui.view.you && ui.view.you === ui.view.hostPid;
const getNick = () => localStorage.getItem('cw-nick') || '';

async function act(action, okMsg) {
  try {
    const v = await T.action(ui.code, action);
    if (v) onView(v);
    if (okMsg) toast(okMsg);
    return true;
  } catch (e) { toast(e.message); return false; }
}

const imgCache = new Map();
async function cardImg(cardId) {
  if (imgCache.has(cardId)) return imgCache.get(cardId);
  const p = T.cardUrl(ui.view, cardId).catch(() => null);
  imgCache.set(cardId, p);
  return p;
}
function hydrateImages(root = document) {
  root.querySelectorAll('img[data-card]:not([src])').forEach(async (img) => {
    const url = await cardImg(img.dataset.card);
    if (url) img.src = url; else img.classList.add('noimg');
  });
}

function codeFromHash() { const m = location.hash.match(/^#\/r\/([A-Z0-9]{6})$/i); return m ? m[1].toUpperCase() : null; }
function goRoom(code) {
  ui.code = code; location.hash = `#/r/${code}`;
  ui.view = null; ui.gameBuilt = false; ui.rbAutoShown = false; ui.voteSel = null; ui.guesses = {};
  if (ui.unsub) ui.unsub();
  ui.unsub = T.subscribe(code, onView, () => { toast('그런 방이 없습니다.'); leaveToTitle(); });
  render();
}
function leaveToTitle() {
  if (ui.unsub) ui.unsub(); ui.unsub = null;
  ui.code = null; ui.view = null; ui.gameBuilt = false; ui.drawPop = null; ui.pendingRefs.clear(); ui.bannerQ = []; ui.banner = null; history.replaceState(null, '', location.pathname); render();
}
window.addEventListener('hashchange', () => { const c = codeFromHash(); if (c && c !== ui.code) goRoom(c); if (!c && ui.code) leaveToTitle(); });

let autoRejoinTried = false;
function onView(v) {
  ui.offset = v.serverNow - Date.now();
  const prev = ui.view;
  ui.view = v;
  SPACE = v.board?.places || {};
  if (v.me?.rejoinKey) localStorage.setItem('cw-rejoin-' + v.code, v.me.rejoinKey);
  if (!v.member && !autoRejoinTried) {
    autoRejoinTried = true;
    const key = localStorage.getItem('cw-rejoin-' + v.code);
    if (key) { act({ type: 'rejoin', key }); }
  }
  if (v.round && v.round !== ui.lastRound && ['draw', 'discussion'].includes(v.phase)) {
    const actChanged = prev && prev.act && v.act !== prev.act;
    if (prev && prev.phase !== 'lobby') showBanner(`Round ${v.round}`, actChanged ? `${v.act}막 · 새 공간이 열렸다` : `${v.act}막`);
    ui.lastRound = v.round;
  }
  if (prev && prev.phase !== 'lobby' && v.phase === 'draw' && v.turn?.currentPid
      && (prev.turn?.currentPid !== v.turn.currentPid || prev.round !== v.round)) {
    showBanner(`${turnName(v.turn.currentPid)} 힌트 획득`, v.turn.currentPid === v.you ? '내 차례입니다' : '', 2200);
  }
  if (prev?.me && v.me && prev.round && v.round) {
    const had = new Set(prev.me.deck.map((e) => e.ref));
    const fresh = v.me.deck.filter((e) => !had.has(e.ref)).map((e) => ({ ref: e.ref, card: e.card, label: e.link ? '연결 카드' : placeName(e.space, e.spot) }));
    if (fresh.length) openDrawPop(fresh);
  }
  if (prev && prev.phase !== 'discussion' && v.phase === 'discussion') showBanner('토론 시간', v.round >= v.rounds ? '마지막 라운드 · 20분' : '10분');
  if (prev && prev.phase !== 'vote' && v.phase === 'vote') showBanner('최종 투표', '범인이라고 생각하는 사람에게 한 표');
  if (prev && prev.phase === 'vote' && v.phase === 'vote' && prev.vote?.stage !== v.vote?.stage) { ui.voteSel = null; showBanner('재투표', '동표인 사람 가운데서'); }
  if (prev && prev.phase !== 'judge' && v.phase === 'judge') showBanner('비밀 판정', '내 비밀에 대한 추리를 정직하게 O/X로 판정하세요');
  if (prev && prev.phase !== 'result' && v.phase === 'result') showBanner('결과', '');
  if (v.phase === 'reading' && !ui.rbAutoShown && v.member) { ui.rulebook = true; ui.rbPage = 0; ui.rbAutoShown = true; }
  ui.lastPhase = v.phase;
  render();
}
function showBanner(title, sub, ms = 2600) {
  ui.bannerQ.push({ title, sub, ms });
  if (!ui.banner) nextBanner();
}
function nextBanner() {
  const b = ui.bannerQ.shift();
  ui.banner = b || null;
  renderBanner();
  if (b) { clearTimeout(showBanner._t); showBanner._t = setTimeout(nextBanner, b.ms); }
}
function openDrawPop(items) {
  if (ui.drawPop) closeDrawPop();
  for (const it of items) if (it.ref) ui.pendingRefs.add(it.ref);
  ui.drawPop = { items, until: now() + (PUB.timers.cardPopupSeconds || 10) * 1000 };
}
function closeDrawPop() {
  if (!ui.drawPop) return;
  ui.drawPop = null; ui.pendingRefs.clear();
  if (ui.gameBuilt) { renderDrawPop(); renderHand(); }
}
function renderDrawPop() {
  const el = document.getElementById('g-drawpop'); if (!el) return;
  const d = ui.drawPop;
  const key = d ? String(d.until) : '';
  if (el.dataset.key === key) return;
  el.dataset.key = key;
  if (!d) { el.innerHTML = ''; return; }
  el.innerHTML = `<div class="drawpop-bg"><div class="drawpop">
    <button class="x" data-act="drawPopClose" title="손패에 넣기">✕</button>
    <div class="dp-head">${ui.view.phase === 'discussion' ? '받은 카드' : '가져온 카드'}</div>
    <div class="dp-cards">${d.items.map((it) => `<div class="dp-card"><img data-card="${esc(it.card.id)}" alt="">
      <div class="dp-label">${esc(it.label)}</div><div class="dp-text">${esc(it.card.text)}</div></div>`).join('')}</div>
    <div class="dp-foot"><span class="hint small"><span data-popleft></span> 뒤 손패로 들어갑니다</span>
      <button class="primary" data-act="drawPopClose">손패에 넣기</button></div>
  </div></div>`;
  hydrateImages(el);
}

let painted = null; let painting = false; let paintTimer = null; let lastTyped = 0;
function paint(html) {
  if (html === painted) return;
  const f = document.activeElement;
  const keep = f && f.tagName === 'INPUT' && f.id && html.includes(`id="${f.id}"`) ? f : null;
  if (keep && Date.now() - lastTyped < 2500) { clearTimeout(paintTimer); paintTimer = setTimeout(render, 2600); return; }
  const was = keep && { id: keep.id, value: keep.value, a: keep.selectionStart, b: keep.selectionEnd };
  painting = true;
  $app.innerHTML = html; painted = html;
  if (was) { const n = document.getElementById(was.id); n.value = was.value; n.focus({ preventScroll: true }); n.setSelectionRange(was.a, was.b); }
  painting = false;
}
function render() {
  const v = ui.view;
  if (!ui.code) return renderTitle();
  if (!v) return paint(`<div class="boot">방에 연결하는 중…</div>`);
  if (!v.member) return renderOutsider();
  if (v.phase === 'lobby') return renderLobby();
  if (v.phase === 'pick') return renderPick();
  return renderGame();
}

function nickBar() {
  return `<div class="nickbar"><label>닉네임 <input id="nick" maxlength="12" value="${esc(getNick())}" placeholder="닉네임"></label></div>`;
}

function renderTitle() {
  ui.gameBuilt = false;
  paint(`
  <div class="title-screen">
    ${nickBar()}
    <div class="title-center">
      <h1 class="logo">Closed Window</h1>
      <div class="logo-sub">닫힌 창문 · 온라인 머더 미스터리</div>
      <div class="sessions">
        ${PUB.sessions.map((s) => `<button class="session ${ui.session === s.id ? 'on' : ''}" data-act="session" data-id="${s.id}" ${s.enabled ? '' : 'disabled'}>
          <span class="snum">${s.id}</span><span class="sname">${esc(s.name)}</span>${s.enabled ? '' : '<span class="soon">준비 중</span>'}</button>`).join('')}
      </div>
      ${ui.session === 0 ? `
      <div class="room-box">
        <button class="primary big" data-act="create">방 만들기</button>
        <div class="or">또는</div>
        <div class="join-row"><input id="join-code" maxlength="6" placeholder="방 코드 6자리" autocomplete="off"><button data-act="join">들어가기</button></div>
        <details class="rejoin"><summary>게임 도중 다시 들어오기</summary>
          <div class="join-row"><input id="rj-code" maxlength="6" placeholder="방 코드"><input id="rj-key" maxlength="8" placeholder="다시 들어오기 코드"><button data-act="rejoin">다시 들어가기</button></div>
        </details>
      </div>` : `<p class="hint">세션을 고르세요. 지금은 0번 서울 세션만 열려 있습니다.</p>`}
      <p class="hint small">5명이 함께합니다. 목소리는 디스코드로 나눕니다(채팅과 밀담은 다음 단계).</p>
    </div>
  </div>`);
}

function renderOutsider() {
  const v = ui.view;
  paint(`<div class="title-screen">${nickBar()}<div class="title-center">
    <h1 class="logo small">Closed Window</h1>
    <div class="room-box">
      <div class="code-big">${esc(v.code)}</div>
      ${v.phase === 'lobby'
        ? `<p>${v.counts.players}/5명 모였습니다.</p><button class="primary big" data-act="enter" ${v.counts.players >= 5 ? 'disabled' : ''}>이 방에 들어가기</button>`
        : `<p>이미 게임이 시작된 방입니다. 처음 들어올 때 받은 다시 들어오기 코드를 넣어 주세요.</p>
           <div class="join-row"><input id="rj-key" maxlength="8" placeholder="다시 들어오기 코드"><button data-act="rejoin-here">다시 들어가기</button></div>`}
      <button class="link" data-act="home">처음 화면으로</button>
    </div></div></div>`);
}

function renderLobby() {
  ui.gameBuilt = false;
  const v = ui.view;
  const slots = [];
  for (let i = 0; i < 5; i++) {
    const p = v.players[i];
    slots.push(p ? `<li class="slot ${p.connected ? '' : 'off'}"><span class="num">${i + 1}</span><span class="pn">${esc(p.nick)}</span>${p.isHost ? '<span class="crown" title="방장">방장</span>' : ''}${p.bot ? '<span class="you" title="규칙대로 움직이는 AI">AI</span>' : ''}${p.pid === v.you ? '<span class="you">나</span>' : ''}</li>`
      : `<li class="slot empty"><span class="num">${i + 1}</span><span class="pn">기다리는 중…</span></li>`);
  }
  paint(`
  <div class="lobby" style="--bg:url('${esc(PUB.board.normal)}')">
    ${nickBar()}
    <div class="lobby-main">
      <section class="lobby-left">
        <div class="room-code">방 코드 <b>${esc(v.code)}</b> <button data-act="copy">복사</button></div>
        <h2>참가자 ${v.players.length}/5</h2>
        <ol class="slots">${slots.join('')}</ol>
        <div class="lobby-actions">
          ${isHost() ? `<button class="primary big" data-act="startPick" ${v.players.length === 5 ? '' : 'disabled'}>플레이하기</button>
            ${AI_SEATS && v.players.length < 5 ? `<button data-act="addBots" title="혼자 시험해 볼 때 빈자리를 AI로 채웁니다">빈자리 AI로 채우기</button>` : ''}
            ${v.players.some((p) => p.bot) ? `<button data-act="removeBots">AI 빼기</button>` : ''}`
            : `<span class="hint">방장이 시작하면 인물을 고릅니다.</span>`}
          <button class="link" data-act="leave">방 나가기</button>
        </div>
        <p class="hint small">다시 들어오기 코드: <b>${esc(v.me.rejoinKey)}</b> (창을 닫았다가 돌아올 때 씁니다)</p>
      </section>
      <section class="lobby-right">
        <h2>사건 개요</h2>
        <div class="intro">${md(PUB.intro)}</div>
        <h3>등장인물</h3>
        <ul class="cast">${PUB.characters.map((c) => `<li><img src="${esc(c.portrait)}" alt=""><b>${esc(c.name)}</b> ${c.age ? c.age + '세 · ' : ''}${esc(c.job)}</li>`).join('')}</ul>
      </section>
    </div>
  </div>`);
}

function renderPick() {
  ui.gameBuilt = false;
  const v = ui.view; const me = v.me;
  const takenBy = Object.fromEntries(v.players.filter((p) => p.charId).map((p) => [p.charId, p]));
  const waiting = v.players.filter((p) => !p.charId).length;
  paint(`
  <div class="pick-screen">
    ${nickBar()}
    <h2>인물을 고르세요</h2>
    <p class="hint">카드를 눌러 고른 다음 '확정'을 누르면 다른 사람에게 보입니다. 확정 전에는 아무도 모릅니다.</p>
    <div class="char-cards">
      ${PUB.characters.map((c) => {
        const t = takenBy[c.id];
        const mine = me.charId === c.id; const sel = me.pickPending === c.id;
        return `<button class="char-card ${t ? 'taken' : ''} ${mine ? 'mine' : ''} ${sel ? 'sel' : ''}" data-act="pickSelect" data-id="${c.id}" ${t || me.charId ? 'disabled' : ''}>
          <img src="${esc(c.portrait)}" alt="">
          <div class="cname">${esc(c.name)}</div>
          <div class="cmeta">${c.age ? c.age + '세' : '나이 미정'} · ${esc(c.job)}</div>
          ${t ? `<div class="taken-by">${esc(t.nick)}${mine ? ' (나)' : ''}</div>` : ''}
        </button>`;
      }).join('')}
    </div>
    <div class="pick-actions">
      ${me.charId ? `<span class="ok">확정했습니다: ${esc(CHAR[me.charId].name)}</span>`
        : me.pickPending ? `<button class="primary" data-act="pickConfirm">${esc(CHAR[me.pickPending].name)}(으)로 확정</button> <button data-act="pickCancel">다시 고르기</button>`
        : `<span class="hint">인물을 하나 고르세요.</span>`}
      <span class="count">확정 ${5 - waiting}/5</span>
    </div>
    ${isHost() ? `<button class="primary big corner" data-act="startGame">시작하기${waiting ? ` (남은 ${waiting}명은 무작위)` : ''}</button>` : ''}
  </div>`);
}

function buildGame() {
  painted = null;
  $app.innerHTML = `
  <div class="game">
    <header id="g-top"></header>
    <aside id="g-left"><div id="g-players"></div><div class="log-wrap"><h4>공개 기록</h4><div id="g-log"></div></div></aside>
    <main id="g-center"><div id="g-board"></div><div id="g-turn"></div></main>
    <aside id="g-right">
      <div id="g-profile"></div>
      <div id="g-relations"></div>
      <div class="memo-wrap"><h4>메모 <span class="hint small">(나만 봄)</span></h4><textarea id="memo" placeholder="생각나는 것을 적어 두세요."></textarea></div>
      <div id="g-shown"></div>
      <div class="v2-space">채팅과 밀담은 다음 단계에서 이 자리에 들어갑니다. 지금은 디스코드로 이야기합니다.</div>
    </aside>
    <footer id="g-hand"></footer>
    <div id="g-modal"></div>
    <div id="g-drawpop"></div>
    <div id="g-banner"></div>
  </div>`;
  const memo = document.getElementById('memo');
  memo.value = ui.view.me.memo || '';
  let t;
  memo.addEventListener('input', () => { clearTimeout(t); t = setTimeout(() => act({ type: 'memo', text: memo.value }), 1200); });
  ui.gameBuilt = true;
}

function renderGame() {
  if (!ui.gameBuilt || !document.getElementById('g-top')) buildGame();
  renderTop(); renderPlayers(); renderLog(); renderBoard(); renderTurn(); renderProfile(); renderShown(); renderHand(); renderModal(); renderBanner(); renderDrawPop();
  const memo = document.getElementById('memo');
  if (memo && document.activeElement !== memo && memo.value !== (ui.view.me.memo || '')) memo.value = ui.view.me.memo || '';
  hydrateImages();
}

const PHASE_LABEL = { reading: '규칙 읽기', draw: '카드 고르기', discussion: '토론 시간', vote: '최종 투표', judge: '비밀 판정', result: '결과' };
function renderTop() {
  const v = ui.view; const me = v.me;
  let right = '';
  if (v.phase === 'reading') right = `<span class="count">다 읽음 ${v.counts.readDone}/5</span>
     <button class="${me.readDone ? '' : 'primary'}" data-act="readDone">${me.readDone ? '다 읽음 취소' : '다 읽음'}</button>
     ${isHost() ? `<button data-act="hostSkip" title="다 읽지 않은 사람이 있어도 시작">바로 시작(방장)</button>` : ''}`;
  if (v.phase === 'discussion') right = `<span class="timer" data-deadline="${v.discussionEnds}"></span>
     <span class="count">준비 ${v.counts.ready}/5</span>
     <button class="${me.ready ? '' : 'primary'}" data-act="ready">${me.ready ? '준비 취소' : '준비 완료'}</button>
     ${isHost() ? `<button data-act="hostSkip">${v.round >= v.rounds ? '투표로 넘기기' : '다음 라운드'}(방장)</button>` : ''}`;
  if (v.phase === 'draw') right = `<span class="hint">차례대로 카드를 한 장씩 가져갑니다</span>`;
  if (v.phase === 'vote') right = `<span class="count">투표 ${v.counts.voted}/5</span>${isHost() ? `<button data-act="hostSkip" title="끊긴 사람이 있을 때">투표 마감(방장)</button>` : ''}`;
  if (v.phase === 'judge') right = `<span class="count">판정 ${v.counts.judged}/${v.counts.toJudge}</span>${isHost() ? `<button data-act="hostSkip" title="끊긴 사람이 있을 때">판정 마감(방장)</button>` : ''}`;
  if (v.phase === 'result') right = `<button class="primary" data-act="epilogue">후일담 보기</button>`;
  const solo = isHost() && v.players.filter((p) => !p.bot).length === 1;
  if (solo && !['lobby', 'pick', 'result'].includes(v.phase)) right += ui.confirmAct === 'endEarly' ? `<button class="danger" data-act="endEarly">한 번 더 누르면 게임이 끝납니다</button>` : `<button data-act="endEarly" title="혼자 시험할 때만 보입니다">게임 끝내기</button>`;
  document.getElementById('g-top').innerHTML = `
    <div class="tl"><b class="logo-mini">Closed Window</b><span class="code">방 ${esc(v.code)}</span></div>
    <div class="tc">${v.round ? `<b>Round ${v.round}</b> / ${v.rounds} · ${v.act}막 · ` : ''}${PHASE_LABEL[v.phase] || ''}</div>
    <div class="tr">${right}<button data-act="rulebook">규칙서</button>
      <details class="menu"><summary>⋯</summary><div>다시 들어오기 코드<br><b>${esc(me.rejoinKey)}</b><br><span class="hint small">창을 닫아도 이 코드로 같은 자리에 돌아옵니다.</span></div></details></div>`;
}

function tokenDots(n) { return `<span class="tok">${[0, 1].map((i) => `<i class="${i < n ? 'on' : ''}"></i>`).join('')}</span>`; }

function renderPlayers() {
  const v = ui.view;
  const order = v.turn?.order || v.players.map((p) => p.pid);
  const list = [...v.players].sort((a, b) => order.indexOf(a.pid) - order.indexOf(b.pid));
  document.getElementById('g-players').innerHTML = `<h4>${v.turn ? '이번 라운드 차례' : '참가자'}</h4>` + list.map((p) => {
    const c = CHAR[p.charId];
    const cur = v.turn?.currentPid === p.pid;
    const done = v.turn && v.turn.order.indexOf(p.pid) < v.turn.idx;
    return `<button class="pl ${cur ? 'cur' : ''} ${done ? 'done' : ''} ${p.connected ? '' : 'off'} ${p.pid === v.you ? 'me' : ''}" data-act="player" data-pid="${p.pid}">
      <img src="${esc(c?.portrait || '')}" alt="">
      <span class="pinfo"><b>${esc(c?.name || p.nick)}</b>${p.isHost ? ' <span class="crown">방장</span>' : ''}<br>
      <span class="small">${esc(p.nick)}${p.pid === v.you ? ' (나)' : ''}${p.bot ? ' · AI' : ''}${p.connected ? '' : ' · 연결 끊김'}</span></span>
      <span class="pstat">${tokenDots(p.tokensLeft)}<span class="small">카드 ${p.cards.filter((x) => !x.burned).length}</span>
        ${p.exposed ? '<span class="badge red">비밀 들통</span>' : ''}${cur ? '<span class="badge">힌트 획득</span>' : ''}</span>
    </button>`;
  }).join('');
}

function renderLog() {
  const el = document.getElementById('g-log');
  const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 30;
  el.innerHTML = ui.view.log.map((l) => `<div class="lg ${l.type}">${l.type === 'round' ? `<b>${esc(l.text)}</b>` : esc(l.text)}</div>`).join('');
  if (atBottom || !renderLog._init) { el.scrollTop = el.scrollHeight; renderLog._init = true; }
}

function renderBoard() {
  const v = ui.view;
  const myTurn = v.phase === 'draw' && v.turn?.currentPid === v.you;
  const selSp = slotPlace(v.me.mySelection)?.sp;
  document.getElementById('g-board').innerHTML = `
    <div class="board" style="aspect-ratio:${PUB.board.aspect}">
      <img src="${esc(PUB.board.normal)}" alt="보드">
      ${v.board.spaces.map((s) => {
        const h = s.box;
        if (!h) return '';
        const cls = [!s.open ? 'closed' : '', s.selectableForMe ? 'can' : '', selSp === s.id ? 'sel' : '', s.lockedForMe ? 'locked' : '', s.remaining === 0 ? 'empty' : ''].join(' ');
        return `<button class="spot ${cls}" style="left:${h.x}%;top:${h.y}%;width:${h.w}%;height:${h.h}%" data-act="spot" data-id="${s.id}" ${myTurn && s.selectableForMe ? '' : 'tabindex="-1"'}>
          ${s.art ? `<img class="art" data-card="${esc(s.art)}" alt="">` : ''}<span class="sname">${esc(s.name)}</span>
          <span class="scount">${s.open ? `남은 ${s.remaining}장` : '1라운드부터'}</span>
          ${s.lockedForMe ? '<span class="lock" title="이 공간에는 내 금지 카드만 남았습니다">🔒</span>' : ''}
          ${s.spotsLeft != null && s.remaining ? `<span class="sroom${s.spotsLeft ? '' : ' full'}">${s.spotsLeft ? `이번 라운드 빈 장소 ${s.spotsLeft}곳` : '이번 라운드 모두 조사됨'}</span>` : ''}
        </button>`;
      }).join('')}
    </div>`;
  hydrateImages(document.getElementById('g-board'));
}

function extraBtn(v) {
  const t = v.turn, me = v.me; if (!t || t.extra) return '';
  const who = (t.asked || []).map(nameOf).join(', ');
  const btn = t.asked?.includes(v.you) ? '<span class="ok small">추가 조사를 신청했습니다</span>'
    : me.tokensLeft >= 1 && !me.tokenUsedThisRound ? `<button class="${ui.confirmAct === 'tokenDraw' ? 'danger' : ''}" data-act="tokenDraw">${ui.confirmAct === 'tokenDraw' ? '한 번 더 누르면 토큰 1개 사용' : '토큰 1개로 한 장 더'}</button>` : '';
  return `<span class="extra">${btn}${who ? ` <span class="small hint">추가 조사: ${esc(who)}</span>` : ''}</span>`;
}
function renderTurn() {
  const v = ui.view; const el = document.getElementById('g-turn');
  if (v.phase === 'draw' && v.turn && !v.turn.currentPid && v.turn.wrapUntil) {
    const more = !v.turn.extra && v.turn.asked?.length;
    el.innerHTML = `<div class="turnbar"><b>${v.turn.extra ? '추가 조사 끝' : '이번 라운드 힌트 획득 끝'}</b> 가져온 카드를 확인하세요. ${more ? '곧 추가 조사를 시작합니다' : '곧 토론 시간입니다'} <span class="timer" data-deadline="${v.turn.wrapUntil}"></span>${extraBtn(v)}</div>`;
  } else if (v.phase === 'draw' && v.turn) {
    const mine = v.turn.currentPid === v.you;
    const sel = slotPlace(v.me.mySelection);
    const forced = v.turn.forcedH?.includes(v.you) && mine;
    const waiting = v.turn.startsAt && now() < v.turn.startsAt;
    el.innerHTML = mine
      ? `<div class="turnbar mine"><b>${esc(turnName(v.you))} ${v.turn.extra ? '추가 조사' : '힌트 획득'}</b> ${waiting ? '<span class="hint small">곧 시작합니다</span>' : ''} ${forced ? '<span class="badge">' + esc(v.turn.forcedNote || '') + '</span>' : ''}
          <span>${sel ? `고른 카드: <b>${esc(placeName(sel.sp, sel.spot))}</b> ${sel.i + 1}번째 뒷면` : '보드에서 빛나는 공간을 눌러 장소와 카드 뒷면을 고르세요'}</span>
          ${v.turn.picksLeft > 1 ? `<span class="badge">이번 차례에 ${v.turn.picksLeft}장 더</span>` : ''}
          <button class="primary" data-act="confirm" ${sel && !waiting ? '' : 'disabled'}>확정하고 가져오기</button>
          <span class="timer" data-deadline="${v.turn.deadline}"></span>${extraBtn(v)}</div>`
      : `<div class="turnbar"><b>${esc(turnName(v.turn.currentPid))} ${v.turn.extra ? '추가 조사' : '힌트 획득'}</b> ${waiting ? '곧 시작' : '고르는 중'} <span class="timer" data-deadline="${v.turn.deadline}"></span>
          <span class="hint small">시간이 다 되면 자동으로 골라집니다.</span>${extraBtn(v)}</div>`;
  } else if (v.phase === 'vote') {
    const me = v.me; const killer = !!me.isKiller;
    const vkey = JSON.stringify([v.code, v.vote.stage, v.vote.candidates, ui.voteSel, me.vote, killer]);
    if (el.dataset.vkey === vkey && el.querySelector('[data-guess]')) { const c = el.querySelector('[data-votecount]'); if (c) c.textContent = `${v.counts.voted}/5`; return; }
    const rows = v.vote.stage === 1 && !me.vote ? `<div class="guesses"><div class="small hint">${killer
        ? '네 사람마다 그 사람이 숨긴 일을 한 줄씩 적고, 한 사람을 진범으로 몰아가세요. 맞힌 비밀마다 1점, 지목되지 않으면 5점입니다.'
        : '네 사람마다 그 사람이 숨긴 일을 한 줄 적거나, 진범으로 체크하세요(진범으로 체크한 사람의 비밀은 적지 않습니다). 범행 말고 그 사람이 숨긴 다른 일을 적습니다.'}</div>
        ${v.players.filter((p) => p.pid !== v.you).map((p) => { const c = CHAR[p.charId]; const on = ui.voteSel === p.pid; const off = on && !killer;
          return `<div class="guess ${on ? 'sel' : ''}"><img src="${esc(c.portrait)}" alt=""><span>${esc(c.name)}</span>
            <input data-guess="${p.pid}" maxlength="120" ${off ? 'disabled placeholder="진범으로 체크함"' : 'placeholder="이 사람이 숨긴 일 한 줄"'} value="${off ? '' : esc(ui.guesses[p.pid] || '')}">
            <button class="${on ? 'primary' : ''}" data-act="voteSel" data-pid="${p.pid}">${killer ? '진범으로 몰기' : '진범 체크'}</button></div>`; }).join('')}</div>` : '';
    const cands = v.vote.stage > 1 && !me.vote ? `<div class="vote-cands">${v.vote.candidates.map((pid) => {
        const p = player(pid); const c = CHAR[p.charId]; const self = pid === v.you;
        return `<button class="vc ${ui.voteSel === pid ? 'sel' : ''}" data-act="voteSel" data-pid="${pid}" ${self ? 'disabled' : ''}>
          <img src="${esc(c.portrait)}" alt=""><span>${esc(c.name)}</span>${self ? '<span class="small">(나)</span>' : ''}</button>`;
      }).join('')}</div>` : '';
    el.innerHTML = `<div class="votebar"><b>${v.vote.stage > 1 ? `${v.vote.stage}차 투표(동표 재투표)` : '최종 판정'}</b>
      ${rows}${cands}
      ${me.vote && Object.keys(me.guesses || {}).length ? `<div class="small hint">내가 적은 한 줄: ${Object.entries(me.guesses).map(([k, t]) => `${esc(nameOf(k))} – ${esc(t)}`).join(' · ')}</div>` : ''}
      ${me.vote ? `<span class="ok">${esc(nameOf(me.vote))}을(를) ${killer ? '진범으로 몰았습니다' : '진범으로 체크했습니다'}. 모두 내면 투표 결과가 공개됩니다.</span>`
        : `<button class="primary" data-act="vote" ${ui.voteSel ? '' : 'disabled'}>${ui.voteSel ? '다 적었으면 제출' : (killer ? '몰아갈 사람을 고르세요' : '진범을 한 사람 체크하세요')}</button>`}
      <span class="count" data-votecount>${v.counts.voted}/5</span></div>`;
    el.dataset.vkey = vkey;
  } else if (v.phase === 'judge') {
    const j = v.judge;
    el.innerHTML = `<div class="votebar judgebar"><b>비밀 판정</b> <span class="small">${j.accusedPid ? esc(nameOf(j.accusedPid)) + '이(가) 범인으로 지목되었다.' : '아무도 지목되지 않았다.'} 진범은 판정이 끝난 뒤 공개됩니다.</span>
      <div class="small hint">내 비밀에 대해 다른 사람들이 적은 추리입니다. 이 판정만은 부인하지 말고 정직하게 고르세요. 책 맨 뒤 "판정용 비밀 한 줄"의 핵심 가운데 두 가지를 짚었으면 O입니다(핵심이 하나뿐이면 그 하나). O 하나마다 내 '비밀 지키기' 3점에서 1점씩 깎입니다.</div>
      ${j.items.length ? j.items.map((it) => `<div class="jitem"><span>${esc(nameOf(it.byPid))}의 추리: “${esc(it.text)}”</span>
        <button class="${it.mine === true ? 'primary' : ''}" data-act="judge" data-item="${it.id}" data-val="1">O</button><button class="${it.mine === false ? 'primary' : ''}" data-act="judge" data-item="${it.id}" data-val="0">X</button></div>`).join('')
        : '<div class="small hint">내 비밀을 적은 사람이 없습니다. 다른 사람들의 판정을 기다립니다.</div>'}
      ${j.waiting.length ? `<div class="small">판정 중: ${j.waiting.map((pid) => esc(nameOf(pid))).join(', ')}</div>` : ''}</div>`;
  } else if (v.phase === 'result') {
    const r = v.result; const scored = !r.early && Object.values(r.outcomes).some((o) => o.score != null);
    const PART = { hide: '지목 안 됨', guess: '비밀 맞히기', catch: '진범 검거', keep: '비밀 지키기' };
    el.innerHTML = `<div class="resultbar">
      <div class="rhead">${r.early ? '혼자 시험을 일찍 끝냈습니다.' : scored ? (r.caught ? `<b>진범 검거</b>: ${esc(nameOf(r.killerPid))}이(가) 지목되었다.` : `<b>진범 승리</b>: 진범 ${esc(nameOf(r.killerPid))}은(는) 끝까지 지목되지 않았다.${r.accusedPid ? ` 대신 ${esc(nameOf(r.accusedPid))}이(가) 지목되었다.` : ''}`)
        : (r.accusedPid ? `<b>${esc(nameOf(r.accusedPid))}</b>이(가) 범인으로 지목되었다.` : '아무도 지목되지 않았다.') + ` 진범은 <b>${esc(nameOf(r.killerPid))}</b>.`}</div>
      <div class="routs">${[...v.players].sort((a, b) => (r.outcomes[b.pid].score ?? 0) - (r.outcomes[a.pid].score ?? 0)).map((p) => { const o = r.outcomes[p.pid]; return `<span class="ro ${r.early ? '' : o.win ? 'win' : 'lose'}"><b>${esc(CHAR[p.charId].name)}</b> ${esc(p.nick)}${scored ? ` · <b>${o.score}점</b> (${Object.entries(o.parts).map(([k, x]) => `${PART[k]} ${x}`).join(', ')})` : r.early ? '' : ` · ${o.win ? '승리' : '패배'}`}${o.killer ? ' · 진범' : ''}${o.accused && !o.killer ? ' · 지목됨' : ''}</span>`; }).join('')}</div>
      ${!r.early && (r.judged || []).length ? `<div class="small"><b>내 성적표</b>: ${r.judged.filter((it) => it.byPid === v.you).map((it) => `${esc(nameOf(it.ownerPid))} “${esc(it.text)}” <b>${it.correct ? 'O' : 'X'}</b>`).join(' · ') || '적은 추리가 없습니다.'}</div>
        <div class="small">모두의 판정: ${r.judged.map((it) => `${esc(nameOf(it.byPid))} → ${esc(nameOf(it.ownerPid))} ${it.correct ? 'O' : 'X'}${it.judged ? '' : '(판정 없음)'}`).join(' · ')}</div>` : ''}
      ${!r.early && r.truths ? `<div class="small">판정용 비밀 한 줄: ${v.players.map((p) => r.truths[p.pid] ? `${esc(nameOf(p.pid))} – ${esc(r.truths[p.pid].text)}` : '').filter(Boolean).join(' · ')}</div>` : ''}
      <button class="primary" data-act="epilogue">후일담 보기</button>
      ${v.you === v.hostPid ? '<button data-act="closeRoom">방 없애기</button><span class="hint small">모두 후일담을 다 봤으면 눌러 주세요. 끝난 방은 1시간 뒤 저절로 지워집니다.</span>'
        : '<button class="link" data-act="leave">방 나가기</button><span class="hint small">방장이 방을 없애거나, 1시간 뒤 저절로 지워집니다.</span>'}</div>`;
  } else if (v.phase === 'discussion') {
    el.innerHTML = `<div class="turnbar"><b>토론 시간</b> <span class="timer" data-deadline="${v.discussionEnds}"></span>
      <span class="hint small">토큰은 지금 쓸 수 있습니다(라운드마다 한 번). 내 카드를 누르면 건네기, 맞바꾸기, 함께 써 보기를 할 수 있습니다. 모두 '준비 완료'를 누르면 바로 다음 라운드로 갑니다.</span>
      ${(v.me.offersIn || []).map((o) => `<div class="offer"><span><b>${esc(nameOf(o.fromPid))}</b>이(가) 카드를 맞바꾸자고 합니다: ${esc(o.label)}</span>
        <button class="primary" data-act="swapPick" data-id="${o.id}">내놓을 카드 고르기</button><button data-act="swapNo" data-id="${o.id}">거절</button></div>`).join('')}
      ${v.me.offerOut ? `<div class="offer"><span>${esc(nameOf(v.me.offerOut.toPid))}의 답을 기다리는 중입니다(맞바꾸기).</span><button data-act="swapCancel">제안 거두기</button></div>` : ''}</div>`;
  } else el.innerHTML = '';
}

function renderProfile() {
  const v = ui.view; const me = v.me; const c = CHAR[me.charId]; const book = me.storybook;
  document.getElementById('g-profile').innerHTML = `
    <div class="tokens-row">토큰 ${tokenDots(me.tokensLeft)}${me.tokenUsedThisRound ? '<span class="small"> 이번 라운드 사용함</span>' : ''}</div>
    <div class="profile"><img src="${esc(c.portrait)}" alt="">
      <div><b class="pname">${esc(c.name)}</b><div class="small">${c.age ? c.age + '세 · ' : ''}${esc(c.job)}</div>
      <div class="small lead">${esc(book?.lead || '')}</div>
      <button data-act="rulebook">규칙서와 내 책 다시 보기</button></div></div>
    ${me.forbidden ? `<div class="forbidden"><span class="rb"></span> 내 금지 카드${me.forbidden.space ? `: ${esc(placeName(me.forbidden.space, me.forbidden.spot))}` : ' 한 장이 있습니다'}. 내 화면에서만 빨간 뒷면으로 보이고, 가져올 수 없습니다.</div>` : ''}`;
  const rel = book?.sections.find((s) => s.title.startsWith('다른 네 사람'));
  document.getElementById('g-relations').innerHTML = rel ? `<h4>다른 네 사람</h4><div class="rel">${md(rel.body)}</div>` : '';
}

function renderShown() {
  const s = ui.view.me.shownToMe;
  document.getElementById('g-shown').innerHTML = s.length ? `<h4>내가 본 남의 카드</h4><div class="shown">${s.map((x, i) =>
    `<button class="mini" data-act="shown" data-i="${i}">${esc(nameOf(x.fromPid))} · ${esc(x.label)}<span class="small"> (${x.via === 'check' ? '토큰 확인' : x.via === 'given' ? '내가 건넴' : '보여 줌'})</span></button>`).join('')}</div>` : '';
}

function renderHand() {
  const d = ui.view.me.deck.filter((e) => !ui.pendingRefs.has(e.ref));
  document.getElementById('g-hand').innerHTML = `<div class="hand-label">내 카드 ${d.filter((e) => !e.burned).length}장</div><div class="hand">${d.map((e) => `
    <button class="hcard ${e.burned ? 'burned' : ''} ${e.public ? 'pub' : ''} ${e.mySecret ? 'secret' : ''}" data-act="mycard" data-ref="${e.ref}">
      <img data-card="${esc(e.card.id)}" alt="">
      <span class="hl">${e.round}R · ${e.link ? '연결' : esc(SPACE[e.space]?.name || '')}${e.mySecret ? ' · 내 비밀' : ''}${e.burned ? ' · 태움' : e.public ? ' · 공개' : ''}</span>
      <span class="ht">${esc(e.card.text)}</span>
    </button>`).join('')}${d.length ? '' : '<div class="hint">아직 가져온 카드가 없습니다.</div>'}</div>`;
}

function renderBanner() {
  const el = document.getElementById('g-banner'); if (!el) return;
  if (el._b === ui.banner && el.childElementCount === (ui.banner ? 1 : 0)) return;
  el._b = ui.banner;
  el.innerHTML = ui.banner ? `<div class="banner" style="animation-duration:${ui.banner.ms}ms"><div class="bt">${esc(ui.banner.title)}</div><div class="bs">${esc(ui.banner.sub)}</div></div>` : '';
}

function rulebookPages() {
  const me = ui.view.me; const pages = [];
  for (const s of PUB.commonRules) pages.push({ group: '공통 규칙', title: s.title, body: s.body });
  pages.push({ group: '온라인판 안내', title: '이 사이트에서 하는 법', body: ONLINE_GUIDE });
  if (me.storybook) for (const s of me.storybook.sections) pages.push({ group: me.storybook.title, title: s.title, body: s.body });
  return pages;
}
const ONLINE_GUIDE = `- 라운드마다 차례가 오면 보드에서 공간을 누르고, 그 안의 장소를 고른 뒤, 거기 놓인 카드 뒷면 하나를 골라 '확정하고 가져오기'를 누릅니다. 확정하기 전에는 아무도 모릅니다. 한 차례는 ${PUB.timers.turnSeconds}초이고, 시간이 다 되면 고른 뒷면(없으면 고를 수 있는 것 가운데 무작위)을 자동으로 가져옵니다.
- 모든 막에서 한 차례에 한 장씩 가져갑니다.
- 다른 사람에게는 누가 어느 장소에서 카드를 가져갔는지만 보입니다. 카드 내용은 가져간 사람만 봅니다.
- 내 금지 카드는 내 화면에서만 빨간 뒷면으로 보이고 고를 수 없습니다. 다른 사람 눈에는 평범한 뒷면입니다.
- 카드에는 누구의 비밀인지 적혀 있지 않습니다. 내 비밀 카드에만 내 화면에서 '내 비밀' 표시가 붙습니다.
- 토론 시간에 내 카드를 누르면 모두에게 보여 주기, 한 사람에게 보여 주기, 토큰 쓰기를 할 수 있습니다. 다른 사람 카드를 확인하려면 왼쪽 참가자 목록에서 그 사람을 누릅니다.
- 마지막 토론이 끝나면 화면 가운데에서 네 사람의 비밀을 한 줄씩 적고 한 사람을 진범으로 체크해 제출합니다. 투표가 끝나면 내 비밀에 대해 남이 적은 한 줄이 나에게 오고, 내가 O/X로 판정합니다. 판정이 끝나면 점수표가 나옵니다.
- ${PUB.turnOrderNote}
- 목소리 대화는 디스코드로 합니다.`;

function renderModal() {
  const el = document.getElementById('g-modal'); if (!el) return;
  const v = ui.view;
  if (ui.epilogue && v.epilogue) { el.innerHTML = epilogueHtml(); return; }
  if (ui.rulebook) {
    const pages = rulebookPages(); const i = Math.min(ui.rbPage, pages.length - 1); const p = pages[i];
    let lastGroup = '';
    el.innerHTML = `<div class="modal-bg"><div class="modal rulebook">
      <button class="x" data-act="closeModal" title="닫기">✕</button>
      <nav class="toc">${pages.map((q, k) => { const g = q.group !== lastGroup ? `<div class="tg">${esc(q.group)}</div>` : ''; lastGroup = q.group; return g + `<button class="${k === i ? 'on' : ''}" data-act="rbPage" data-i="${k}">${esc(q.title)}</button>`; }).join('')}</nav>
      <article><div class="rg">${esc(p.group)}</div><h2>${esc(p.title)}</h2>${md(p.body)}</article>
      <div class="rb-nav"><button data-act="rbPage" data-i="${i - 1}" ${i === 0 ? 'disabled' : ''}>← 이전</button><span>${i + 1} / ${pages.length}</span><button data-act="rbPage" data-i="${i + 1}" ${i === pages.length - 1 ? 'disabled' : ''}>다음 →</button>
      ${v.phase === 'reading' ? `<span class="count">다 읽음 ${v.counts.readDone}/5</span><button class="${v.me.readDone ? '' : 'primary'}" data-act="readDone">${v.me.readDone ? '다 읽음 취소' : '다 읽음'}</button>` : ''}</div>
    </div></div>`;
    return;
  }
  if (ui.spotPick) { const h = spotPickHtml(); if (h) { el.innerHTML = h; return; } ui.spotPick = null; }
  if (ui.swapFor) { const h = swapPickHtml(); if (h) { el.innerHTML = h; hydrateImages(el); return; } ui.swapFor = null; }
  if (ui.card) { el.innerHTML = cardModalHtml(); hydrateImages(el); return; }
  if (ui.player) { el.innerHTML = playerModalHtml(); return; }
  el.innerHTML = '';
}

function slotPlace(slot) {
  if (!slot || !ui.view) return null;
  for (const s of ui.view.board.spaces) for (const x of s.spots || []) {
    const i = x.slots.findIndex((y) => y.slot === slot);
    if (i >= 0) return { sp: s.id, spot: x.id, i };
  }
  return null;
}

function spotPickHtml() {
  const v = ui.view; const sp = v.board.spaces.find((x) => x.id === ui.spotPick.space);
  if (!sp || !sp.open || !sp.spots) return '';
  const myTurn = v.phase === 'draw' && v.turn?.currentPid === v.you;
  const sel = v.me.mySelection;
  const spot = sp.spots.find((x) => x.id === ui.spotPick.spot);
  const spotList = sp.spots.map((x) => {
    const takeable = x.slots.filter((y) => !y.red).length;
    const roomNote = x.room === 'mine' ? ' · 이번 라운드에 내가 조사함' : x.room === 'taken' ? ' · 이번 라운드에 누가 조사함' : '';
    return `<button class="spotsel ${spot?.id === x.id ? 'on' : ''} ${x.room ? 'taken' : ''}" data-act="spotSel" data-id="${x.id}" ${x.slots.length ? '' : 'disabled'}>
      <b>${esc(x.name)}</b><span class="small">${x.slots.length ? `카드 ${x.slots.length}장${takeable < x.slots.length ? ' · 빨간 뒷면 1' : ''}${roomNote}` : '비었음'}</span></button>`;
  }).join('');
  const backs = spot ? `<div class="backs">${spot.slots.map((y, i) => `<button class="cardback ${y.red ? 'red' : ''} ${sel === y.slot ? 'on' : ''}" data-act="slot" data-slot="${y.slot}" ${y.red || !myTurn || spot.room ? 'disabled' : ''} title="${y.red ? '내 금지 카드라 가져올 수 없습니다' : spot.room ? '이번 라운드에 이미 조사된 장소입니다' : `${i + 1}번째 뒷면`}">
      <span class="bn">${i + 1}</span>${y.red ? '<span class="bx">금지</span>' : ''}</button>`).join('') || '<div class="hint">이 장소는 비었습니다.</div>'}</div>` : '<div class="hint">왼쪽에서 장소를 고르세요.</div>';
  return `<div class="modal-bg"><div class="modal spotpick">
    <button class="x" data-act="closeModal">✕</button>
    <h3>${esc(sp.name)} <span class="small">남은 ${sp.remaining}장</span></h3>
    <div class="sp-body"><div class="spots">${spotList}</div>
      <div class="sp-right">${spot ? `<div class="sp-title">${esc(spot.name)}</div>` : ''}${backs}
      ${myTurn ? `<div class="sp-act"><button class="primary" data-act="confirm" ${sel && slotPlace(sel)?.sp === sp.id ? '' : 'disabled'}>확정하고 가져오기</button>
        <span class="timer" data-deadline="${v.turn.deadline}"></span></div>` : '<div class="hint small">내 차례가 아니라 구경만 할 수 있습니다.</div>'}</div></div>
  </div></div>`;
}

const canGive = (e) => !e.burned && !e.public && !e.link && e.space !== 'H';
const shortText = (t) => (t.length > 34 ? t.slice(0, 34) + '…' : t);
function swapPickHtml() {
  const me = ui.view.me; const o = (me.offersIn || []).find((x) => x.id === ui.swapFor); if (!o) return '';
  const list = me.deck.filter(canGive);
  return `<div class="modal-bg"><div class="modal playerm"><button class="x" data-act="closeModal">✕</button>
    <h3>${esc(nameOf(o.fromPid))}에게 내놓을 카드</h3>
    <div class="small hint">상대가 내놓은 카드: ${esc(o.label)}. 내용은 바꾼 뒤에 보입니다.</div>
    <div class="pcards">${list.map((e) => { const on = ui.confirmAct === 'swap:' + e.ref; return `<div class="pc"><div class="pcl">${e.round}라운드 · ${esc(placeName(e.space, e.spot))}${e.mySecret ? ' · 내 비밀' : ''}</div><div class="pct">${esc(e.card.text)}</div>
      <button class="${on ? 'danger' : ''}" data-act="swapYes" data-ref="${e.ref}">${on ? '한 번 더 누르면 맞바꿈' : '이 카드로 맞바꾸기'}</button></div>`; }).join('') || '<div class="hint">내놓을 수 있는 카드가 없습니다.</div>'}</div></div></div>`;
}
function dealHtml(e) {
  const v = ui.view; const me = v.me;
  if (v.phase !== 'discussion' || e.burned) return '';
  const tab = (id, text, dis = false) => `<button class="${ui.deal === id ? 'on' : ''}" data-act="deal" data-id="${id}" ${dis ? 'disabled' : ''}>${text}</button>`;
  const people = (what) => v.players.filter((p) => p.pid !== v.you).map((p) => { const id = `${what}:${p.pid}`; return `<button class="${ui.confirmAct === id ? 'danger' : ''}" data-act="dealTo" data-id="${id}" data-pid="${p.pid}">${esc(nameOf(p.pid))}${ui.confirmAct === id ? ' (한 번 더)' : ''}</button>`; }).join('');
  let body = '';
  if (ui.deal === 'give') body = `<div class="show-one">이 카드를 아주 건넬 사람: ${people('give')}</div><div class="small hint">누구에게 건넸는지는 모두가 알고, 내용은 둘만 압니다. 돌려받지 못합니다.</div>`;
  if (ui.deal === 'swap') body = `<div class="show-one">맞바꾸자고 할 사람: ${people('swap')}</div><div class="small hint">상대가 내놓을 카드를 고르면 바뀝니다. 바뀌기 전에는 서로 내용을 못 봅니다.</div>`;
  const used = me.combine;
  if (ui.deal === 'combine') body = used ? '' : `<div class="combine">함께 써 볼 카드(라운드마다 한 번):
    ${me.deck.filter((x) => x.ref !== e.ref && !x.burned).map((x) => { const id = 'combine:' + x.ref; return `<button class="mini ${ui.confirmAct === id ? 'danger' : ''}" data-act="combine" data-id="${id}" data-ref="${x.ref}">${ui.confirmAct === id ? '한 번 더 누르면 써 보기 · ' : ''}${esc(shortText(x.card.text))}</button>`; }).join('') || '<span class="hint">다른 카드가 없습니다.</span>'}</div>`;
  return `<div class="deal"><div class="deal-tabs">${tab('give', '건네기', !canGive(e))}${tab('swap', '맞바꾸기', !canGive(e))}${tab('combine', '다른 카드와 함께 써 보기', !!used)}</div>${body}
    ${used ? `<div class="small ${used.ok ? 'ok' : 'hint'}">이번 라운드에 함께 써 본 결과: ${esc(used.text)}</div>` : ''}</div>`;
}

function cardModalHtml() {
  const v = ui.view; const me = v.me; const c = ui.card;
  let card, label = '', actions = '';
  const disc = v.phase === 'discussion';
  const canToken = disc && !me.tokenUsedThisRound;
  const btn = (id, text, cls = '', dis = false, note = '') => {
    const confirming = ui.confirmAct === id;
    return `<button class="${cls} ${confirming ? 'danger' : ''}" data-act="cardAct" data-id="${id}" ${dis ? 'disabled' : ''}>${confirming ? '한 번 더 누르면 실행' : text}</button>${note ? `<span class="small hint">${note}</span>` : ''}`;
  };
  if (c.kind === 'mine') {
    const e = me.deck.find((x) => x.ref === c.ref); if (!e) return '';
    card = e.card; label = `${e.round}라운드 · ${e.link ? '연결 카드' : placeName(e.space, e.spot)}`;
    const ownSecret = !!e.mySecret;
    const live = !e.burned;
    if (live && ['draw', 'discussion'].includes(v.phase)) {
      actions += btn('showAll', '모두에게 그대로 보여 주기', '', e.public || ownSecret,
        ownSecret ? '내 비밀 카드는 보여 줄 수 없습니다.' : e.public ? '이미 공개됨' : '공짜. 누구의 비밀인지는 드러나지 않습니다.');
      actions += `<div class="show-one">한 사람에게만 보여 주기(공짜, 보여 줬다는 사실은 모두에게 보임):
        ${v.players.filter((p) => p.pid !== v.you).map((p) => `<button data-act="showOne" data-pid="${p.pid}">${esc(nameOf(p.pid))}</button>`).join('')}</div>`;
    }
    actions += dealHtml(e);
    if (live && !ownSecret && !e.public) {
      const from = me.revealFromRound || 7;
      actions += btn('reveal', `토큰 1개로 모두에게 공개(${from}라운드부터)`, 'warn', !(canToken && me.tokensLeft >= 1 && v.round >= from),
        `공개해도 그 자리에서 지는 사람은 없습니다.${!disc ? ' 토론 시간에만.' : v.round < from ? ` ${from}라운드부터.` : ''}`);
    }
    if (live && !e.public) actions += btn('burn', '토큰 2개로 태우기', 'warn', !canToken || me.tokensLeft < 2, `게임에서 뺍니다. 몇 라운드 어느 공간 카드인지는 모두에게 알려집니다.${disc ? '' : ' 토론 시간에만.'}`);
  } else if (c.kind === 'shown') {
    const s = me.shownToMe[c.i]; card = s.card; label = `${nameOf(s.fromPid)}의 카드 · ${s.label} (${s.via === 'check' ? '토큰으로 확인' : s.via === 'given' ? '내가 건넨 카드' : '보여 줌'})`;
  } else if (c.kind === 'public') {
    card = c.card; label = c.label;
  }
  if (!card) return '';
  return `<div class="modal-bg"><div class="modal cardm">
    <button class="x" data-act="closeModal">✕</button>
    <div class="cardbig"><img data-card="${esc(card.id)}" alt=""><div class="ctext">${esc(card.text)}</div></div>
    <div class="cside"><div class="clabel">${esc(label)}</div>
      ${c.kind === 'mine' && me.deck.find((x) => x.ref === c.ref)?.mySecret ? '<div class="badge red">내 비밀</div>' : ''}
      <div class="cactions">${actions}</div></div>
  </div></div>`;
}

function playerModalHtml() {
  const v = ui.view; const p = player(ui.player); if (!p) return '';
  const canCheck = v.phase === 'discussion' && !v.me.tokenUsedThisRound && v.me.tokensLeft >= 1 && p.pid !== v.you;
  return `<div class="modal-bg"><div class="modal playerm">
    <button class="x" data-act="closeModal">✕</button>
    <h3>${esc(nameOf(p.pid))} <span class="small">${esc(p.nick)}</span> ${tokenDots(p.tokensLeft)}</h3>
    <div class="pcards">${p.cards.map((x) => `<div class="pc ${x.burned ? 'burned' : ''} ${x.public ? 'pub' : ''}">
      <div class="pcl">${x.round}라운드 · ${x.link ? '연결 카드' : esc(placeName(x.space, x.spot))}</div>
      ${x.public ? `<div class="pct">${esc(x.card.text)}</div>` : x.burned ? '<div class="pct small">태움</div>' : '<div class="pct back">비공개</div>'}
      ${p.pid !== v.you && x.checkable ? (ui.confirmAct === 'check:' + x.ref
        ? `<button class="danger" data-act="check" data-ref="${x.ref}">한 번 더 누르면 토큰 1개 사용</button>`
        : `<button data-act="check" data-ref="${x.ref}" ${canCheck ? '' : 'disabled'}>토큰 1개로 확인</button>`) : ''}
    </div>`).join('') || '<div class="hint">아직 카드가 없습니다.</div>'}</div>
    <p class="hint small">확인은 토론 시간에, 라운드마다 한 번 쓸 수 있습니다. 모두에게 공개된 카드는 확인할 수 없습니다.</p>
  </div></div>`;
}

function epilogueHtml() {
  const v = ui.view; const ep = v.epilogue;
  const tabs = [['cards', '모든 카드'], ...PUB.characters.map((c) => [c.id, c.name + '의 책']), ['votes', '투표 기록']];
  let body = '';
  if (ui.epTab === 'cards') {
    const by = {};
    for (const c of ep.cards) (by[c.space] = by[c.space] || []).push(c);
    body = Object.entries(by).map(([sp, cs]) => `<h3>${esc(SPACE[sp]?.name || sp)}</h3><ol class="allcards">${cs.map((c) =>
      `<li>${c.secretOf ? `<span class="badge red">비밀 · ${esc(CHAR[c.secretOf].name)}</span> ` : ''}${esc(c.text)}</li>`).join('')}</ol>`).join('');
  } else if (ui.epTab === 'votes') {
    body = ep.votes.map((h) => `<h3>${h.stage}차 투표</h3><ul>${h.ballots.map((b) => `<li>${esc(nameOf(b.from))} → ${b.to ? esc(nameOf(b.to)) : '기권'}</li>`).join('')}</ul>`).join('');
  } else {
    const b = ep.storybooks[ui.epTab];
    body = `<h2>${esc(b.title)}</h2><p>${esc(b.lead)}</p>` + b.sections.map((s) => `<h3>${esc(s.title)}</h3>${md(s.body)}`).join('');
  }
  return `<div class="modal-bg"><div class="modal epilogue">
    <button class="x" data-act="closeModal">✕</button>
    <h2>후일담</h2>
    <p>진범은 ${esc(CHAR[ep.killer].name)}였다. 이제 모든 책과 카드를 볼 수 있습니다. ${CONFIG.novelSiteUrl ? `<a href="${esc(CONFIG.novelSiteUrl)}" target="_blank" rel="noopener">소설 『닫힌 창문』 읽으러 가기</a>` : ''}</p>
    <div class="tabs">${tabs.map(([id, n]) => `<button class="${ui.epTab === id ? 'on' : ''}" data-act="epTab" data-id="${id}">${esc(n)}</button>`).join('')}</div>
    <div class="epbody">${body}</div>
  </div></div>`;
}

document.addEventListener('click', async (ev) => {
  const b = ev.target.closest('[data-act]'); if (!b || b.disabled) return;
  const a = b.dataset.act; const v = ui.view;
  const nick = () => { const n = (document.getElementById('nick')?.value || '').trim(); if (n) localStorage.setItem('cw-nick', n); return n; };
  switch (a) {
    case 'session': ui.session = Number(b.dataset.id); return renderTitle();
    case 'create': {
      const n = nick(); if (!n) return toast('닉네임을 먼저 적어 주세요.');
      try { const code = await T.createRoom(n, 0); goRoom(code); } catch (e) { toast(e.message); }
      return;
    }
    case 'join': {
      const n = nick(); if (!n) return toast('닉네임을 먼저 적어 주세요.');
      const code = (document.getElementById('join-code').value || '').toUpperCase().trim();
      if (!/^[A-Z0-9]{6}$/.test(code)) return toast('방 코드는 6자리입니다.');
      ui.code = code;
      if (await act({ type: 'join', nick: n })) goRoom(code); else ui.code = null;
      return;
    }
    case 'rejoin': {
      const code = (document.getElementById('rj-code').value || '').toUpperCase().trim();
      const key = (document.getElementById('rj-key').value || '').toUpperCase().trim();
      ui.code = code;
      if (await act({ type: 'rejoin', key })) goRoom(code); else ui.code = null;
      return;
    }
    case 'enter': { const n = nick(); if (!n) return toast('닉네임을 먼저 적어 주세요.'); await act({ type: 'join', nick: n }); return; }
    case 'rejoin-here': { const key = (document.getElementById('rj-key').value || '').toUpperCase().trim(); await act({ type: 'rejoin', key }); return; }
    case 'home': return leaveToTitle();
    case 'leave': if (await act({ type: 'leave' })) leaveToTitle(); return;
    case 'copy': try { await navigator.clipboard.writeText(v.code); toast('방 코드를 복사했습니다.'); } catch { toast(v.code); } return;
    case 'startPick': return act({ type: 'startPick' });
    case 'addBots': return act({ type: 'addBots' });
    case 'removeBots': return act({ type: 'removeBots' });
    case 'pickSelect': return act({ type: 'pickSelect', charId: b.dataset.id });
    case 'pickConfirm': return act({ type: 'pickConfirm' });
    case 'pickCancel': return act({ type: 'pickCancel' });
    case 'startGame': return act({ type: 'startGame' });
    case 'readDone': return act({ type: 'readDone', value: !v.me.readDone });
    case 'ready': return act({ type: 'ready', value: !v.me.ready });
    case 'hostSkip': return act({ type: 'hostSkip' });
    case 'rulebook': ui.rulebook = true; ui.card = null; ui.player = null; return renderModal();
    case 'rbPage': ui.rbPage = Number(b.dataset.i); renderModal(); document.querySelector('.rulebook article')?.scrollTo(0, 0); return;
    case 'closeModal': ui.rulebook = false; ui.card = null; ui.player = null; ui.epilogue = false; ui.spotPick = null; ui.confirmAct = null; ui.swapFor = null; ui.deal = null; return renderModal();
    case 'spot': {
      const s = v.board.spaces.find((x) => x.id === b.dataset.id);
      if (!s?.open) return toast('1라운드가 시작되면 고를 수 있습니다.');
      if (s.lockedForMe) toast('이 공간에는 내 금지 카드만 남았습니다.');
      const cur = slotPlace(v.me.mySelection);
      ui.spotPick = { space: s.id, spot: cur?.sp === s.id ? cur.spot : (s.spots.length === 1 ? s.spots[0].id : null) };
      ui.card = null; ui.player = null; ui.rulebook = false;
      return renderModal();
    }
    case 'spotSel': if (ui.spotPick) { ui.spotPick.spot = b.dataset.id; renderModal(); } return;
    case 'slot': {
      if (v.phase !== 'draw' || v.turn?.currentPid !== v.you) return toast('내 차례가 아닙니다.');
      if (await act({ type: 'select', slot: b.dataset.slot })) renderModal();
      return;
    }
    case 'confirm': { const ok = await act({ type: 'confirm' }); if (ok) { ui.spotPick = null; renderModal(); } return; }
    case 'mycard': ui.card = { kind: 'mine', ref: b.dataset.ref }; ui.confirmAct = null; ui.deal = null; return renderModal();
    case 'shown': ui.card = { kind: 'shown', i: Number(b.dataset.i) }; return renderModal();
    case 'player': {
      if (b.dataset.pid === v.you) return;
      ui.player = b.dataset.pid; ui.confirmAct = null; return renderModal();
    }
    case 'check': {
      const id = 'check:' + b.dataset.ref;
      if (ui.confirmAct !== id) { ui.confirmAct = id; return renderModal(); }
      ui.confirmAct = null;
      if (await act({ type: 'tokenCheck', ref: b.dataset.ref }, '확인한 카드는 오른쪽 "내가 본 남의 카드"에 있습니다.')) {
        ui.player = null; const i = ui.view.me.shownToMe.length - 1; ui.card = { kind: 'shown', i }; renderModal();
      }
      return;
    }
    case 'cardAct': {
      const id = b.dataset.id;
      if (ui.confirmAct !== id) { ui.confirmAct = id; return renderModal(); }
      ui.confirmAct = null;
      const type = { showAll: 'showAll', reveal: 'tokenReveal', burn: 'tokenBurn' }[id];
      await act({ type, ref: ui.card.ref });
      return renderModal();
    }
    case 'revealTo': {
      const id = 'revealTo:' + b.dataset.pid;
      if (ui.confirmAct !== id) { ui.confirmAct = id; b.textContent = `${nameOf(b.dataset.pid)}의 비밀로 적고 공개 (한 번 더)`; b.classList.add('danger'); return; }
      ui.confirmAct = null;
      await act({ type: 'tokenReveal', ref: ui.card.ref, guess: b.dataset.pid }, '공개했습니다. 적은 이름은 투표가 끝난 뒤에 맞춰 봅니다.');
      return renderModal();
    }
    case 'showOne': {
      const id = 'showOne:' + b.dataset.pid;
      if (ui.confirmAct !== id) { ui.confirmAct = id; b.textContent = `${nameOf(b.dataset.pid)}에게 보여 주기 (한 번 더)`; b.classList.add('danger'); return; }
      ui.confirmAct = null;
      await act({ type: 'showOne', ref: ui.card.ref, to: b.dataset.pid }, `${nameOf(b.dataset.pid)}에게 보여 줬습니다.`);
      return;
    }
    case 'tokenDraw': {
      if (ui.confirmAct !== 'tokenDraw') { ui.confirmAct = 'tokenDraw'; return renderTurn(); }
      ui.confirmAct = null; await act({ type: 'tokenDraw' }, '신청했습니다. 모두의 차례가 끝나면 한 장 더 가져옵니다.'); return renderTurn();
    }
    case 'deal': ui.deal = ui.deal === b.dataset.id ? null : b.dataset.id; ui.confirmAct = null; return renderModal();
    case 'dealTo': {
      if (ui.confirmAct !== b.dataset.id) { ui.confirmAct = b.dataset.id; return renderModal(); }
      ui.confirmAct = null; const give = b.dataset.id.startsWith('give:');
      if (await act({ type: give ? 'give' : 'offerSwap', ref: ui.card.ref, to: b.dataset.pid }, give ? `${nameOf(b.dataset.pid)}에게 건넸습니다.` : `${nameOf(b.dataset.pid)}에게 맞바꾸자고 했습니다.`)) { ui.card = null; ui.deal = null; }
      return renderModal();
    }
    case 'combine': {
      if (ui.confirmAct !== b.dataset.id) { ui.confirmAct = b.dataset.id; return renderModal(); }
      ui.confirmAct = null;
      if (await act({ type: 'combine', a: ui.card.ref, b: b.dataset.ref })) toast(ui.view.me.combine?.text || '');
      return renderModal();
    }
    case 'swapPick': ui.swapFor = b.dataset.id; ui.card = null; ui.confirmAct = null; return renderModal();
    case 'swapYes': {
      const id = 'swap:' + b.dataset.ref;
      if (ui.confirmAct !== id) { ui.confirmAct = id; return renderModal(); }
      ui.confirmAct = null; const offer = ui.swapFor; ui.swapFor = null;
      await act({ type: 'answerSwap', id: offer, ref: b.dataset.ref }, '맞바꿨습니다.');
      return renderModal();
    }
    case 'swapNo': return act({ type: 'answerSwap', id: b.dataset.id }, '거절했습니다.');
    case 'swapCancel': return act({ type: 'cancelSwap' });
    case 'voteSel': ui.voteSel = b.dataset.pid; return renderTurn();
    case 'vote': if (ui.voteSel) { const g = { ...ui.guesses }; if (!v.me.isKiller) delete g[ui.voteSel]; await act({ type: 'vote', target: ui.voteSel, guesses: g }); } return;
    case 'judge': await act({ type: 'judge', item: b.dataset.item, value: b.dataset.val === '1' }); return;
    case 'drawPopClose': return closeDrawPop();
    case 'endEarly': {
      if (ui.confirmAct !== 'endEarly') { ui.confirmAct = 'endEarly'; b.textContent = '한 번 더 누르면 게임이 끝납니다'; b.classList.add('danger'); return; }
      ui.confirmAct = null;
      await act({ type: 'endEarly' }, '게임을 일찍 끝냈습니다.');
      return;
    }
    case 'closeRoom': {
      if (ui.confirmAct !== 'closeRoom') { ui.confirmAct = 'closeRoom'; b.textContent = '한 번 더 누르면 모두에게서 방이 없어집니다'; b.classList.add('danger'); return; }
      ui.confirmAct = null;
      if (await act({ type: 'closeRoom' })) { toast('방을 없앴습니다.'); leaveToTitle(); }
      return;
    }
    case 'epilogue': ui.epilogue = true; ui.epTab = 'cards'; return renderModal();
    case 'epTab': ui.epTab = b.dataset.id; renderModal(); document.querySelector('.epbody')?.scrollTo(0, 0); return;
  }
});
document.addEventListener('input', (ev) => {
  lastTyped = Date.now();
  const g = ev.target.closest && ev.target.closest('[data-guess]');
  if (g) ui.guesses[g.dataset.guess] = g.value;
});
function saveNick(ev) {
  if (ev.target.id !== 'nick' || painting) return;
  const n = ev.target.value.trim(); if (n === getNick()) return;
  localStorage.setItem('cw-nick', n);
  if (ui.view?.member && ui.view.phase === 'lobby' && n) act({ type: 'setNick', nick: n });
}
document.addEventListener('change', saveNick);
document.addEventListener('focusout', saveNick);
document.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape' && ui.drawPop) { closeDrawPop(); return; }
  if (ev.key === 'Escape' && (ui.rulebook || ui.card || ui.player || ui.epilogue || ui.spotPick || ui.swapFor)) { ui.swapFor = null; ui.deal = null; ui.rulebook = false; ui.card = null; ui.player = null; ui.epilogue = false; ui.spotPick = null; renderModal(); }
  if (ev.key === 'Enter' && ev.target.id === 'join-code') document.querySelector('[data-act=join]')?.click();
});

setInterval(() => {
  document.querySelectorAll('[data-deadline]').forEach((el) => {
    const d = Number(el.dataset.deadline); if (!d) { el.textContent = ''; return; }
    const left = d - now(); el.textContent = fmtLeft(left); el.classList.toggle('low', left < 15000);
  });
  if (ui.drawPop) {
    const left = ui.drawPop.until - now();
    if (left <= 0) closeDrawPop();
    else document.querySelectorAll('[data-popleft]').forEach((el) => { el.textContent = `${Math.ceil(left / 1000)}초`; });
  }
  const st = ui.view?.turn?.startsAt;
  if (st && ui.gameBuilt && now() >= st && !renderTurn._done?.has(st)) { (renderTurn._done ||= new Set()).add(st); renderTurn(); }
  if (T.maybeTick && ui.view) T.maybeTick(ui.view, now());
}, 250);

const start = codeFromHash();
if (start) goRoom(start); else render();
