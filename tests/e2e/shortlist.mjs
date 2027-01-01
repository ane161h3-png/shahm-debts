// Shortages list (النواقص): the manager names the stores, everyone writes what ran out («سكر 2 كيس», several at once, a voice
// note); an item is not written twice. At the store a tap puts an item in the cart (ordered) and «خلصت المسواك» marks those
// bought; the rest stays. Against the real rules. Runs after posstaff (its manager).
const { chromium } = await import(process.env.PW);
const W="http://127.0.0.1:5077",U="http://127.0.0.1:5075/";
const DOCS="http://127.0.0.1:8080/v1/projects/shahm-demo/databases/(default)/documents";
let bad=0;const ok=(c,m)=>{if(!c)bad++;console.log((c?"  ok ":"  XX ")+m)};
const api=async(path,tok,body)=>{const r=await fetch(`${W}/pos/${path}`,{method:body?"POST":"GET",headers:{"Content-Type":"application/json",...(tok?{Authorization:"Bearer "+tok}:{})},...(body?{body:JSON.stringify(body)}:{})});return {s:r.status,j:await r.json().catch(()=>({}))}};
const all=async()=>(await (await fetch(`${DOCS}:runQuery`,{method:"POST",headers:{Authorization:"Bearer owner","Content-Type":"application/json"},body:JSON.stringify({structuredQuery:{from:[{collectionId:"shortages"}]}})})).json()).filter(x=>x.document).map(x=>x.document.fields);
const SHOTS=process.env.SHOTS||"";

const b=await chromium.launch({args:["--use-fake-ui-for-media-stream","--use-fake-device-for-media-stream"],executablePath:process.env.CHROME||undefined});
const fresh=async(w=1280,h=860)=>{const c=await b.newContext({viewport:{width:w,height:h},locale:"ar-IQ",serviceWorkers:"block",acceptDownloads:true});const p=await c.newPage();p.on("pageerror",x=>{bad++;console.log("PAGEERR",x.message)});return {c,p}};
const login=async(p,u,pin)=>{await p.goto(U+"pos/");await p.waitForSelector("#sUser",{timeout:15000});await p.fill("#sUser",u);await p.fill("#sPin",pin);await p.click("#sGo");await p.waitForTimeout(6000)};
const shot=async(p,n)=>{if(SHOTS){await p.waitForTimeout(600);await p.screenshot({path:`${SHOTS}/${n}.png`})}};

const {p:boss}=await fresh();
await login(boss,"boss","4321");
ok(await boss.isVisible("#app"),"manager signed in");
const bossTok=await boss.evaluate(()=>window.firebase.app("pos").auth().currentUser.getIdToken());
await api("staff",bossTok,{name:"كرار",username:"karrar",pin:"667788",perms:{sell:true,shortages:true}});

const MINE=new Set(["سكر","زيت دار","شاي محمود","معجون"]);
const base=(await all()).filter(x=>x.status.stringValue==="new").length;  // earlier tests (priceboard) may have left some
// stores
await boss.locator('#ibBar [data-act="shortlist"]').click();
await boss.waitForSelector(".sh-modal");
await boss.click("#shSup");await boss.waitForSelector("#ssN");
for(const n of ["مخزن حمودي","عائد","عبد عدنان"]){await boss.fill("#ssN",n);await boss.press("#ssN","Enter")}
await boss.click("#ssGo");await boss.waitForSelector(".sh-modal");await boss.waitForTimeout(800);
const tab=(p,t)=>p.click(`[data-sht="${t}"]`).then(()=>p.waitForTimeout(300));
const row=(p,t)=>p.locator("#shL [data-sh]",{hasText:t});
await tab(boss,"add");
await boss.fill("#shN","سكر 2 كيس");await boss.press("#shN","Enter");await boss.waitForTimeout(300);
await boss.fill("#shN","زيت دار 1 كارتون، شاي محمود، معجون");await boss.press("#shN","Enter");await boss.waitForTimeout(1200);
let d=(await all()).filter(x=>MINE.has(x.name.stringValue));
ok(d.length===4&&d.every(x=>x.status.stringValue==="new"),"4 shortages saved ("+d.length+")");
ok(d.find(x=>x.name.stringValue==="سكر").text.stringValue==="2 كيس","quantity read from the text");
await boss.fill("#shN","سكر");await boss.press("#shN","Enter");await boss.waitForTimeout(800);
ok((await all()).filter(x=>x.name.stringValue==="سكر").length===1,"an item already listed is not written twice");
// quantity of an own item, and the store of each
await row(boss,"معجون").locator("[data-shq]").click();await boss.click('[data-she="1"]');await boss.click("[data-sheok]");await boss.waitForTimeout(800);
d=(await all()).filter(x=>x.name.stringValue==="معجون");ok(d.length===1&&Number(d[0].qty.integerValue)===2,"quantity changed in place");
for(const [n,k] of [["سكر","مخزن حمودي"],["زيت دار","مخزن حمودي"],["شاي محمود","مخزن حمودي"],["معجون","عائد"]]){
  await row(boss,n).locator("[data-shq]").click();await row(boss,n).locator("[data-shs]").selectOption({label:k});await boss.click("[data-sheok]");await boss.waitForTimeout(200)}
await boss.waitForTimeout(800);d=(await all()).filter(x=>MINE.has(x.name.stringValue));
ok(new Set(d.map(x=>x.sup&&x.sup.stringValue)).size===2,"under two stores");
await tab(boss,"shop");
ok(await boss.locator("#shF [data-shf]").count()>=4,"three stores as tabs");
await shot(boss,"short-laptop");
const [dl]=await Promise.all([boss.waitForEvent("download",{timeout:20000}).catch(()=>null),boss.click("#shPdf")]);
ok(!!dl,"prints the list as a PDF");
if(dl&&SHOTS)await dl.saveAs(`${SHOTS}/short-list.pdf`);

// the worker goes to «مخزن حمودي»: tea wasn't there
const {p:w}=await fresh(390,844);
await login(w,"karrar","667788");
ok(await w.isVisible("#app"),"worker signed in");
await w.waitForTimeout(800);
ok((await w.textContent(".kx-short")).includes(String(base+4)),"badge shows all open shortages on the selling screen");
await w.click(".kx-short");await w.waitForSelector(".sh-modal");
// the worker writes one too: the manager's open screen hears of it
await tab(w,"add");await w.fill("#shN","كبريت 3");await w.press("#shN","Enter");await w.waitForTimeout(1500);
ok(/نقص جديد من كرار: كبريت/.test(await boss.locator(".toast").textContent().catch(()=>"")),"the manager is told at once");
ok(await row(w,"سكر").locator("[data-shd]").count()===0,"a worker cannot delete another's item");
// a voice note: recorded, listed, and played by the manager
await w.click("#shMic");await w.waitForTimeout(1800);await w.click("#shRecOk");await w.waitForTimeout(2000);
d=(await all()).filter(x=>x.name.stringValue==="بصمة صوتية");ok(d.length===1&&!!d[0].msgId,"voice note saved with its message");
ok(await boss.locator("[data-shp]").count()===1,"voice note on the manager's list");
await boss.locator("[data-shp]").click();await boss.waitForTimeout(700);
ok(!/ما توصل|ما يشغّل/.test(await boss.locator(".toast").textContent().catch(()=>"")),"and it plays");
await tab(w,"shop");
await w.locator("#shF [data-shf]").nth(1).click();await w.waitForTimeout(300);
ok(await w.locator(".sh-it").count()===3,"three items for مخزن حمودي");
await row(w,"سكر").locator("[data-shk]").click();await row(w,"زيت دار").locator("[data-shk]").click();await w.waitForTimeout(1200);
await shot(w,"short-phone");
ok(/جبت 2 من 3/.test((await w.textContent("#shBar")).replace(/\s+/g," ")),"bar counts what is in the cart");
ok((await boss.locator(".sh-it.done").count())===2,"the manager sees the ticks live");
await w.click("#shGo");await w.waitForTimeout(1500);
d=await all();
const st=n=>{const x=d.find(y=>y.name.stringValue===n);return x&&x.status.stringValue};
ok(st("سكر")==="stocked"&&st("زيت دار")==="stocked","bought items cleared");
ok(st("شاي محمود")==="new","unbought item stays");
ok(st("معجون")==="new","other store untouched");
ok(await w.locator(".sh-it").count()===1,"list shows only what's left");
await w.click(".toast-btn");await w.waitForTimeout(1200);d=await all();ok(st("سكر")==="ordered","undo puts them back in the cart");
await w.click("#shGo");await w.waitForTimeout(1000);
await shot(w,"short-phone-after");
await b.close();
console.log(bad?`${bad} failed`:"all passed");process.exit(bad?1:0);
