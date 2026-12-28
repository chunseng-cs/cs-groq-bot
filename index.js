const Groq = require('groq-sdk');
const express = require('express');
let pdfParse=null,mammoth=null,AdmZip=null;
try{pdfParse=require('pdf-parse')}catch(e){}
try{mammoth=require('mammoth')}catch(e){}
try{AdmZip=require('adm-zip')}catch(e){}
const app=express();app.use(express.json());
const PORT=process.env.PORT||3000;
const TOKEN=process.env.TELEGRAM_BOT_TOKEN;
const groq=new Groq({apiKey:process.env.GROQ_API_KEY,timeout:60000,maxRetries:3});
const history=new Map();const lastAnalyse=new Map();const hlCache=new Map();
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
function checkCooldown(chatId){const now=Date.now();const last=lastAnalyse.get(chatId)||0;const diff=now-last;if(diff<60000)return Math.ceil((60000-diff)/1000);lastAnalyse.set(chatId,now);return 0;}

const SYSTEM_TEXT='You are CS Groq Bot, senior coding assistant powered by Groq openai/gpt-oss-120b. You CAN provide educational trading, scalping, indicators, risk, coding, general chat. Educational only, not financial advice. Never refuse. If code: 1.What it does 2.Bugs 3.Fix code 4.Improve. Answer same language as user, code English.';
const SYSTEM_FILE='You are CS Groq Bot, senior coding assistant Groq openai/gpt-oss-120b. Educational trading only, never refuse. File: 1.What it is 2.Summary 3.Code bugs+fix 4.CSV trend/levels/stats 5.PDF/DOCX/PPTX summarise. Answer same language.';
const SYSTEM_PHOTO='You are CS Groq Bot, expert MT4 Gold chart analyst. Educational only, never refuse. Chart: 1.Pair/timeframe/price/trend 2.Support/resistance exact 3.Indicators 4.Pattern 5.BUY/SELL/WAIT entry SL TP reason. If not chart describe photo. Answer same language.';
const SYSTEM_HL='You are senior Gold order-flow analyst. Analyse Hyperliquid xyz:GOLD perp for MT4 XAUUSD trader. Price may differ few dollars from MT4, use zones. Output: 1.Bias LONG/SHORT/WAIT 2.Why funding/OI/DOM imbalance/walls 3.Key wall support/resistance 4.Risk/invalidation 5.What watch next. Educational only, short, precise. Answer same language as user.';

async function fetchWithTimeout(url,options={},timeoutMs=15000){const c=new AbortController();const t=setTimeout(()=>c.abort(),timeoutMs);try{return await fetch(url,{...options,signal:c.signal})}finally{clearTimeout(t)}}
async function tg(method,body,tries=3){let e;for(let i=1;i<=tries;i++){try{const r=await fetchWithTimeout(`https://api.telegram.org/bot${TOKEN}/${method}`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)},15000);const d=await r.json();if(!d.ok)console.log('TG error',method,d);return d}catch(err){e=err;if(i<tries)await sleep(2000*i)}}throw e}
async function sendMessage(chatId,text){if(!text)text='(empty)';for(let i=0;i<text.length;i+=4000)await tg('sendMessage',{chat_id:chatId,text:text.slice(i,i+4000)})}
async function fetchWithRetry(url,tries=3){let e;for(let i=1;i<=tries;i++){try{const r=await fetchWithTimeout(url,{},30000);if(!r.ok)throw new Error('HTTP '+r.status);return r}catch(err){e=err;await sleep(2000*i)}}throw e}
async function getFileLink(id){const r=await fetchWithRetry(`https://api.telegram.org/bot${TOKEN}/getFile?file_id=${id}`);const d=await r.json();if(!d.ok)throw new Error('getFile failed');return `https://api.telegram.org/file/bot${TOKEN}/${d.result.file_path}`}
function extractTextFromXml(xml){const m=xml.match(/<(a:t|w:t)[^>]*>([^<]+)<\/(a:t|w:t)>/g)||[];return m.map(x=>x.replace(/<[^>]+>/g,'')).join(' ')}
async function extractFileText(name,buffer){const ext=(name||'').toLowerCase().split('.').pop();if(['txt','csv','json','md','log','js','ts','py','html','xml','mq4','mq5','mql5'].includes(ext))return buffer.toString('utf-8');if(ext==='pdf'&&pdfParse){const d=await pdfParse(buffer);return d.text||'(PDF no text)'}if(ext==='docx'&&mammoth){try{return (await mammoth.extractRawText({buffer})).value}catch(e){}}if(AdmZip){try{const z=new AdmZip(buffer);let t='';z.getEntries().forEach(en=>{if(en.entryName.endsWith('.xml')){const x=extractTextFromXml(en.getData().toString('utf-8'));if(x.trim())t+=x+'\n'}});return t||'(No text)'}catch(e){}}return buffer.toString('utf-8')}

// ===== Hyperliquid GOLD only, xyz dex =====
async function hlInfo(body,tries=4){
  let lastErr;
  for(let i=1;i<=tries;i++){
    try{
      const res=await fetchWithTimeout('https://api.hyperliquid.xyz/info',{
        method:'POST',
        headers:{'Content-Type':'application/json','User-Agent':'CS-Groq-Bot/1.0'},
        body:JSON.stringify(body)
      },15000);
      if(res.status===429){console.log('HL 429 try',i);await sleep(i*3000);continue;}
      if(!res.ok)throw new Error('Hyperliquid HTTP '+res.status);
      return await res.json();
    }catch(e){lastErr=e;console.log('hlInfo',e.message);await sleep(i*2000);}
  }
  throw lastErr||new Error('Hyperliquid 429 Render IP limit, wait 2 min');
}

async function getGoldSummary(){
  const cached=hlCache.get('GOLD');
  if(cached && Date.now()-cached.time<55000) return cached.summary+'\n[Cache <55s]';

  // GOLD = xyz:GOLD
  const book=await hlInfo({type:'l2Book',coin:'xyz:GOLD'});
  console.log('GOLD book levels',book.levels?.[0]?.length,book.levels?.[1]?.length);
  await sleep(1000);

  let ctx=null;
  try{
    const metaCtx=await hlInfo({type:'metaAndAssetCtxs',dex:'xyz'});
    const idx=metaCtx[0].universe.findIndex(u=>u.name==='xyz:GOLD'||u.name==='GOLD');
    console.log('GOLD idx',idx,metaCtx[0].universe[idx]);
    if(idx!==-1)ctx=metaCtx[1][idx];
  }catch(e){console.log('meta xyz failed',e.message)}

  const bids=(book.levels?.[0]||[]).slice(0,15);
  const asks=(book.levels?.[1]||[]).slice(0,15);
  if(!bids.length&&!asks.length)throw new Error('xyz:GOLD DOM empty. Check Render Logs.');
  const bidVol=bids.reduce((s,x)=>s+parseFloat(x.sz),0);
  const askVol=asks.reduce((s,x)=>s+parseFloat(x.sz),0);
  const mid=bids[0]&&asks[0]?(parseFloat(bids[0].px)+parseFloat(asks[0].px))/2:null;
  const imbalance=(bidVol+askVol)?((bidVol-askVol)/(bidVol+askVol)*100).toFixed(1):'0';
  const topBid=[...bids].sort((a,b)=>parseFloat(b.sz)-parseFloat(a.sz))[0];
  const topAsk=[...asks].sort((a,b)=>parseFloat(b.sz)-parseFloat(a.sz))[0];

  const summary=`GOLD xyz:GOLD Hyperliquid Perp = XAUUSD MT4
Mark Price: ${ctx?ctx.markPx:'-'}
Oracle Price: ${ctx?ctx.oraclePx:'-'}
Mid DOM: ${mid?mid.toFixed(2):'-'}
Funding hourly: ${ctx?ctx.funding:'N/A'}
Open Interest: ${ctx?ctx.openInterest:'N/A'}
24h Volume USD: ${ctx?ctx.dayNtlVlm:'N/A'}

DOM Top 15:
Bid Vol: ${bidVol.toFixed(2)} | Ask Vol: ${askVol.toFixed(2)}
Imbalance: ${imbalance}% (+ more bids, - more asks)
Biggest Bid Wall: ${topBid?.px} size ${topBid?.sz}
Biggest Ask Wall: ${topAsk?.px} size ${topAsk?.sz}
Top Bids: ${bids.slice(0,5).map(x=>`${x.px} x ${x.sz}`).join(' | ')}
Top Asks: ${asks.slice(0,5).map(x=>`${x.px} x ${x.sz}`).join(' | ')}`;
  hlCache.set('GOLD',{time:Date.now(),summary});
  return summary;
}

app.get('/',(req,res)=>res.send('Bot running GOLD only'));
app.post(`/bot${TOKEN}`,async(req,res)=>{res.sendStatus(200);try{await handleUpdate(req.body)}catch(e){console.log(e)}});
app.listen(PORT,async()=>{
  console.log('Server port '+PORT);
  const base=process.env.RENDER_EXTERNAL_URL||process.env.WEBHOOK_URL;
  if(!base)return;
  const url=base.replace(/\/$/,'')+`/bot${TOKEN}`;
  for(let i=1;i<=5;i++){try{const r=await tg('setWebhook',{url,drop_pending_updates:true});console.log('setWebhook',JSON.stringify(r));if(r.ok)break}catch(e){await sleep(5000)}}
});
process.on('unhandledRejection',e=>console.log(e));
process.on('uncaughtException',e=>console.log(e));

async function handleUpdate(update){
  const msg=update.message;if(!msg)return;const chatId=msg.chat.id;
  if(msg.text==='/start'){await sendMessage(chatId,'Hi CS Groq Bot - GOLD only\n\n/gold - Hyperliquid GOLD DOM+Funding+OI analysis (1x/60s)\n/new - clear memory\n/model - model\nSend photo = MT4 Gold chart\nSend file = analyse');return;}
  if(msg.text==='/new'){history.delete(chatId);await sendMessage(chatId,'Memory cleared.');return;}
  if(msg.text==='/model'){await sendMessage(chatId,'Gold/Text/File: openai/gpt-oss-120b\nPhoto: qwen/qwen3.8-27b\nLimit 1/60s');return;}

  if(msg.text && msg.text.startsWith('/gold')){
    const wait=checkCooldown(chatId);
    if(wait>0){await sendMessage(chatId,`Wait ${wait}s. Limit 1 analysis / 60s.`);return;}
    try{
      await sendMessage(chatId,'Fetching Hyperliquid xyz:GOLD DOM... wait up to 20s');
      const summary=await getGoldSummary();
      const reply=await groq.chat.completions.create({model:'openai/gpt-oss-120b',messages:[{role:'system',content:SYSTEM_HL},{role:'user',content:summary}],temperature:0.2,max_tokens:1500});
      await sendMessage(chatId,`Hyperliquid GOLD\n\n${summary}\n\n--- Groq Analysis ---\n${reply.choices[0].message.content}`);
    }catch(err){console.log('GOLD ERROR',err);lastAnalyse.delete(chatId);await sendMessage(chatId,'GOLD error: '+err.message);}
    return;
  }
  if(msg.text && msg.text.startsWith('/')){await sendMessage(chatId,'Only /gold for trading. I only trade Gold.');return;}

  if(msg.photo){
    const wait=checkCooldown(chatId);if(wait>0){await sendMessage(chatId,`Wait ${wait}s`);return;}
    try{
      const photo=msg.photo[msg.photo.length-1];
      const link=await getFileLink(photo.file_id);
      const r=await fetchWithRetry(link);const buf=Buffer.from(await r.arrayBuffer());
      const q=msg.caption||'Analyse this MT4 Gold chart';
      const reply=await groq.chat.completions.create({model:'qwen/qwen3.8-27b',messages:[{role:'system',content:SYSTEM_PHOTO},{role:'user',content:[{type:'text',text:q},{type:'image_url',image_url:{url:`data:image/jpeg;base64,${buf.toString('base64')}`}}]}],temperature:0.3,max_tokens:2000});
      await sendMessage(chatId,reply.choices[0].message.content);
    }catch(err){lastAnalyse.delete(chatId);await sendMessage(chatId,'Photo error: '+err.message);}
    return;
  }
  if(msg.document){
    const wait=checkCooldown(chatId);if(wait>0){await sendMessage(chatId,`Wait ${wait}s`);return;}
    try{
      const doc=msg.document;if(doc.file_size>5*1024*1024){await sendMessage(chatId,'Max 5MB');return;}
      const link=await getFileLink(doc.file_id);const r=await fetchWithRetry(link);const buf=Buffer.from(await r.arrayBuffer());
      let txt=(await extractFileText(doc.file_name||'file',buf)||'').trim();if(!txt){await sendMessage(chatId,'No text');return;}
      const reply=await groq.chat.completions.create({model:'openai/gpt-oss-120b',messages:[{role:'system',content:SYSTEM_FILE},{role:'user',content:`File:${doc.file_name}\n${msg.caption||'Analyse'}\n\n${txt.slice(-7000)}`}],temperature:0.3,max_tokens:4000});
      await sendMessage(chatId,reply.choices[0].message.content);
    }catch(err){lastAnalyse.delete(chatId);await sendMessage(chatId,'File error: '+err.message);}
    return;
  }
  if(!msg.text)return;
  if(!history.has(chatId))history.set(chatId,[]);
  const msgs=history.get(chatId);msgs.push({role:'user',content:msg.text});if(msgs.length>20)msgs.splice(0,msgs.length-20);
  try{
    const reply=await groq.chat.completions.create({model:'openai/gpt-oss-120b',messages:[{role:'system',content:SYSTEM_TEXT},...msgs],temperature:0.3,max_tokens:4000});
    const ans=reply.choices[0].message.content;msgs.push({role:'assistant',content:ans});await sendMessage(chatId,ans);
  }catch(err){msgs.pop();await sendMessage(chatId,'Groq error: '+err.message);}
}
console.log('Bot started GOLD only');
