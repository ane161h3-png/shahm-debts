// Purchase prices stay off workers' devices: an item saved before keeps its cost until the manager's device moves it to
// productCosts; after that a write of an item or a sale with a cost is split by the app (the cost beside it, on the manager's
// device; dropped on a worker's), and a worker's device can't read productCosts / saleCosts. Runs after posstaff (its manager).
const { chromium } = await import(process.env.PW);
const W="http://127.0.0.1:5077",U="http://127.0.0.1:5075/";
const DOCS="http://127.0.0.1:8080/v1/projects/shahm-demo/databases/(default)/documents";
let bad=0;const ok=(c,m)=>{if(!c)bad++;console.log((c?"  ok ":"  XX ")+m)};
const api=async(path,tok,body)=>{const r=await fetch(`${W}/pos/${path}`,{method:body?"POST":"GET",headers:{"Content-Type":"application/json",...(tok?{Authorization:"Bearer "+tok}:{})},...(body?{body:JSON.stringify(body)}:{})});return {s:r.status,j:await r.json().catch(()=>({}))}};
const get=async p=>{const r=await fetch(`${DOCS}/${p}`,{headers:{Authorization:"Bearer owner"}});return r.status===200?(await r.json()).fields||{}:null};
const god=(p,f)=>fetch(`${DOCS}/${p}`,{method:"PATCH",headers:{Authorization:"Bearer owner","Content-Type":"application/json"},body:JSON.stringify({fields:f})});
const num=v=>v?Number(v.integerValue??v.doubleValue):undefined;
await god("products/pc1",{id:{stringValue:"pc1"},name:{stringValue:"معجون قديم"},price:{integerValue:"1500"},cost:{integerValue:"900"},category:{stringValue:"منظفات"},active:{booleanValue:true}});

const b=await chromium.launch({executablePath:process.env.CHROME||undefined});
const fresh=async(w=1280,h=860)=>{const c=await b.newContext({viewport:{width:w,height:h},locale:"ar-IQ",serviceWorkers:"block"});const p=await c.newPage();p.on("pageerror",x=>{bad++;console.log("PAGEERR",x.message)});return {c,p}};
const login=async(p,u,pin)=>{await p.goto(U+"pos/");await p.waitForSelector("#sUser",{timeout:15000});await p.fill("#sUser",u);await p.fill("#sPin",pin);await p.click("#sGo");await p.waitForTimeout(6000)};
const day=new Date().toISOString().slice(0,10);
const sale=(id,byId)=>({id,no:"9",at:Date.now(),date:day,items:[{pid:"pc1",name:"معجون قديم",unit:"حبة",n:1,price:1500,qty:2,total:3000,cost:900}],subtotal:3000,discount:0,total:3000,cash:3000,debt:0,by:"x",byId,status:"done"});

// The manager's device moves the old cost out.
const {c:bc,p:boss}=await fresh();
await login(boss,"boss","4321");
ok(await boss.isVisible("#app"),"manager signed in");
let pr=await get("products/pc1"),pc=await get("productCosts/pc1");
ok(pr&&!("cost" in pr),"old item no longer carries its cost");
ok(pc&&num(pc.cost)===900,"its cost moved to productCosts");
const bossTok=await boss.evaluate(()=>window.firebase.app("pos").auth().currentUser.getIdToken());
const bossId=await boss.evaluate(()=>window.firebase.app("pos").auth().currentUser.uid);

// A manager's write with a cost is split: the item stays clean, the cost goes beside it; a sale's line costs to saleCosts.
await boss.evaluate(()=>window.firebase.app("pos").firestore().collection("products").doc("pc1").update({cost:1000,price:1600}));
await boss.waitForTimeout(1200);
pr=await get("products/pc1");pc=await get("productCosts/pc1");
ok(pr&&!("cost" in pr)&&num(pr.price)===1600,"manager's edit: price saved, no cost in the item");
ok(pc&&num(pc.cost)===1000,"manager's edit: cost saved in productCosts");
await boss.evaluate(s=>window.firebase.app("pos").firestore().collection("sales").doc(s.id).set(s),sale("sb1",bossId));
await boss.waitForTimeout(1200);
const sb=await get("sales/sb1"),scb=await get("saleCosts/sb1");
ok(sb&&!("cost" in sb.items.arrayValue.values[0].mapValue.fields),"manager's sale: no cost on its lines");
ok(scb&&num(scb.c.arrayValue.values[0])===900,"manager's sale: line cost in saleCosts");

// A worker: their device never gets a cost, and a cost they send is dropped.
const mk=await api("staff",bossTok,{name:"كريم",username:"karim",pin:"778899",perms:{items:true}});
ok(mk.s===200&&mk.j.staff&&mk.j.staff.perms.cost===false,"a new worker can't see costs by default");
const {c:wc,p:w}=await fresh(390,844);
await login(w,"karim","778899");
ok(await w.isVisible("#app"),"worker signed in");
const seen=await w.evaluate(async()=>{const f=window.firebase.app("pos").firestore();
  const r={};try{await f.collection("productCosts").doc("pc1").get();r.pc="read"}catch(e){r.pc=e.code}
  try{await f.collection("saleCosts").doc("sb1").get();r.sc="read"}catch(e){r.sc=e.code}
  const p=(await f.collection("products").doc("pc1").get()).data();r.cost="cost" in p;return r});
ok(seen.pc==="permission-denied"&&seen.sc==="permission-denied","worker's device is refused productCosts and saleCosts");
ok(seen.cost===false,"the item the worker reads has no cost");
const wid=await w.evaluate(()=>window.firebase.app("pos").auth().currentUser.uid);
await w.evaluate(s=>window.firebase.app("pos").firestore().collection("sales").doc(s.id).set(s),sale("sw1",wid));
await w.evaluate(()=>window.firebase.app("pos").firestore().collection("products").doc("pc1").update({cost:1,price:1700}));
await w.waitForTimeout(1500);
const sw=await get("sales/sw1");pr=await get("products/pc1");pc=await get("productCosts/pc1");
ok(sw&&!("cost" in sw.items.arrayValue.values[0].mapValue.fields),"worker's sale saved without costs");
ok(num(pr.price)===1700&&!("cost" in pr)&&num(pc.cost)===1000,"worker's item edit: price saved, the cost they sent dropped");
// The manager's device fills the worker's sale with today's purchase prices, for the profit report.
await boss.waitForTimeout(2500);
const scw=await get("saleCosts/sw1");
ok(scw&&num(scw.c.arrayValue.values[0])===1000,"manager's device wrote the worker's sale costs (today's 1000, not the 900 the worker sent)");

// A worker's sale under the item's price (never possible from the selling screen) is shown to the manager; one at a price the
// item had when it was sold is not.
const low={...sale("sl1",wid),no:"77",by:"كريم",subtotal:2000,total:2000,cash:2000};low.items=[{...low.items[0],price:1000,total:2000}];
await w.evaluate(s=>window.firebase.app("pos").firestore().collection("sales").doc(s.id).set(s),low);
await boss.waitForTimeout(1500);
await boss.evaluate(()=>{const x=document.querySelector('[data-go="sales"]');x&&x.click()});await boss.waitForTimeout(1500);
const lt=await boss.evaluate(()=>{const x=document.querySelector("#lowBtn");return x?x.textContent:""});
ok(/^\s*1 مادة انباعت بأقل من سعرها \(ناقص 1,000/.test(lt),"the manager's sales page points at the one line sold too cheap: "+lt);
await boss.screenshot({path:"poscost-low.png"});
await boss.evaluate(()=>{const x=document.querySelector("#lowBtn");x&&x.click()});await boss.waitForTimeout(500);
const li=await boss.evaluate(()=>[...document.querySelectorAll("#modalRoot [data-sale]")].map(x=>x.dataset.sale));
ok(li.length===1&&li[0]==="sl1","its list opens that invoice only");
await boss.screenshot({path:"poscost-low2.png"});
await boss.click('#modalRoot [data-sale="sl1"]');await boss.waitForTimeout(700);
ok(/انباعت بأقل من سعرها بـ 1,000/.test(await boss.textContent("#modalRoot")),"the invoice says which item and by how much");
await b.close();
console.log(bad?`${bad} failed`:"all passed");process.exit(bad?1:0);
