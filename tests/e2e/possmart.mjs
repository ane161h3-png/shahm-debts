// Smart communication centre, data layer: a price change, a bulk change and a new item saved on the manager's device each
// post one message to the price alerts room; a worker reads it and marks it read under their own uid only.
// Runs after posstaff (its manager).
const { chromium } = await import(process.env.PW);
const W="http://127.0.0.1:5077",U="http://127.0.0.1:5075/";
const DOCS="http://127.0.0.1:8080/v1/projects/shahm-demo/databases/(default)/documents";
let bad=0;const ok=(c,m)=>{if(!c)bad++;console.log((c?"  ok ":"  XX ")+m)};
const api=async(path,tok,body)=>{const r=await fetch(`${W}/pos/${path}`,{method:body?"POST":"GET",headers:{"Content-Type":"application/json",...(tok?{Authorization:"Bearer "+tok}:{})},...(body?{body:JSON.stringify(body)}:{})});return {s:r.status,j:await r.json().catch(()=>({}))}};
const god=(p,f)=>fetch(`${DOCS}/${p}`,{method:"PATCH",headers:{Authorization:"Bearer owner","Content-Type":"application/json"},body:JSON.stringify({fields:f})});
const alerts=async()=>(await (await fetch(`${DOCS}/chat/alerts:runQuery`,{method:"POST",headers:{Authorization:"Bearer owner","Content-Type":"application/json"},body:JSON.stringify({structuredQuery:{from:[{collectionId:"msgs"}]}})})).json()).filter(x=>x.document).map(x=>x.document);
for(const [id,name,price] of [["sm1","سكر",1000],["sm2","رز",2000],["sm3","زيت",3000]])
  await god("products/"+id,{id:{stringValue:id},name:{stringValue:name},price:{integerValue:String(price)},category:{stringValue:"مواد غذائية"},active:{booleanValue:true}});

const b=await chromium.launch({executablePath:process.env.CHROME||undefined});
const fresh=async(w=1280,h=860)=>{const c=await b.newContext({viewport:{width:w,height:h},locale:"ar-IQ",serviceWorkers:"block"});const p=await c.newPage();p.on("pageerror",x=>{bad++;console.log("PAGEERR",x.message)});return {c,p}};
const login=async(p,u,pin)=>{await p.goto(U+"pos/");await p.waitForSelector("#sUser",{timeout:15000});await p.fill("#sUser",u);await p.fill("#sPin",pin);await p.click("#sGo");await p.waitForTimeout(6000)};

const {p:boss}=await fresh();
await login(boss,"boss","4321");
ok(await boss.isVisible("#app"),"manager signed in");
const before=(await alerts()).length;
await boss.evaluate(()=>window.firebase.app("pos").firestore().collection("products").doc("sm1").update({price:1250}));
await boss.waitForTimeout(1500);
let al=await alerts();
const one=al.find(d=>d.fields.alert&&JSON.stringify(d.fields.alert).includes("سكر"));
ok(al.length===before+1&&one,"one price change: one alert");
ok(one&&one.fields.type.stringValue==="price_alert"&&one.fields.byName.stringValue==="حسين","alert under the manager's name");
await boss.evaluate(()=>{const f=window.firebase.app("pos").firestore(),bt=f.batch();bt.update(f.collection("products").doc("sm2"),{price:2250});bt.update(f.collection("products").doc("sm3"),{price:3250});return bt.commit()});
await boss.waitForTimeout(1500);
al=await alerts();
const bulk=al.find(d=>d.fields.alert&&d.fields.alert.mapValue.fields.n&&d.fields.alert.mapValue.fields.n.integerValue==="2");
ok(al.length===before+2&&bulk,"a bulk change of 2 items: one alert listing both");
await boss.evaluate(()=>window.firebase.app("pos").firestore().collection("products").doc("sm4").set({id:"sm4",name:"شاي جديد",price:1500,active:true}));
await boss.waitForTimeout(1500);
al=await alerts();
ok(al.some(d=>JSON.stringify(d.fields.alert||{}).includes("شاي جديد")&&JSON.stringify(d.fields.alert).includes('"new"')),"a new item: an alert of kind new");
const bossTok=await boss.evaluate(()=>window.firebase.app("pos").auth().currentUser.getIdToken());

const mk=await api("staff",bossTok,{name:"سامي",username:"sami",pin:"334455"});
const {p:w}=await fresh(390,844);
await login(w,"sami","334455");
ok(await w.isVisible("#app"),"worker signed in");
const r=await w.evaluate(async id=>{const f=window.firebase.app("pos").firestore(),me=window.firebase.app("pos").auth().currentUser.uid,out={};
  out.read=(await f.collection("chat/alerts/msgs").get()).size;
  try{await f.collection("chat/alerts/msgs").doc(id).update({["acks."+me]:Date.now()});out.ack="ok"}catch(e){out.ack=e.code}
  try{await f.collection("chat/alerts/msgs").doc(id).update({["acks.someoneelse"]:Date.now()});out.other="ok"}catch(e){out.other=e.code}
  try{await f.collection("chat/alerts/msgs").doc("x"+Date.now()).set({id:"x",by:me,byName:"سامي",at:Date.now(),type:"price_alert",text:""});out.post="ok"}catch(e){out.post=e.code}
  return out},one&&one.name.split("/").pop());
ok(r.read>=3,"worker reads the alerts room ("+r.read+")");
ok(r.ack==="ok","worker marks an alert read");
ok(r.other==="permission-denied","…but not for someone else");
ok(r.post==="permission-denied","a seller can't post price alerts");
await b.close();
console.log(bad?`${bad} failed`:"all passed");process.exit(bad?1:0);
