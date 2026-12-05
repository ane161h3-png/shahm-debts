// Shortages list (النواقص): the manager names the stores, everyone writes shortages under a store; back from the store,
// «ما انجابت» keeps an item for tomorrow and «تم جلب المسواك» clears the rest. Runs after posstaff (its manager).
const { chromium } = await import(process.env.PW);
const W="http://127.0.0.1:5077",U="http://127.0.0.1:5075/";
const DOCS="http://127.0.0.1:8080/v1/projects/shahm-demo/databases/(default)/documents";
let bad=0;const ok=(c,m)=>{if(!c)bad++;console.log((c?"  ok ":"  XX ")+m)};
const api=async(path,tok,body)=>{const r=await fetch(`${W}/pos/${path}`,{method:body?"POST":"GET",headers:{"Content-Type":"application/json",...(tok?{Authorization:"Bearer "+tok}:{})},...(body?{body:JSON.stringify(body)}:{})});return {s:r.status,j:await r.json().catch(()=>({}))}};
const all=async()=>(await (await fetch(`${DOCS}:runQuery`,{method:"POST",headers:{Authorization:"Bearer owner","Content-Type":"application/json"},body:JSON.stringify({structuredQuery:{from:[{collectionId:"shortages"}]}})})).json()).filter(x=>x.document).map(x=>x.document.fields);
const SHOTS=process.env.SHOTS||"";

const b=await chromium.launch({executablePath:process.env.CHROME||undefined});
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
ok(await boss.locator("#shF [data-shf]").count()>=4,"three stores as tabs");
// write under «مخزن حمودي»
await boss.locator("#shF [data-shf]").nth(1).click();
for(const [n,q] of [["سكر","2 كيس"],["زيت دار","1 كارتون"],["شاي محمود",""]]){await boss.fill("#shN",n);await boss.fill("#shQ",q);await boss.press("#shN","Enter");await boss.waitForTimeout(300)}
await boss.locator("#shF [data-shf]").nth(2).click();
await boss.fill("#shN","معجون");await boss.press("#shN","Enter");await boss.waitForTimeout(1200);
let d=(await all()).filter(x=>MINE.has(x.name.stringValue));
ok(d.filter(x=>x.status.stringValue==="new").length===4,"4 shortages saved");
ok(new Set(d.map(x=>x.sup&&x.sup.stringValue)).size===2,"under two stores");
await boss.locator("#shF [data-shf]").first().click();
await shot(boss,"short-laptop");
const [dl]=await Promise.all([boss.waitForEvent("download",{timeout:20000}).catch(()=>null),boss.click("#shPdf")]);
ok(!!dl,"prints the list as a PDF");
if(dl&&SHOTS)await dl.saveAs(`${SHOTS}/short-list.pdf`);

// the worker goes to «مخزن حمودي»: tea wasn't there
const {p:w}=await fresh(390,844);
await login(w,"karrar","667788");
ok(await w.isVisible("#app"),"worker signed in");
await w.waitForTimeout(800);
ok((await w.textContent('#ibBar [data-act="shortlist"]')).includes(String(base+4)),"badge shows all open shortages on the selling screen");
await w.locator('#ibBar [data-act="shortlist"]').click();await w.waitForSelector(".sh-modal");
await w.locator("#shF [data-shf]").nth(1).click();await w.waitForTimeout(300);
ok(await w.locator(".sh-row").count()===3,"three items for مخزن حمودي");
await w.locator(".sh-row",{hasText:"شاي محمود"}).locator("[data-shk]").click();
await shot(w,"short-phone");
ok((await w.textContent("#shBar")).includes("تبقى"),"bar says one stays for tomorrow");
await w.click("#shGo");await w.waitForTimeout(1500);
d=await all();
const st=n=>{const x=d.find(y=>y.name.stringValue===n);return x&&x.status.stringValue};
ok(st("سكر")==="stocked"&&st("زيت دار")==="stocked","bought items cleared");
ok(st("شاي محمود")==="new","unbought item stays");
ok(st("معجون")==="new","other store untouched");
ok(await w.locator(".sh-row").count()===1,"list shows only what's left");
await shot(w,"short-phone-after");
await b.close();
console.log(bad?`${bad} failed`:"all passed");process.exit(bad?1:0);
