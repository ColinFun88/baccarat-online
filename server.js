// 百家樂練習連線版 — Render 獨立伺服器（零外部依賴，Node 內建 http）
// 同步：前端短輪詢（400ms）+ POST 動作。伺服器權威發牌結算，未翻牌遮罩不外洩。
// 升級版：AI 個性情緒、咪牌（最大注者拖曳、全桌同步）、限紅、精確牌靴組成、結果宣告時序。
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const ZONES = ['banker','player','tie','bpair','ppair','supersix','anypair','perfectpair','dragonP','dragonB','small','big','lucky7','superlucky7'];
const MAIN_ZONES = ['banker','player','tie'];
const COUNTDOWN_MS = 20000;
const LIMITS = {
  off:     {label:'自由練習（不限紅）', mainMin:0,   mainMax:Infinity, sideMin:0,   sideMax:Infinity},
  practice:{label:'練習檯 100–10,000', mainMin:100, mainMax:10000,    sideMin:50,  sideMax:1000},
  mid:     {label:'中場檯 500–50,000', mainMin:500, mainMax:50000,    sideMin:100, sideMax:5000},
  high:    {label:'高額檯 1,000–200,000', mainMin:1000, mainMax:200000, sideMin:100, sideMax:10000},
};
const rooms = new Map();
const uid = () => crypto.randomBytes(8).toString('hex');
const now = () => Date.now();
function roomCode(){ let c; do{ c = String(Math.floor(100000 + Math.random()*900000)); }while(rooms.has(c)); return c; }

// ---------- 牌靴 ----------
function newShoe(){
  const shoe = [];
  for(let d=0; d<8; d++) for(const s of ['S','H','D','C']) for(let r=1; r<=13; r++)
    shoe.push({r, s, v: r>=10?0:r});
  for(let i=shoe.length-1;i>0;i--){ const j=Math.floor(Math.random()*(i+1)); [shoe[i],shoe[j]]=[shoe[j],shoe[i]]; }
  const burn = shoe.pop();
  const burnCount = burn.r===1?1:(burn.r>=10?10:burn.r);
  for(let i=0;i<burnCount;i++) shoe.pop();
  return {shoe, burn};
}
const pts = cards => cards.reduce((a,c)=>a+c.v,0)%10;
const isPair = cards => cards[0].r===cards[1].r;
const isPerfect = cards => isPair(cards) && cards[0].s===cards[1].s;

function dealHands(room){
  const draw = () => room.shoe.pop();
  const P=[draw()], B=[draw()]; P.push(draw()); B.push(draw());
  const p0=pts(P), b0=pts(B);
  let pThird=null;
  if(p0<8 && b0<8){
    if(p0<=5){ pThird=draw(); P.push(pThird); }
    const bp=pts(B);
    let bankerDraw=false;
    if(!pThird) bankerDraw = bp<=5;
    else {
      const t=pThird.v;
      if(bp<=2) bankerDraw=true;
      else if(bp===3) bankerDraw = t!==8;
      else if(bp===4) bankerDraw = t>=2&&t<=7;
      else if(bp===5) bankerDraw = t>=4&&t<=7;
      else if(bp===6) bankerDraw = t===6||t===7;
    }
    if(bankerDraw) B.push(draw());
  }
  return {P,B};
}

// ---------- 結算（每單位注額淨利倍率） ----------
function zoneProfit(zone, P, B, tableType){
  const p=pts(P), b=pts(B), total=P.length+B.length;
  const winner = p>b?'player':(b>p?'banker':'tie');
  const pNat = P.length===2&&p>=8, bNat = B.length===2&&b>=8;
  switch(zone){
    case 'banker':
      if(winner==='tie') return 0;
      if(winner!=='banker') return -1;
      if(tableType==='commission') return 0.95;
      return b===6?0.5:1;
    case 'player': return winner==='tie'?0:(winner==='player'?1:-1);
    case 'tie': return winner==='tie'?8:-1;
    case 'bpair': return isPair(B)?11:-1;
    case 'ppair': return isPair(P)?11:-1;
    case 'supersix': return (winner==='banker'&&b===6)?(B.length===2?12:20):-1;
    case 'anypair': return (isPair(P)||isPair(B))?5:-1;
    case 'perfectpair': {
      const pp=isPerfect(P), bp=isPerfect(B);
      return pp&&bp?200:(pp||bp)?25:-1;
    }
    case 'dragonP': case 'dragonB': {
      const side = zone==='dragonP'?'player':'banker';
      const sPts = side==='player'?p:b, oPts = side==='player'?b:p;
      const sNat = side==='player'?pNat:bNat, oNat = side==='player'?bNat:pNat;
      if(sNat&&oNat&&sPts===oPts) return 0;
      if(winner!==side) return -1;
      if(sNat) return 1;
      const m=sPts-oPts;
      return m>=9?30:m===8?10:m===7?6:m===6?4:m===5?2:m===4?1:-1;
    }
    case 'small': return total===4?1.5:-1;
    case 'big': return total>=5?0.54:-1;
    case 'lucky7': return (winner==='player'&&p===7)?(P.length===2?6:15):-1;
    case 'superlucky7': return (p===7&&b===6)?(total===4?30:total===5?40:100):-1;
  }
  return -1;
}

// ---------- AI 個性與情緒 ----------
const AI_DEFS = [
  {name:'阿哲', style:'路單派', balance:20000, base:300},
  {name:'美玲', style:'穩健派', balance:30000, base:200},
  {name:'大炮', style:'豪客派', balance:100000, base:1000},
  {name:'小葵', style:'反路派', balance:25000, base:250},
];
function makeAI(i){
  const d = AI_DEFS[i%4];
  return {id:uid(), token:null, name:d.name+'（電腦）', aiName:d.name, style:d.style, aiIndex:i%4,
    balance:d.balance, startBalance:d.balance, base:d.base, bets:{}, prevBets:{}, isAI:true, lastSeen:now(),
    mood:'calm', moodLevel:0, moodEvent:'', streak:0, talk:'', fib:0};
}
function moodLabel(m){ return {calm:'冷靜',hot:'上頭',low:'低潮',regret:'懊惱'}[m]||'冷靜'; }
function aiTalk(ai, kind){
  const lines = {
    '阿哲':{win:['龍還在走，跟！','路單不會騙人'],lose:['這路怪怪的…','先看一局'],hot:['氣勢來了，加碼！'],regret:['剛才那把太可惜了'],bet:['跟路走']},
    '美玲':{win:['照節奏就好'],lose:['不追，照自己的節奏'],hot:['還是穩一點'],regret:['沒關係，下一局'],bet:['穩穩押']},
    '大炮':{win:['哈哈！再來大的！'],lose:['輸的要追回來！'],hot:['全壓！怕什麼！'],regret:['差一點就中邊注！'],bet:['邊注全包！']},
    '小葵':{win:['反路成功'],lose:['龍還沒斷…'],hot:['斐波那契走起'],regret:['早知道反著押'],bet:['專打長龍反邊']},
  };
  const pool = (lines[ai.aiName]||{})[kind] || [''];
  ai.talk = pool[Math.floor(Math.random()*pool.length)];
}
function lastWinner(room){ const h=[...room.history].reverse().find(x=>x.winner!=='tie'); return h?h.winner:null; }
function streakOf(room){ let n=0,w=null; for(let i=room.history.length-1;i>=0;i--){ const x=room.history[i].winner;
  if(x==='tie') continue; if(w===null){w=x;n=1;} else if(x===w)n++; else break; } return {winner:w,n}; }
function aiBet(room, ai){
  ai.bets={};
  const lim = LIMITS[room.limits]||LIMITS.off;
  const cap = z => MAIN_ZONES.includes(z)?lim.mainMax:lim.sideMax;
  const floorMin = z => MAIN_ZONES.includes(z)?lim.mainMin:lim.sideMin;
  if(ai.balance < ai.base*2){ const rebuy = ai.aiName==='大炮'?50000:10000; ai.balance+=rebuy; ai.talk='補碼，繼續！'; }
  // 情緒衰減
  ai.moodLevel = Math.max(0, ai.moodLevel-0.18);
  if(ai.moodLevel<0.25 && ai.mood!=='calm'){ ai.mood='calm'; ai.moodEvent=''; }
  const hot = ai.mood==='hot'?1+ai.moodLevel:1;
  const low = ai.mood==='low'?1-0.4*ai.moodLevel:1;
  // 休息機率
  let restP = ai.aiName==='小葵'?0.16:ai.aiName==='美玲'?0.06:0.08;
  if(ai.mood==='low') restP+=0.18*ai.moodLevel;
  if(ai.mood==='regret'&&ai.aiName==='阿哲') restP+=0.15;
  if(Math.random()<restP){ ai.talk='這局看路'; return; }
  const {winner:lw, n:sn} = streakOf(room);
  let main='banker', mult=1;
  if(ai.aiName==='阿哲'){ main = lw||'banker'; if(sn>=3)mult=1.6; if(ai.streak>=2)mult*=1.5; if(ai.streak<=-2)mult*=0.6; }
  else if(ai.aiName==='美玲'){ main = room.tableType==='commission'?'banker':'player'; mult=1; if(ai.streak<=-3)mult=0.7; }
  else if(ai.aiName==='大炮'){ main = Math.random()<0.5?'banker':'player'; mult=1+Math.random(); if(ai.streak<0)mult*=1.5; if(ai.streak>=2)mult*=1.8; }
  else { // 小葵反路 + 斐波那契
    main = lw?(lw==='banker'?'player':'banker'):'player';
    const fibSeq=[1,1,2,3,5,8,13]; mult=fibSeq[Math.min(ai.fib,fibSeq.length-1)]*0.6;
  }
  let amt = Math.round(ai.base*mult*hot*low/50)*50;
  amt = Math.max(floorMin(main)||50, Math.min(amt, cap(main), Math.floor(ai.balance*0.4)));
  if(amt>0) ai.bets[main]=amt;
  const sideP = { '阿哲':0.18,'美玲':0.05,'大炮':0.55,'小葵':0.22 }[ai.aiName] * (ai.mood==='hot'?1.5:1);
  const sidePool = ai.aiName==='大炮'?['ppair','bpair','tie','supersix','dragonP','dragonB','lucky7','superlucky7','perfectpair']
    : ai.aiName==='阿哲'?['ppair','bpair','tie']:['ppair','bpair','anypair'];
  if(Math.random()<sideP){
    const z=sidePool[Math.floor(Math.random()*sidePool.length)];
    const sa=Math.max(floorMin(z)||50, Math.min(Math.round(ai.base*0.25/50)*50||50, cap(z)));
    if(sa>0 && totalBets(ai)+sa<=ai.balance) ai.bets[z]=(ai.bets[z]||0)+sa;
  }
  if(ai.aiName==='大炮'&&Math.random()<0.2){ const z=main==='banker'?'player':'banker';
    const ha=Math.round(amt*0.3/50)*50; if(ha>0&&totalBets(ai)+ha<=ai.balance) ai.bets[z]=ha; }
  if(!ai.talk||Math.random()<0.4) aiTalk(ai, ai.mood==='hot'?'hot':ai.mood==='regret'?'regret':'bet');
}
function aiAfterSettle(room, ai, net, rows, P, B){
  if(net>0){ ai.streak = ai.streak>0?ai.streak+1:1; ai.fib=0; }
  else if(net<0){ ai.streak = ai.streak<0?ai.streak-1:-1; ai.fib=Math.min(ai.fib+1,6); }
  const sideWin = rows.some(r=>r.profit>0&&!MAIN_ZONES.includes(r.zone));
  // 逆轉懊惱：前兩張領先被第三張逆轉
  const p0=(P[0].v+P[1].v)%10, b0=(B[0].v+B[1].v)%10, pf=pts(P), bf=pts(B);
  const reversal = (p0>b0&&bf>pf)||(b0>p0&&pf>bf);
  const damp = ai.aiName==='美玲'?0.45:1;
  if(sideWin&&net>ai.base*3){ ai.mood='hot'; ai.moodLevel=Math.min(1,0.7*damp+0.3); ai.moodEvent='邊注大獎命中'; }
  else if(ai.streak>=3){ ai.mood='hot'; ai.moodLevel=Math.min(1,(0.5+0.15*ai.streak)*damp+ (damp<1?0.2:0)); ai.moodEvent='連勝 '+ai.streak+' 局'; }
  else if(ai.streak<=-3){
    if(ai.aiName==='大炮'){ ai.mood='hot'; ai.moodLevel=0.85; ai.moodEvent='連輸追注'; }
    else if(ai.aiName==='小葵'){ ai.mood='regret'; ai.moodLevel=0.7; ai.moodEvent='反路連輸'; }
    else { ai.mood='low'; ai.moodLevel=Math.min(1,0.65*damp+0.2); ai.moodEvent='連輸 '+(-ai.streak)+' 局'; }
  }
  else if(reversal&&net<0){ ai.mood='regret'; ai.moodLevel=Math.min(1,0.75*damp+0.15); ai.moodEvent='領先被補牌逆轉'; }
  else if(net>0&&ai.mood!=='calm'){ ai.moodLevel*=0.4; if(ai.moodLevel<0.25){ai.mood='calm';ai.moodEvent='追回來了';} }
  aiTalk(ai, net>0?'win':net<0?(ai.mood==='regret'?'regret':'lose'):'bet');
  // 獲利了結：大贏後收起一部分（模擬收起獲利，餘額保留但標記）
  if(ai.balance>ai.startBalance*1.8&&Math.random()<0.5){ ai.talk='贏夠了，收一點起來'; ai.startBalance=ai.balance; }
}

// ---------- 房間 ----------
function createRoom(hostName, aiCount){
  const {shoe,burn}=newShoe();
  const host={id:uid(), token:uid(), name:hostName||'房主', balance:10000, bets:{}, prevBets:{}, isAI:false, lastSeen:now()};
  const room={code:roomCode(), hostId:host.id, players:[host], phase:'betting', shoe, burn,
    shoeNo:1, round:0, history:[], chat:[], tableType:'commission', allowTopup:true, limits:'off',
    aiCount:Math.max(0,Math.min(4,aiCount|0)), deadline:null, deal:null, created:now(),
    preCounts:null, preRankSuit:null, preRemaining:0};
  syncAI(room); rooms.set(room.code, room); newHand(room);
  return {room, host};
}
function syncAI(room){
  const humans=room.players.filter(p=>!p.isAI).length;
  const want=Math.max(0, Math.min(room.aiCount, 5-humans));
  let ais=room.players.filter(p=>p.isAI);
  while(ais.length<want){ const ai=makeAI(ais.length); room.players.push(ai); ais.push(ai); }
  while(ais.length>want){ const ai=ais.pop(); room.players=room.players.filter(p=>p!==ai); }
}
function newHand(room){
  if(room.shoe.length<=14){ const s=newShoe(); room.shoe=s.shoe; room.burn=s.burn; room.shoeNo++; room.history=[]; }
  room.phase='betting'; room.deadline=null; room.deal=null;
  for(const p of room.players){ p.prevBets=p.bets||{}; p.bets={}; if(p.isAI) aiBet(room,p); }
}
function startDeal(room){
  if(room.phase!=='betting') return false;
  room.preCounts=valueCounts(room.shoe);
  room.preRankSuit=rankSuitCounts(room.shoe);
  room.preRemaining=room.shoe.length;
  const {P,B}=dealHands(room);
  const t=now();
  const reveal={P:[t+700,t+2100], B:[t+1400,t+2800]};
  // 咪牌：有第三張時，最大注者（真人）咪最後一張第三牌
  let squeeze=null;
  const thirdSide = B.length===3?'B':(P.length===3?'P':null);
  let maxBet=0, squeezer=null;
  for(const p of room.players){ const tb=totalBets(p); if(tb>maxBet){maxBet=tb;squeezer=p;} }
  if(P.length===3) reveal.P.push(t+4200);
  if(B.length===3) reveal.B.push(t+(P.length===3?5600:4200));
  if(thirdSide && squeezer && !squeezer.isAI && maxBet>0){
    squeeze={playerId:squeezer.id, side:thirdSide, progress:0, done:false,
      startAt:reveal[thirdSide][2]-600, deadline:reveal[thirdSide][2]+11000};
    reveal[thirdSide][2]=Infinity; // 等咪完才揭
  }
  const deal={P,B,reveal,squeeze,settled:false};
  room.deal=deal;
  updateDealTimes(room);
  room.phase='dealing'; room.deadline=null;
  return true;
}
function updateDealTimes(room){
  const d=room.deal; if(!d) return;
  const times=[...d.reveal.P,...d.reveal.B].filter(x=>isFinite(x));
  d.revealDoneAt = d.squeeze&&!d.squeeze.done ? null : Math.max(...times);
  d.settleAt = d.revealDoneAt? d.revealDoneAt+2800 : Infinity; // 宣告橫幅1.2s+飛籌碼預留
}
function settle(room){
  const {P,B}=room.deal; const p=pts(P), b=pts(B);
  const winner=p>b?'player':(b>p?'banker':'tie');
  const details={};
  for(const pl of room.players){
    let net=0; const rows=[];
    for(const [zone,amt] of Object.entries(pl.bets)){
      if(!amt) continue;
      const mult=zoneProfit(zone,P,B,room.tableType);
      const profit=Math.round(amt*mult*100)/100;
      net+=profit; rows.push({zone,amt,mult,profit});
    }
    pl.balance=Math.round((pl.balance+net)*100)/100;
    details[pl.id]={net:Math.round(net*100)/100, rows};
    if(pl.isAI) aiAfterSettle(room, pl, net, rows, P, B);
  }
  room.round++;
  room.history.push({round:room.round, P, B, pPts:p, bPts:b, winner, tableType:room.tableType, details,
    preCounts:room.preCounts, preRankSuit:room.preRankSuit, preRemaining:room.preRemaining, at:now()});
  if(room.history.length>200) room.history.shift();
  room.deal.settled=true; room.phase='settled'; room.nextAt=now()+9000;
}
function tick(room){
  const t=now();
  if(room.phase==='betting'&&room.deadline&&t>=room.deadline) startDeal(room);
  if(room.phase==='dealing'&&room.deal){
    const sq=room.deal.squeeze;
    if(sq&&!sq.done&&t>=sq.deadline){ // 咪牌逾時自動開
      sq.done=true; sq.progress=1; room.deal.reveal[sq.side][2]=t; updateDealTimes(room);
    }
    if(!room.deal.settled&&isFinite(room.deal.settleAt)&&t>=room.deal.settleAt) settle(room);
  }
  if(room.phase==='settled'&&t>=room.nextAt){ syncAI(room); newHand(room); }
}
function valueCounts(shoe){ const c=Array(10).fill(0); for(const card of shoe) c[card.v]++; return c; }
function rankSuitCounts(shoe){ const c=Array.from({length:13},()=>[0,0,0,0]);
  const si={S:0,H:1,D:2,C:3}; for(const card of shoe) c[card.r-1][si[card.s]]++; return c; }
const totalBets = p => Object.values(p.bets).reduce((a,b)=>a+b,0);

function sideHits(P,B,tableType){
  return ZONES.filter(z=>!MAIN_ZONES.includes(z)&&zoneProfit(z,P,B,tableType)>0);
}
// 對外狀態：未翻牌一律遮罩；揭完後才送結果預覽，結算入帳前不送歷史本局
function publicState(room, me){
  tick(room); const t=now();
  const dealing = room.phase==='dealing';
  let cards=null, result=null, squeeze=null;
  if(room.deal){
    const d=room.deal;
    const mask=(arr,times)=>arr.map((c,i)=> t>=times[i]?c:null);
    cards={P:mask(d.P,d.reveal.P), B:mask(d.B,d.reveal.B)};
    if(dealing){
      cards.P=cards.P.slice(0,Math.max(2,cards.P.filter(Boolean).length));
      cards.B=cards.B.slice(0,Math.max(2,cards.B.filter(Boolean).length));
    }
    if(d.squeeze) squeeze={playerId:d.squeeze.playerId, side:d.squeeze.side,
      progress:d.squeeze.progress, done:d.squeeze.done, active:t>=d.squeeze.startAt&&!d.squeeze.done};
    if(d.revealDoneAt&&t>=d.revealDoneAt){
      const p=pts(d.P),b=pts(d.B);
      result={winner:p>b?'player':(b>p?'banker':'tie'), pPts:p, bPts:b, hits:sideHits(d.P,d.B,room.tableType)};
    }
  }
  return {
    code:room.code, phase:room.phase, hostId:room.hostId, tableType:room.tableType,
    allowTopup:room.allowTopup, aiCount:room.aiCount, limits:room.limits,
    limitsLabel:(LIMITS[room.limits]||LIMITS.off).label,
    shoeNo:room.shoeNo, round:room.round,
    deadline:room.deadline, serverNow:t, nextAt:room.phase==='settled'?room.nextAt:null,
    remaining: dealing?room.preRemaining:room.shoe.length,
    counts: dealing?room.preCounts:valueCounts(room.shoe),
    rankSuit: dealing?room.preRankSuit:rankSuitCounts(room.shoe),
    burn:room.burn,
    players:room.players.map(p=>({id:p.id,name:p.name,balance:p.balance,bets:p.bets,isAI:p.isAI,
      online:p.isAI||(t-p.lastSeen<6000), isHost:p.id===room.hostId,
      style:p.style||null, mood:p.isAI?moodLabel(p.mood):null, moodLevel:p.isAI?Math.round(p.moodLevel*100)/100:0,
      moodEvent:p.isAI?p.moodEvent:'', talk:p.isAI?p.talk:'', streak:p.isAI?p.streak:0})),
    meId:me?me.id:null,
    cards, result, squeeze,
    history:room.history.slice(-80),
    chat:room.chat.slice(-50),
  };
}
function validateBets(room, me, bets){
  const lim=LIMITS[room.limits]||LIMITS.off;
  let tot=0;
  for(const [z,amt] of Object.entries(bets)){
    if(!ZONES.includes(z)) return '下注區錯誤';
    if(!(amt>0)) continue;
    const isMain=MAIN_ZONES.includes(z);
    const max=isMain?lim.mainMax:lim.sideMax, min=isMain?lim.mainMin:lim.sideMin;
    if(amt>max) return `超過限紅上限 ${max.toLocaleString()}`;
    if(min&&amt<min) return `低於最低注額 ${min.toLocaleString()}`;
    tot+=amt;
  }
  if(tot>me.balance) return '餘額不足，可先加籌碼';
  return null;
}

// ---------- HTTP ----------
function send(res, code, obj){ const body=JSON.stringify(obj);
  res.writeHead(code,{'Content-Type':'application/json; charset=utf-8'}); res.end(body); }
function readBody(req){ return new Promise(r=>{ let d=''; req.on('data',c=>d+=c); req.on('end',()=>{ try{r(JSON.parse(d||'{}'))}catch{r({})} }); }); }

const MIME={'.html':'text/html; charset=utf-8','.js':'text/javascript','.css':'text/css','.json':'application/json','.png':'image/png','.svg':'image/svg+xml'};
const server=http.createServer(async (req,res)=>{
  const url=new URL(req.url,'http://x');
  try{
    if(url.pathname==='/api/create'&&req.method==='POST'){
      const b=await readBody(req); const {room,host}=createRoom(String(b.name||'房主').slice(0,12), b.aiCount);
      return send(res,200,{code:room.code, token:host.token, state:publicState(room,host)});
    }
    if(url.pathname==='/api/join'&&req.method==='POST'){
      const b=await readBody(req); const room=rooms.get(String(b.code||''));
      if(!room) return send(res,404,{error:'找不到房間，請確認邀請碼'});
      tick(room);
      if(b.token){ const p=room.players.find(x=>x.token===b.token);
        if(p){ p.lastSeen=now(); return send(res,200,{code:room.code,token:p.token,state:publicState(room,p)}); } }
      if(room.players.filter(p=>!p.isAI).length>=5) return send(res,403,{error:'房間真人已滿（5 人）'});
      const p={id:uid(),token:uid(),name:String(b.name||'玩家').slice(0,12),balance:10000,bets:{},prevBets:{},isAI:false,lastSeen:now()};
      room.players.push(p); syncAI(room);
      return send(res,200,{code:room.code,token:p.token,state:publicState(room,p)});
    }
    if(url.pathname==='/api/state'){
      const room=rooms.get(url.searchParams.get('code')||'');
      if(!room) return send(res,404,{error:'房間不存在（伺服器可能已重啟，請重新開房）'});
      const me=room.players.find(p=>p.token===url.searchParams.get('token'));
      if(me) me.lastSeen=now();
      return send(res,200,{state:publicState(room,me)});
    }
    if(url.pathname==='/api/action'&&req.method==='POST'){
      const b=await readBody(req); const room=rooms.get(String(b.code||''));
      if(!room) return send(res,404,{error:'房間不存在'});
      tick(room);
      const me=room.players.find(p=>p.token===b.token);
      if(!me) return send(res,403,{error:'座位不存在，請重新加入'});
      me.lastSeen=now();
      const isHost=me.id===room.hostId;
      const err=m=>send(res,400,{error:m});
      switch(b.type){
        case 'bet': {
          if(room.phase!=='betting') return err('已封盤');
          if(!ZONES.includes(b.zone)) return err('下注區錯誤');
          const amt=Math.floor(Number(b.amount)||0);
          if(amt<=0) return err('金額錯誤');
          const next={...me.bets,[b.zone]:(me.bets[b.zone]||0)+amt};
          const lim=LIMITS[room.limits]||LIMITS.off;
          const max=MAIN_ZONES.includes(b.zone)?lim.mainMax:lim.sideMax;
          if(next[b.zone]>max) return err(`超過限紅上限 ${max.toLocaleString()}`);
          if(totalBets(me)+amt>me.balance) return err('餘額不足，可先加籌碼');
          me.bets=next;
          if(!room.deadline) room.deadline=now()+COUNTDOWN_MS;
          break; }
        case 'setBets': {
          if(room.phase!=='betting') return err('已封盤');
          const bets={};
          for(const [z,a] of Object.entries(b.bets||{})){ const v=Math.floor(Number(a)||0); if(v>0)bets[z]=v; }
          const e=validateBets(room,me,bets); if(e) return err(e);
          me.bets=bets;
          if(totalBets(me)>0&&!room.deadline) room.deadline=now()+COUNTDOWN_MS;
          break; }
        case 'clear': if(room.phase!=='betting') return err('已封盤'); me.bets={}; break;
        case 'clearZone': if(room.phase!=='betting') return err('已封盤'); delete me.bets[b.zone]; break;
        case 'double': {
          if(room.phase!=='betting') return err('已封盤');
          const bets={}; for(const z in me.bets) bets[z]=me.bets[z]*2;
          const e=validateBets(room,me,bets); if(e) return err(e);
          me.bets=bets; break; }
        case 'repeat': {
          if(room.phase!=='betting') return err('已封盤');
          const prev=me.prevBets||{};
          if(!Object.values(prev).reduce((a,x)=>a+x,0)) return err('上一局沒有下注');
          const e=validateBets(room,me,prev); if(e) return err(e);
          me.bets={...prev}; if(!room.deadline) room.deadline=now()+COUNTDOWN_MS; break; }
        case 'squeeze': {
          const d=room.deal;
          if(room.phase!=='dealing'||!d||!d.squeeze||d.squeeze.done) return err('目前不能咪牌');
          if(d.squeeze.playerId!==me.id) return err('由最大注者咪牌');
          const pr=Math.max(0,Math.min(1,Number(b.progress)||0));
          d.squeeze.progress=Math.max(d.squeeze.progress,pr);
          if(pr>=1){ d.squeeze.done=true; d.reveal[d.squeeze.side][2]=now(); updateDealTimes(room); }
          break; }
        case 'topup': {
          if(room.phase==='dealing') return err('發牌中不可調整籌碼');
          if(!isHost&&!room.allowTopup) return err('房主已關閉隊友自行加碼');
          const amt=Number(b.amount)||0;
          if(b.mode==='add') me.balance+=amt;
          else if(b.mode==='set') me.balance=amt;
          else if(b.mode==='reset') me.balance=10000;
          if(me.balance<totalBets(me)) me.balance=totalBets(me);
          me.balance=Math.max(0,Math.round(me.balance*100)/100);
          break; }
        case 'deal': if(!isHost) return err('只有房主可發牌');
          if(room.phase==='betting'){
            const lim=LIMITS[room.limits]||LIMITS.off;
            for(const p of room.players) for(const [z,a] of Object.entries(p.bets)){
              const min=MAIN_ZONES.includes(z)?lim.mainMin:lim.sideMin;
              if(min&&a<min) return err(`${p.name} 有注額低於最低注額 ${min.toLocaleString()}`);
            }
          }
          startDeal(room); break;
        case 'next': if(!isHost) return err('只有房主可開下一局');
          if(room.phase==='settled'){ syncAI(room); newHand(room); } break;
        case 'chat': { const text=String(b.text||'').slice(0,120); if(text)
          room.chat.push({name:me.name,text,at:now()}); break; }
        case 'settings': {
          if(!isHost) return err('只有房主可設定');
          if(b.tableType==='commission'||b.tableType==='nocommission'){
            if(b.tableType!==room.tableType&&room.phase==='betting'){
              room.tableType=b.tableType; const s=newShoe(); room.shoe=s.shoe; room.burn=s.burn;
              room.shoeNo++; room.history=[]; newHand(room);
            } else room.tableType=b.tableType;
          }
          if(typeof b.allowTopup==='boolean') room.allowTopup=b.allowTopup;
          if(b.limits&&LIMITS[b.limits]) room.limits=b.limits;
          if(b.aiCount!=null){ room.aiCount=Math.max(0,Math.min(4,b.aiCount|0)); if(room.phase==='betting') syncAI(room); }
          break; }
        case 'kick': {
          if(!isHost) return err('只有房主可踢人');
          const target=room.players.find(p=>p.id===b.targetId);
          if(target&&!target.isAI&&target.id!==me.id){ room.players=room.players.filter(p=>p!==target); syncAI(room); }
          break; }
        case 'transfer': {
          if(!isHost) return err('只有房主可轉房主');
          const target=room.players.find(p=>p.id===b.targetId);
          if(target&&!target.isAI) room.hostId=target.id;
          break; }
        case 'reset': {
          if(!isHost) return err('只有房主可重置');
          room.round=0; room.history=[]; const s=newShoe(); room.shoe=s.shoe; room.burn=s.burn; room.shoeNo++;
          newHand(room); break; }
        case 'leave': {
          room.players=room.players.filter(p=>p!==me);
          if(isHost){ const next=room.players.find(p=>!p.isAI); if(next) room.hostId=next.id; }
          syncAI(room); break; }
        default: return err('未知動作');
      }
      return send(res,200,{state:publicState(room,me)});
    }
    let file=url.pathname==='/'?'index.html':url.pathname.slice(1);
    file=path.normalize(file).replace(/^(\.\.[/\\])+/, '');
    const full=path.join(__dirname,'public',file);
    if(!full.startsWith(path.join(__dirname,'public'))||!fs.existsSync(full)||fs.statSync(full).isDirectory()){
      res.writeHead(404,{'Content-Type':'text/plain; charset=utf-8'}); return res.end('Not Found');
    }
    const ext=path.extname(full);
    res.writeHead(200,{'Content-Type':MIME[ext]||'application/octet-stream',
      'Cache-Control':ext==='.html'?'no-cache':'public, max-age=3600'});
    fs.createReadStream(full).pipe(res);
  }catch(e){ send(res,500,{error:String(e&&e.message||e)}); }
});
server.listen(PORT,()=>console.log('Baccarat server listening on',PORT));
