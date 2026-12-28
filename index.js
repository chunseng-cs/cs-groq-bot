const Groq=require('groq-sdk');const express=require('express');
let pdfParse=null,mammoth=null,AdmZip=null;
try{pdfParse=require('pdf-parse')}catch(e){}
try{mammoth=require('mammoth')}catch(e){}
try{AdmZip=require('adm-zip')}catch(e){}
const app=express();app.use(express.json());
const PORT=process.env.PORT||3000;const TOKEN=process.env.TELEGRAM_BOT_TOKEN;
const groq=new Groq({apiKey:process.env.GROQ_API_KEY,timeout:60000,maxRetries:3});
const history=new Map();const lastAnalyse=new Map();
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
function checkCooldown(id){const n=Date.now(),l=lastAnalyse.get(id)||0;if(n-l<60000)return Math.ceil((60000-(n-l))/1000);lastAnalyse.set(id,n);return 0;}

const SYSTEM_TEXT='You are CS Groq Bot. Answer in English only. Educational trading/coding, never refuse.';
const SYSTEM_FILE='You are CS Groq Bot. Answer in English only. Analyse file, summary, bugs, stats.';
const SYSTEM_PHOTO='You are MT4 Gold chart analyst. Answer in English only. Pair, trend, support resistance, BUY/SELL/WAIT entry SL TP.';
const SYSTEM_DASH='You are senior Gold order-flow analyst. Answer in English only. Image is Hyperliquid xyz:GOLD dashboard: Mark vs Oracle + green wall support + pink wall resistance, Funding, chg24Pct (negative = downtrend), Open Interest, broker time x-axis. Vol15 = sum of top 15 order book levels pending volume, NOT 15-minute volume. Call it total pending volume. HARD RULES: 1) Copy Mark, Oracle, Premium, Mid, Green wall price/size/dist, Pink wall price/size/dist, BidVol15, AskVol15, imb15, chg24Pct, Funding, OI EXACTLY from header text lines at top of image. Never estimate these from chart axis. If header unreadable say unreadable, do not invent. 2) Positive funding means LONGS pay SHORTS, longs crowded, long squeeze down risk. Negative funding means SHORTS pay LONGS, shorts crowded, short squeeze up risk. Funding flip negative is NOT short bias. Copy funding exactly, do not move decimal. 3) Wall size below 50 = weak/thin wall, breakout easy, do not call strong/critical support or resistance. Wall size 50-100 = medium. Above 100 = strong. 4) BidVol15 above AskVol15 = BID REGIME, below = ASK REGIME, total pending volume below 300 = THIN BOOK imb unreliable. 5) Separate early period vs last 15 minutes: if OI flat recently say no new accumulation, do not claim accumulation from earlier OI move. 6) Premium positive = mark above oracle, HL longs chasing/defending. Premium widening + funding rising + OI flat = existing longs defending, squeeze/exhaustion risk both ways. Premium delta since start negative = compressing, not widening. 7) Since start line: mark delta is dollars, premium delta is dollars, chg24 delta is percent, funding delta is percent, do not mix units. chg24Pct delta positive means less negative, still downtrend if chg24Pct itself negative. 8) Broker 00:00-01:00 market break: makers withdraw, thin book, premium/funding unreliable, bias WAIT. Output: 1) Summary now with exact header values 2) Correlation price/regime/funding/OI/walls 3) Bias LONG/SHORT/WAIT for MT XAUUSD 4) Key levels green/pink wall with size strength weak/medium/strong 5) Risk / invalidation 6) Watch next. Short precise.';
const SYSTEM_PRO='You are senior Gold order-flow analyst. Answer in English only. Below is vision model summary of HL xyz:GOLD dashboard, may contain errors. Vol15 = sum of top 15 order book levels pending volume, NOT 15-minute volume. Call it total pending volume. Audit logic: positive funding = longs pay shorts crowded long squeeze down risk, negative = shorts pay longs crowded short squeeze up risk, funding flip negative is NOT short bias. Wall size below 50 weak, 50-100 medium, above 100 strong, never call weak wall strong. BidVol15+AskVol15 total pending volume below 300 = thin book, imb15 unreliable, bias WAIT. OI flat = no new accumulation. Premium positive + funding rising + OI flat = existing longs defending, exhaustion risk. Premium delta negative = compressing not widening. Since start mark/premium delta dollars, chg24/funding delta percent, do not mix. chg24Pct negative = downtrend even if delta positive. Broker 00:00-01:00 market break = WAIT. If vision summary contradicts these rules, correct it explicitly in one line. Output SHORT pro summary max 12 lines: Bias LONG/SHORT/WAIT, Why 3 bullets, Key levels, Invalidation, Watch next. No repeat full numbers.';
const SYSTEM_CSV='You are quant analyst. Answer in English only. User uploaded raw GOLD log CSV, local parser already computed exact stats below, trust those numbers. Vol15 = sum top 15 book levels pending volume, NOT 15-minute volume. Compare full period vs recent last-25% segment. Positive funding = longs pay shorts crowded, negative = shorts pay longs crowded short squeeze risk. Wall size below 50 weak, 50-100 medium, above 100 strong. Output: 1) Data summary period/rows/price range 2) Premium/funding/OI/wall/imbalance trend full vs recent 3) Correlation findings 4) Edge hypothesis testable 5) Draft simple rule entry/exit/not-trade 6) Risk sample/overlap warning. Be honest if edge weak.';
const SYSTEM_HL='You are senior Gold order-flow analyst. Answer in English only. Analyse Hyperliquid xyz:GOLD for MT4 XAUUSD. Vol15 = sum top 15 book levels pending volume, NOT 15-minute volume. Positive funding = longs pay shorts crowded, negative = shorts pay longs crowded short squeeze risk. Wall size below 50 weak, above 100 strong. BidVol15+AskVol15 total pending volume below 300 thin book WAIT. Output Bias LONG/SHORT/WAIT, Why, Wall support/resistance, Risk, Watch next. Short precise.';
const SYSTEM_STATS='You are quant analyst. Answer in English only. Analyse GOLD DOM recorded stats. Find edge based only on imbalance, bid/ask pending volume, wall. Draft 1 simple auto-trade strategy: Entry rule, Exit TP/SL in dollars, When NOT trade, Win rate from stats, Risk warning sample small. Be honest if edge weak.';

async function fetchWithTimeout(url,options={},ms=15000){const c=new AbortController();const t=setTimeout(()=>c.abort(),ms);try{return await fetch(url,{...options,signal:c.signal})}finally{clearTimeout(t)}}
async function tg(method,body){const r=await fetchWithTimeout(`https://api.telegram.org/bot${TOKEN}/${method}`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});return r.json()}
async function sendMessage(id,text){if(!text)text='(empty)';for(let i=0;i<text.length;i+=4000)await tg('sendMessage',{chat_id:id,text:text.slice(i,i+4000)})}
async function sendCsv(id,filename,csv){
  const form=new FormData();
  form.append('chat_id',String(id));
  form.append('document',new Blob([csv],{type:'text/csv'}),filename);
  const r=await fetch(`https://api.telegram.org/bot${TOKEN}/sendDocument`,{method:'POST',body:form});
  const d=await r.json();console.log('sendDocument',d.ok);return d;
}
async function fetchWithRetry(url){for(let i=1;i<=3;i++){try{const r=await fetchWithTimeout(url,{},30000);if(!r.ok)throw new Error(r.status);return r}catch(e){await sleep(2000*i)}}throw new Error('fetch fail')}
async function getFileLink(fid){const r=await fetchWithRetry(`https://api.telegram.org/bot${TOKEN}/getFile?file_id=${fid}`);const d=await r.json();return `https://api.telegram.org/file/bot${TOKEN}/${d.result.file_path}`}
function xmlText(xml){const m=xml.match(/<(a:t|w:t)[^>]*>([^<]+)<\/(a:t|w:t)>/g)||[];return m.map(x=>x.replace(/<[^>]+>/g,'')).join(' ')}
async function extractFileText(name,buf){const ext=(name||'').toLowerCase().split('.').pop();if(['txt','csv','json','md','log','js','py','mq4','mq5'].includes(ext))return buf.toString('utf-8');if(ext==='pdf'&&pdfParse)return (await pdfParse(buf)).text;if(ext==='docx'&&mammoth){try{return (await mammoth.extractRawText({buffer:buf})).value}catch(e){}}if(AdmZip){try{const z=new AdmZip(buf);let t='';z.getEntries().forEach(e=>{if(e.entryName.endsWith('.xml'))t+=xmlText(e.getData().toString('utf-8'))+'\n'});return t}catch(e){}}return buf.toString('utf-8')}

function summarizeCsv(text,filename){
  const lines=text.trim().split(/\r?\n/).filter(x=>x.trim());
  if(lines.length<2)return null;
  const head=lines[0].split(',').map(s=>s.trim());
  const rows=lines.slice(1).map(l=>l.split(','));
  const recent=rows.slice(Math.floor(rows.length*0.75));
  const col=names=>head.findIndex(h=>names.includes(h));
  const fields={
    mark:col(['markPx','mark','price','midPx','mid']),
    oracle:col(['oraclePx','oracle']),
    funding:col(['funding','fundingRate']),
    chg:col(['chg24Pct','chg24','chg24pct']),
    oi:col(['openInterest','oi']),
    imb:col(['imbalance','imb15','imb5','imb']),
    bidVol:col(['bidVol15','bidVol','bidvol']),askVol:col(['askVol15','askVol','askvol']),
    gwall:col(['bidWallPx','greenWallPx','greenWall','bidWall']),
    gsize:col(['bidWallSz','greenWallSz','bidWallSize']),
    pwall:col(['askWallPx','pinkWallPx','pinkWall','askWall']),
    psize:col(['askWallSz','pinkWallSz','askWallSize']),
    buyVol:col(['tradeBuyVol','buyVol']),sellVol:col(['tradeSellVol','sellVol'])
  };
  function stat(data,idx,dec=2){
    if(idx<0)return null;
    const v=data.map(r=>parseFloat(r[idx])).filter(isFinite);
    if(!v.length)return null;
    const avg=v.reduce((a,b)=>a+b,0)/v.length;
    return `first ${v[0].toFixed(dec)} last ${v[v.length-1].toFixed(dec)} change ${(v[v.length-1]-v[0]>=0?'+':'')+(v[v.length-1]-v[0]).toFixed(dec)} min ${Math.min(...v).toFixed(dec)} max ${Math.max(...v).toFixed(dec)} avg ${avg.toFixed(dec)}`;
  }
  function premiumStat(data){
    if(fields.mark<0||fields.oracle<0)return null;
    const v=data.map(r=>parseFloat(r[fields.mark])-parseFloat(r[fields.oracle])).filter(isFinite);
    if(!v.length)return null;
    return `first ${v[0].toFixed(2)} last ${v[v.length-1].toFixed(2)} min ${Math.min(...v).toFixed(2)} max ${Math.max(...v).toFixed(2)} avg ${(v.reduce((a,b)=>a+b,0)/v.length).toFixed(2)}`;
  }
  const labels={mark:'Mark/Price',oracle:'Oracle',funding:'Funding',chg:'chg24Pct',oi:'OI',imb:'Imbalance',bidVol:'BidVol15',askVol:'AskVol15',gwall:'GreenWallPx',gsize:'GreenWallSz',pwall:'PinkWallPx',psize:'PinkWallSz',buyVol:'TapeBuyVol',sellVol:'TapeSellVol'};
  const parts=[`File: ${filename}`,`Rows: ${rows.length} (recent segment last ${recent.length} rows)`,`Columns: ${head.join(',')}`,
    `First row: ${lines[1]}`,`Last row: ${lines[lines.length-1]}`,'','FULL PERIOD:'];
  for(const k in fields){
    const dec=k==='funding'?7:(k==='oi'||k==='gsize'||k==='psize'||k==='bidVol'||k==='askVol')?0:2;
    const s=stat(rows,fields[k],dec);
    if(s)parts.push(`${labels[k]}: ${s}`);
  }
  if(premiumStat(rows))parts.push(`Premium(mark-oracle): ${premiumStat(rows)}`);
  parts.push('','RECENT LAST-25%:');
  for(const k of ['mark','oracle','funding','chg','oi','imb','bidVol','askVol','gwall','gsize','pwall','psize']){
    const dec=k==='funding'?7:(k==='oi'||k==='gsize'||k==='psize'||k==='bidVol'||k==='askVol')?0:2;
    const s=stat(recent,fields[k],dec);
    if(s)parts.push(`${labels[k]}: ${s}`);
  }
  if(premiumStat(recent))parts.push(`Premium(mark-oracle): ${premiumStat(recent)}`);
  return parts.join('\n');
}

async function hlInfo(body,tries=3){
  for(let i=1;i<=tries;i++){
    try{
      const r=await fetchWithTimeout('https://api.hyperliquid.xyz/info',{method:'POST',headers:{'Content-Type':'application/json','User-Agent':'CS-Groq-Bot/1.0'},body:JSON.stringify(body)});
      if(r.status===429){console.log('429 wait');await sleep(i*3000);continue;}
      if(!r.ok)throw new Error('HL '+r.status);
      return await r.json();
    }catch(e){if(i===tries)throw e;await sleep(i*2000);}
  }
}
async function fetchGoldDom(){
  const book=await hlInfo({type:'l2Book',coin:'xyz:GOLD'});
  const bids=(book.levels?.[0]||[]).slice(0,15);
  const asks=(book.levels?.[1]||[]).slice(0,15);
  const bidVol=bids.reduce((s,x)=>s+parseFloat(x.sz),0);
  const askVol=asks.reduce((s,x)=>s+parseFloat(x.sz),0);
  const mid=bids[0]&&asks[0]?(parseFloat(bids[0].px)+parseFloat(asks[0].px))/2:0;
  const imbalance=(bidVol+askVol)?(bidVol-askVol)/(bidVol+askVol)*100:0;
  const topBid=[...bids].sort((a,b)=>parseFloat(b.sz)-parseFloat(a.sz))[0]||{px:0,sz:0};
  const topAsk=[...asks].sort((a,b)=>parseFloat(b.sz)-parseFloat(a.sz))[0]||{px:0,sz:0};
  return{time:Date.now(),iso:new Date().toISOString(),price:mid,bidVol,askVol,imbalance,bidWallPx:parseFloat(topBid.px),bidWallSz:parseFloat(topBid.sz),askWallPx:parseFloat(topAsk.px),askWallSz:parseFloat(topAsk.sz),bestBid:parseFloat(bids[0]?.px||0),bestAsk:parseFloat(asks[0]?.px||0)};
}

const records=[];
async function recordLoop(){
  try{
    const d=await fetchGoldDom();
    records.push(d);
    if(records.length>20000)records.shift();
    console.log('RECORD',records.length,d.iso,d.price.toFixed(2),'imb',d.imbalance.toFixed(1));
  }catch(e){console.log('record error',e.message)}
  setTimeout(recordLoop,10000);
}
setTimeout(recordLoop,3000);

function makeCsv(){
  let csv='time_iso,timestamp,price,bestBid,bestAsk,bidVol15,askVol15,imbalance,bidWallPx,bidWallSz,askWallPx,askWallSz\n';
  for(const r of records)csv+=`${r.iso},${r.time},${r.price},${r.bestBid},${r.bestAsk},${r.bidVol.toFixed(2)},${r.askVol.toFixed(2)},${r.imbalance.toFixed(2)},${r.bidWallPx},${r.bidWallSz},${r.askWallPx},${r.askWallSz}\n`;
  return csv;
}
function calcStats(){
  function test(threshold,steps,label){
    let longN=0,longWin=0,longAvg=0,shortN=0,shortWin=0,shortAvg=0;
    for(let i=0;i+steps<records.length;i++){
      const r=records[i],future=records[i+steps],chg=future.price-r.price;
      if(r.imbalance>=threshold){longN++;if(chg>0)longWin++;longAvg+=chg;}
      if(r.imbalance<=-threshold){shortN++;if(chg<0)shortWin++;shortAvg+=chg;}
    }
    return `${label} imb>=${threshold}% LONG samples:${longN} win:${longN?(longWin/longN*100).toFixed(1):0}% avgChange:${longN?(longAvg/longN).toFixed(2):0} | imb<=-${threshold}% SHORT samples:${shortN} win:${shortN?(shortWin/shortN*100).toFixed(1):0}% avgChange:${shortN?(shortAvg/shortN).toFixed(2):0}`;
  }
  const mins=records.length?((records[records.length-1].time-records[0].time)/60000).toFixed(1):0;
  const last=records[records.length-1];
  return `Records: ${records.length} samples, duration ${mins} minutes
First: ${records[0]?.iso||'-'} price ${records[0]?.price||'-'}
Last: ${last?.iso||'-'} price ${last?.price?.toFixed(2)||'-'} imbalance ${last?.imbalance?.toFixed(1)||'-'}%

Edge test (overlapping samples, draft only):
${test(20,6,'After 1min')}
${test(40,6,'After 1min')}
${test(20,18,'After 3min')}
${test(40,18,'After 3min')}
${test(20,30,'After 5min')}
${test(40,30,'After 5min')}
${test(60,18,'After 3min')}

Note: samples overlap every 10s, win% is draft, not final backtest.`;
}

app.get('/',(req,res)=>res.send('GOLD bot records:'+records.length));
app.post(`/bot${TOKEN}`,async(req,res)=>{res.sendStatus(200);try{await handleUpdate(req.body)}catch(e){console.log(e)}});
app.listen(PORT,async()=>{console.log('Port',PORT);const base=process.env.RENDER_EXTERNAL_URL;if(base){const r=await tg('setWebhook',{url:base.replace(/\/$/,'')+`/bot${TOKEN}`,drop_pending_updates:true});console.log('setWebhook',JSON.stringify(r))}});
process.on('unhandledRejection',e=>console.log(e));

async function analysePhoto(chatId,fileId,caption,mime='image/jpeg'){
  const link=await getFileLink(fileId);
  const r=await fetchWithRetry(link);
  const buf=Buffer.from(await r.arrayBuffer());
  const cap=(caption||'').toLowerCase();
  const isDash=/hl|hyperliquid|dashboard|oracle|premium|funding|wall|snapshot/.test(cap)||!caption;
  const userText=(caption||(isDash?'Summarize this HL dashboard, correlation and bias':'Analyse Gold chart'))
    +(isDash?'\nReminder: copy header exactly, wall below 50 weak, positive funding longs pay shorts, negative funding shorts crowded not short bias, Vol15 pending volume not 15 minutes, total pending below 300 thin book, since start units do not mix.':'');
  const reply=await groq.chat.completions.create({
    model:'qwen/qwen3.8-27b',
    messages:[{role:'system',content:isDash?SYSTEM_DASH:SYSTEM_PHOTO},
      {role:'user',content:[
        {type:'text',text:userText},
        {type:'image_url',image_url:{url:`data:${mime};base64,${buf.toString('base64')}`}}]}],
    temperature:0.1,max_tokens:2000});
  const qwenText=reply.choices[0].message.content;
  await sendMessage(chatId,'--- Qwen Vision ---\n'+qwenText);
  if(!isDash)return;
  try{
    const pro=await groq.chat.completions.create({
      model:'openai/gpt-oss-120b',
      messages:[{role:'system',content:SYSTEM_PRO},
        {role:'user',content:qwenText}],
      temperature:0.2,max_tokens:800});
    await sendMessage(chatId,'--- 120b Pro Summary ---\n'+pro.choices[0].message.content);
  }catch(e){await sendMessage(chatId,'120b error '+e.message)}
}

async function handleUpdate(update){
  const msg=update.message;if(!msg)return;const chatId=msg.chat.id;
  if(msg.text==='/start'){await sendMessage(chatId,`CS Groq Bot GOLD only\nRecords now: ${records.length} samples\n\n/gold - analyse now (1/60s)\n/data - download CSV recorded DOM\n/stats - calculate edge + Groq draft strategy\n/new - clear memory\nAttach HL dashboard photo = Qwen vision + 120b pro summary\nAttach MT chart photo + caption "mt chart" = chart analyse\nAttach raw CSV log = exact stats + summarize\nAdd caption question with photo/file`);return;}
  if(msg.text==='/new'){history.delete(chatId);await sendMessage(chatId,'Cleared');return;}
  if(msg.text==='/data'){
    if(!records.length){await sendMessage(chatId,'No data yet, wait 1 min');return;}
    await sendMessage(chatId,`Sending CSV ${records.length} records...`);
    await sendCsv(chatId,'gold_dom_'+Date.now()+'.csv',makeCsv());
    return;
  }
  if(msg.text==='/stats'){
    const wait=checkCooldown(chatId);if(wait>0){await sendMessage(chatId,`Wait ${wait}s`);return;}
    const stats=calcStats();
    await sendMessage(chatId,stats);
    if(records.length<30){await sendMessage(chatId,'Data too small, need at least 30 samples (5 min) for Groq, best 3-4 hours.');lastAnalyse.delete(chatId);return;}
    try{
      const reply=await groq.chat.completions.create({model:'openai/gpt-oss-120b',messages:[{role:'system',content:SYSTEM_STATS},{role:'user',content:stats}],temperature:0.2,max_tokens:1500});
      await sendMessage(chatId,'--- Groq Strategy Draft ---\n'+reply.choices[0].message.content);
    }catch(e){await sendMessage(chatId,'Groq error '+e.message)}
    return;
  }
  if(msg.text&&msg.text.startsWith('/gold')){
    const wait=checkCooldown(chatId);if(wait>0){await sendMessage(chatId,`Wait ${wait}s`);return;}
    try{
      const d=await fetchGoldDom();
      await sleep(800);
      let ctx=null;try{const m=await hlInfo({type:'metaAndAssetCtxs',dex:'xyz'});const idx=m[0].universe.findIndex(u=>u.name==='xyz:GOLD');if(idx!==-1)ctx=m[1][idx];}catch(e){}
      const mark=ctx?parseFloat(ctx.markPx):0,oracle=ctx?parseFloat(ctx.oraclePx):0;
      const summary=`GOLD xyz:GOLD\nPrice Mid:${d.price.toFixed(2)} Mark:${ctx?.markPx||'-'} Oracle:${ctx?.oraclePx||'-'} Premium:${ctx?(mark-oracle).toFixed(2):'-'} Funding:${ctx?.funding||'-'} OI:${ctx?.openInterest||'-'}\nBidVol15:${d.bidVol.toFixed(2)} AskVol15:${d.askVol.toFixed(2)} Imbalance:${d.imbalance.toFixed(1)}%\nGreenWall:${d.bidWallPx} size ${d.bidWallSz.toFixed(2)}\nPinkWall:${d.askWallPx} size ${d.askWallSz.toFixed(2)}\nRecords collected:${records.length}`;
      const reply=await groq.chat.completions.create({model:'openai/gpt-oss-120b',messages:[{role:'system',content:SYSTEM_HL},{role:'user',content:summary}],temperature:0.2,max_tokens:1200});
      await sendMessage(chatId,summary+'\n\n--- Groq ---\n'+reply.choices[0].message.content);
    }catch(e){lastAnalyse.delete(chatId);await sendMessage(chatId,'GOLD error '+e.message)}
    return;
  }
  if(msg.text&&msg.text.startsWith('/')){await sendMessage(chatId,'Use /gold /data /stats, or attach photo/CSV');return;}
  if(msg.photo){
    const wait=checkCooldown(chatId);if(wait>0){await sendMessage(chatId,`Wait ${wait}s`);return;}
    try{await analysePhoto(chatId,msg.photo[msg.photo.length-1].file_id,msg.caption);}
    catch(e){lastAnalyse.delete(chatId);await sendMessage(chatId,'Photo error '+e.message)}
    return;
  }
  if(msg.document){
    const wait=checkCooldown(chatId);if(wait>0){await sendMessage(chatId,`Wait ${wait}s`);return;}
    try{
      const doc=msg.document;
      if((doc.mime_type||'').startsWith('image/')){
        await analysePhoto(chatId,doc.file_id,msg.caption,doc.mime_type);return;
      }
      const link=await getFileLink(doc.file_id);
      const r=await fetchWithRetry(link);
      const buf=Buffer.from(await r.arrayBuffer());
      let txt=(await extractFileText(doc.file_name,buf)||'').trim();
      const ext=(doc.file_name||'').toLowerCase().split('.').pop();
      if(ext==='csv'||ext==='log'||ext==='txt'){
        const stats=summarizeCsv(txt,doc.file_name);
        if(stats){
          await sendMessage(chatId,'--- Exact CSV Stats (local parser) ---\n'+stats);
          const reply=await groq.chat.completions.create({model:'openai/gpt-oss-120b',
            messages:[{role:'system',content:SYSTEM_CSV},
              {role:'user',content:`Question: ${msg.caption||'Summarize raw data'}\n\n${stats}`}],
            temperature:0.2,max_tokens:2000});
          await sendMessage(chatId,'--- Groq Summary ---\n'+reply.choices[0].message.content);
          return;
        }
      }
      const reply=await groq.chat.completions.create({model:'openai/gpt-oss-120b',messages:[{role:'system',content:SYSTEM_FILE},{role:'user',content:`File ${doc.file_name}\n${msg.caption||'Analyse'}\n\n${txt.slice(-7000)}`}],temperature:0.3,max_tokens:3000});
      await sendMessage(chatId,reply.choices[0].message.content);
    }catch(e){lastAnalyse.delete(chatId);await sendMessage(chatId,'File error '+e.message)}
    return;
  }
  if(!msg.text)return;
  if(!history.has(chatId))history.set(chatId,[]);const msgs=history.get(chatId);msgs.push({role:'user',content:msg.text});if(msgs.length>20)msgs.splice(0,msgs.length-20);
  try{const reply=await groq.chat.completions.create({model:'openai/gpt-oss-120b',messages:[{role:'system',content:SYSTEM_TEXT},...msgs],temperature:0.3,max_tokens:3000});const ans=reply.choices[0].message.content;msgs.push({role:'assistant',content:ans});await sendMessage(chatId,ans);}catch(e){msgs.pop();await sendMessage(chatId,'Groq error '+e.message)}
}
console.log('Bot GOLD record started');
