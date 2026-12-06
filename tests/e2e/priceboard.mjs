// Today's fruit & veg prices (أسعار اليوم): the manager edits the board and publishes once; the items change in one batch and
// ONE price_board message reaches the alerts room (no per-item price_alert). A worker gets the banner, opens the board and
// marks it read; the manager then sees the tick. Also the percentage tool. Runs after posstaff (its manager) and possmart.
const { chromium } = await import(process.env.PW);
const W="http://127.0.0.1:5077",U="http://127.0.0.1:5075/";
const DOCS="http://127.0.0.1:8080/v1/projects/shahm-demo/databases/(default)/documents";
let bad=0;const ok=(c,m)=>{if(!c)bad++;console.log((c?"  ok ":"  XX ")+m)};
const api=async(path,tok,body)=>{const r=await fetch(`${W}/pos/${path}`,{method:body?"POST":"GET",headers:{"Content-Type":"application/json",...(tok?{Authorization:"Bearer "+tok}:{})},...(body?{body:JSON.stringify(body)}:{})});return {s:r.status,j:await r.json().catch(()=>({}))}};
const god=(p,f)=>fetch(`${DOCS}/${p}`,{method:"PATCH",headers:{Authorization:"Bearer owner","Content-Type":"application/json"},body:JSON.stringify({fields:f})});
const get=async p=>(await (await fetch(`${DOCS}/${p}`,{headers:{Authorization:"Bearer owner"}})).json()).fields||{};
const alerts=async()=>(await (await fetch(`${DOCS}/chat/alerts:runQuery`,{method:"POST",headers:{Authorization:"Bearer owner","Content-Type":"application/json"},body:JSON.stringify({structuredQuery:{from:[{collectionId:"msgs"}]}})})).json()).filter(x=>x.document).map(x=>x.document);
const SHOTS=process.env.SHOTS||"";
for(const [id,name,price,cat] of [["pb1","طماطة",1000,"خضروات"],["pb2","خيار",1250,"خضروات"],["pb3","تفاح أحمر",2000,"فواكه"],["pb4","موز",2500,"فواكه"],["pb5","ليمون",2000,"فواكه"],["pc1","زيت دار",2250,"زيوت"],["pc2","معجون",1750,"زيوت"]])
  await god("products/"+id,{id:{stringValue:id},name:{stringValue:name},price:{integerValue:String(price)},category:{stringValue:cat},active:{booleanValue:true},
    ...(cat==="زيوت"?{unit:{stringValue:"حبة"}}:{weighed:{booleanValue:true},unit:{stringValue:"كغم"}})});

const b=await chromium.launch({executablePath:process.env.CHROME||undefined});
const fresh=async(w=1280,h=860)=>{const c=await b.newContext({viewport:{width:w,height:h},locale:"ar-IQ",serviceWorkers:"block"});const p=await c.newPage();p.on("pageerror",x=>{bad++;console.log("PAGEERR",x.message)});return {c,p}};
const login=async(p,u,pin)=>{await p.goto(U+"pos/");await p.waitForSelector("#sUser",{timeout:15000});await p.fill("#sUser",u);await p.fill("#sPin",pin);await p.click("#sGo");await p.waitForTimeout(6000)};
const shot=async(p,n)=>{if(SHOTS)await p.screenshot({path:`${SHOTS}/${n}.png`})};

const {p:boss}=await fresh();
await login(boss,"boss","4321");
ok(await boss.isVisible("#app"),"manager signed in");
const bossTok=await boss.evaluate(()=>window.firebase.app("pos").auth().currentUser.getIdToken());
await api("staff",bossTok,{name:"باسم",username:"basim",pin:"556688",perms:{sell:true,shortages:true}});

// the tools page has the two new tiles
await boss.evaluate(()=>document.querySelector('[data-go="home"],[data-view="home"]')&&document.querySelector('[data-go="home"],[data-view="home"]').click());
await boss.waitForTimeout(800);
ok(await boss.locator('[data-act="board"]').count()>0,"«أسعار اليوم» tile on the tools");
ok(await boss.locator('[data-act="pctprice"]').count()>0,"«تغيير بالنسبة» tile on the tools");
await boss.evaluate(()=>document.querySelector('[data-act="board"]').click());
await boss.waitForSelector(".bd-modal .bd-row",{timeout:8000});await boss.waitForTimeout(800);
ok(await boss.locator(".bd-modal .bd-row").count()===5,"board lists the 5 fruit & veg items only");
const before=(await alerts()).length;
// +250 on tomato, type a price for apple, banana not available today
await boss.locator('.bd-modal [data-bd="pb1"] [data-bds="250"]').click();
await boss.locator('.bd-modal [data-bd="pb3"] [data-bdp]').fill("1750");await boss.locator('.bd-modal [data-bd="pb3"] [data-bdp]').press("Enter");
await boss.locator('.bd-modal [data-bd="pb4"] [data-bdo]').click();
ok((await boss.textContent(".bd-modal #bdBar")).includes("3"),"publish bar counts 3 changes");
await shot(boss,"board-manager");
await boss.locator(".bd-modal #bdGo").click();
await boss.waitForTimeout(2000);
const p1=await get("products/pb1"),p3=await get("products/pb3"),p4=await get("products/pb4");
ok(p1.price&&p1.price.integerValue==="1250","tomato saved at 1,250");
ok(p3.price&&p3.price.integerValue==="1750","apple saved at 1,750");
ok(p4.active&&p4.active.booleanValue===false,"banana off today");
let al=await alerts();
const news=al.slice(before);
ok(al.length===before+1,"one message for the whole board ("+(al.length-before)+")");
const bd=al.find(d=>d.fields.type.stringValue==="price_board");
ok(bd&&bd.fields.alert.mapValue.fields.n.integerValue==="2","board message lists the 2 price changes");
ok(bd&&JSON.stringify(bd.fields.alert).includes("موز"),"board message names the item that is off");

// the worker: banner on the selling screen, the board, «تم الاطلاع», «نقص»
const {p:w}=await fresh(390,844);
await login(w,"basim","556688");
ok(await w.isVisible("#app"),"worker signed in");
await w.waitForSelector(".bd-modal .bd-card",{timeout:8000}).catch(()=>{});
ok(await w.isVisible(".bd-modal #bdOk"),"the board's card opens by itself when the worker opens the app");
await w.evaluate(()=>document.querySelector("[data-close]").click());await w.waitForTimeout(500);
ok(await w.isVisible(".bd-note"),"…and after closing it the banner stays until «تم الاطلاع»");
await shot(w,"board-banner-phone");
await w.locator('.bd-note [data-act="board"]').click();
await w.waitForSelector(".bd-modal .bd-card",{timeout:8000});await w.waitForTimeout(1500);
ok(await w.locator(".bd-card.up").count()===1&&await w.locator(".bd-card.down").count()===1,"one item up, one down");
ok(await w.locator(".bd-card.is-off").count()===1,"one item off today");
await shot(w,"board-worker-phone");
await w.locator('[data-bdsh="pb5"]').click();await w.waitForTimeout(1200);
ok((await w.textContent('[data-bdsh="pb5"]')).includes("✓"),"worker reports a shortage from the board");
await w.locator("#bdOk").click();await w.waitForTimeout(1500);
const ack=(await alerts()).find(d=>d.fields.type.stringValue==="price_board");
ok(ack&&ack.fields.acks&&Object.keys(ack.fields.acks.mapValue.fields||{}).length===1,"worker's read is saved under their uid");
await w.evaluate(()=>document.querySelector("[data-close]")&&document.querySelector("[data-close]").click());await w.waitForTimeout(500);
ok(!(await w.isVisible(".bd-note")),"banner gone after reading");

// the manager sees the tick
await boss.evaluate(()=>document.querySelector('[data-act="board"]').click());
await boss.waitForTimeout(2500);
ok((await boss.textContent(".bd-modal #bdAcks")).includes("باسم ✓"),"manager sees who read it");
await shot(boss,"board-acks");
await boss.locator(".bd-modal #bdPrev").click();await boss.waitForTimeout(1500);await shot(boss,"board-worker-laptop");
await boss.evaluate(()=>document.querySelector("[data-close]")&&document.querySelector("[data-close]").click());
const {p:ph}=await fresh(390,844);await login(ph,"boss","4321");
await ph.evaluate(()=>document.querySelector('[data-go="home"]')&&document.querySelector('[data-go="home"]').click());await ph.waitForTimeout(800);
await ph.evaluate(()=>document.querySelector('[data-act="board"]').click());await ph.waitForTimeout(1500);await shot(ph,"board-manager-phone");

// percentage: +10% on «زيوت», rounded to 250
await boss.evaluate(()=>document.querySelector('[data-act="pctprice"]').click());
await boss.waitForSelector("#pcC");
await boss.selectOption("#pcC","زيوت");await boss.fill("#pcP","10");await boss.locator("#pcP").dispatchEvent("input");
await shot(boss,"pct-form");
await boss.locator("#pcGo").click();await boss.waitForTimeout(2000);
const c1=await get("products/pc1"),c2=await get("products/pc2"),f1=await get("products/pb2");
ok(c1.price.integerValue==="2500"&&c2.price.integerValue==="2000","+10% rounded to 250 (2,250→2,500, 1,750→2,000)");
ok(f1.price.integerValue==="1250","fruit & veg left alone");
// leave no open board for the tests after this one (it would open by itself on their workers' screens)
for(const d of await alerts())if(d.fields.type.stringValue==="price_board")await fetch(`${DOCS}/${d.name.split("/documents/")[1]}`,{method:"DELETE",headers:{Authorization:"Bearer owner"}});
await b.close();
console.log(bad?`${bad} failed`:"all passed");process.exit(bad?1:0);
