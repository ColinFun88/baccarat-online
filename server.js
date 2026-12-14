// 百家樂連線版 — Render 免費版獨立伺服器（零外部依賴，Node 內建 http）
// 同步方式：前端短輪詢（約 800ms）+ POST 動作。伺服器權威發牌結算。
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const ZONES = ['banker','player','tie','bpair','ppair','supersix','anypair','perfectpair','dragonP','dragonB','small','big','lucky7','superlucky7'];
const COUNTDOWN_MS = 20000;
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
  // 燒牌：翻一張，依點數再燒（A=1, 2-9 面值, 10/J/Q/K=10）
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

// ---------- 結算（回傳每單位注額的淨利倍率） ----------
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
      if(sNat&&oNat&&sPts===oPts) return 0; // 雙天牌和退注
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

// ---------- 房間 ----------
function makeAI(i){
  const names=['路單派阿明','穩健派小芬','豪客派大哥','反路派阿哲'];
  return {id:uid(), token:null, name:names[i%4]+'（電腦）', balance:10000, bets:{}, prevBets:{}, isAI:true, lastSeen:now()};
}
function createRoom(hostName, aiCount){
  const {shoe,burn}=newShoe();
  const host={id:uid(), token:uid(), name:hostName||'房主', balance:10000, bets:{}, prevBets:{}, isAI:false, lastSeen:now()};
  const room={code:roomCode(), hostId:host.id, players:[host], phase:'betting', shoe, burn,
    shoeNo:1, round:0, history:[], chat:[], tableType:'commission', allowTopup:true,
    aiCount:Math.max(0,Math.min(4,aiCount|0)), deadline:null, deal:null, created:now()};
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
function aiBet(room, ai){
  ai.bets={};
  if(ai.balance<100) ai.balance+=10000; // 補籌碼
  const main = Math.random()<0.52?'banker':'player';
  const base=[100,200,300,500,1000][Math.floor(Math.random()*5)];
  ai.bets[main]=Math.min(base, ai.balance);
  if(Math.random()<0.25) ai.bets[Math.random()<0.5?'ppair':'bpair']=50;
  if(Math.random()<0.15) ai.bets[['tie','supersix','lucky7','dragonP','dragonB'][Math.floor(Math.random()*5)]]=50;
  if(Math.random()<0.1) ai.bets[main==='banker'?'player':'banker']=Math.floor(base/2); // 對沖
}
function newHand(room){
  if(room.shoe.length<=14){ const s=newShoe(); room.shoe=s.shoe; room.burn=s.burn; room.shoeNo++; room.history=[]; }
  room.phase='betting'; room.deadline=null; room.deal=null;
  for(const p of room.players){ p.prevBets=p.bets||{}; p.bets={}; if(p.isAI) aiBet(room,p); }
}
function startDeal(room){
  if(room.phase!=='betting') return;
  room.preCounts=valueCounts(room.shoe); room.preRemaining=room.shoe.length;
  const {P,B}=dealHands(room);
  const t=now();
  // 揭牌時間：閒1 莊1 閒2 莊2（第三張延後，模擬咪牌節奏）
  const reveal={P:[t+600,t+1800], B:[t+1200,t+2400]};
  if(P.length===3) reveal.P.push(t+3600);
  if(B.length===3) reveal.B.push(t+(P.length===3?4800:3600));
  const lastReveal=Math.max(...reveal.P,...reveal.B);
  room.deal={P,B,reveal,settleAt:lastReveal+1600,settled:false};
  room.phase='dealing'; room.deadline=null;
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
  }
  room.round++;
  room.history.push({round:room.round, P, B, pPts:p, bPts:b, winner, tableType:room.tableType, details, at:now()});
  if(room.history.length>200) room.history.shift();
  room.deal.settled=true; room.phase='settled'; room.nextAt=now()+7000;
}
function tick(room){
  const t=now();
  if(room.phase==='betting'&&room.deadline&&t>=room.deadline) startDeal(room);
  if(room.phase==='dealing'&&room.deal&&!room.deal.settled&&t>=room.deal.settleAt) settle(room);
  if(room.phase==='settled'&&t>=room.nextAt){ syncAI(room); newHand(room); }
}
function valueCounts(shoe){ const c=Array(10).fill(0); for(const card of shoe) c[card.v]++; return c; }
const totalBets = p => Object.values(p.bets).reduce((a,b)=>a+b,0);

// 對外狀態：未翻牌一律遮罩（不送牌面），揭完結算前不送結果/歷史本局
function publicState(room, me){
  tick(room); const t=now();
  const dealing = room.phase==='dealing';
  let cards=null;
  if(room.deal){
    const mask=(arr,times)=>arr.map((c,i)=> t>=times[i]?c:null);
    cards={P:mask(room.deal.P,room.deal.reveal.P), B:mask(room.deal.B,room.deal.reveal.B),
           pCount:room.deal.P.length, bCount:room.deal.B.length};
    // 未揭第三張前不洩漏張數
    if(dealing){ cards.pCount=cards.P.filter(Boolean).length||2; cards.bCount=cards.B.filter(Boolean).length||2;
      cards.P=cards.P.slice(0,Math.max(2,cards.P.filter(Boolean).length));
      cards.B=cards.B.slice(0,Math.max(2,cards.B.filter(Boolean).length)); }
  }
  return {
    code:room.code, phase:room.phase, hostId:room.hostId, tableType:room.tableType,
    allowTopup:room.allowTopup, aiCount:room.aiCount, shoeNo:room.shoeNo, round:room.round,
    deadline:room.deadline, serverNow:t,
    remaining: dealing?room.preRemaining:room.shoe.length,
    counts: dealing?room.preCounts:valueCounts(room.shoe),
    burn:room.burn,
    players:room.players.map(p=>({id:p.id,name:p.name,balance:p.balance,bets:p.bets,isAI:p.isAI,
      online:p.isAI||(t-p.lastSeen<6000), isHost:p.id===room.hostId})),
    meId:me?me.id:null,
    cards,
    history:room.history.slice(-80),
    chat:room.chat.slice(-50),
  };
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
      // 斷線重連：帶 token 回原座位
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
          if(totalBets(me)+amt>me.balance) return err('餘額不足，可先加籌碼');
          me.bets[b.zone]=(me.bets[b.zone]||0)+amt;
          if(!room.deadline) room.deadline=now()+COUNTDOWN_MS; // 放第一注才倒數
          break; }
        case 'clear': if(room.phase!=='betting') return err('已封盤'); me.bets={}; break;
        case 'double': {
          if(room.phase!=='betting') return err('已封盤');
          if(totalBets(me)*2>me.balance) return err('餘額不足以加倍');
          for(const z in me.bets) me.bets[z]*=2; break; }
        case 'repeat': {
          if(room.phase!=='betting') return err('已封盤');
          const prev=me.prevBets||{}; const tot=Object.values(prev).reduce((a,x)=>a+x,0);
          if(!tot) return err('上一局沒有下注');
          if(tot>me.balance) return err('餘額不足');
          me.bets={...prev}; if(!room.deadline) room.deadline=now()+COUNTDOWN_MS; break; }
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
        case 'deal': if(!isHost) return err('只有房主可發牌'); startDeal(room); break;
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
    // 靜態檔案
    let file=url.pathname==='/'?'index.html':url.pathname.slice(1);
    file=path.normalize(file).replace(/^(\.\.[/\\])+/, '');
    const full=path.join(__dirname,'public',file);
    if(!full.startsWith(path.join(__dirname,'public'))||!fs.existsSync(full)||fs.statSync(full).isDirectory()){
      res.writeHead(404,{'Content-Type':'text/plain; charset=utf-8'}); return res.end('Not Found');
    }
    res.writeHead(200,{'Content-Type':MIME[path.extname(full)]||'application/octet-stream'});
    fs.createReadStream(full).pipe(res);
  }catch(e){ send(res,500,{error:String(e&&e.message||e)}); }
});
server.listen(PORT,()=>console.log('Baccarat server listening on',PORT));
