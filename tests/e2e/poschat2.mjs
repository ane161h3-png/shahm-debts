// Smart communication centre, the screens: a circular the worker marks read and the manager sees who did, a product card
// sent with a question, an item discount the manager approves (seeing the cost, which the worker's device never gets) and
// the worker applies to the invoice with one tap and sells, a reaction and a reply. Runs after posstaff (its manager).
const { chromium } = await import(process.env.PW);
// The chat button: floating on a computer, «التواصل» in the bottom bar on a phone.
const CHAT="#hdChat:visible, #tabs [data-tabchat]:visible";
const W="http://127.0.0.1:5077",U="http://127.0.0.1:5075/";
const DOCS="http://127.0.0.1:8080/v1/projects/shahm-demo/databases/(default)/documents";
let bad=0;const ok=(c,m)=>{if(!c)bad++;console.log((c?"  ok ":"  XX ")+m)};
const api=async(path,tok,body)=>{const r=await fetch(`${W}/pos/${path}`,{method:body?"POST":"GET",headers:{"Content-Type":"application/json",...(tok?{Authorization:"Bearer "+tok}:{})},...(body?{body:JSON.stringify(body)}:{})});return {s:r.status,j:await r.json().catch(()=>({}))}};
const god=(p,f)=>fetch(`${DOCS}/${p}`,{method:"PATCH",headers:{Authorization:"Bearer owner","Content-Type":"application/json"},body:JSON.stringify({fields:f})});
const query=async(coll,parent="")=>(await (await fetch(`${DOCS}${parent}:runQuery`,{method:"POST",headers:{Authorization:"Bearer owner","Content-Type":"application/json"},body:JSON.stringify({structuredQuery:{from:[{collectionId:coll}]}})})).json()).filter(x=>x.document).map(x=>x.document);
await god("products/sg1",{id:{stringValue:"sg1"},name:{stringValue:"سكر أبيض 1 كغم"},price:{integerValue:"1500"},category:{stringValue:"مواد غذائية"},active:{booleanValue:true},track:{booleanValue:true},stock:{integerValue:"40"}});
await god("productCosts/sg1",{cost:{integerValue:"1100"},at:{integerValue:String(Date.now())},by:{stringValue:"test"}});

const b=await chromium.launch({executablePath:process.env.CHROME||undefined});
const fresh=async(w=1280,h=860)=>{const c=await b.newContext({viewport:{width:w,height:h},locale:"ar-IQ",serviceWorkers:"block"});const p=await c.newPage();p.on("pageerror",x=>{bad++;console.log("PAGEERR",x.message)});return {c,p}};
const login=async(p,u,pin)=>{await p.goto(U+"pos/");await p.waitForSelector("#sUser",{timeout:15000});await p.fill("#sUser",u);await p.fill("#sPin",pin);await p.click("#sGo");await p.waitForTimeout(6000)};
const room=async(p,r)=>{await p.click(`#chRooms [data-room="${r}"]`);await p.waitForTimeout(500)};

const {p:boss}=await fresh();
await login(boss,"boss","4321");
ok(await boss.isVisible("#app"),"manager signed in");
const bossTok=await boss.evaluate(()=>window.firebase.app("pos").auth().currentUser.getIdToken());
const mk=await api("staff",bossTok,{name:"لينا",username:"lina",pin:"778899"});
ok(mk.s===200,"worker made");
const {p:w}=await fresh(390,844);
await login(w,"lina","778899");
ok(await w.isVisible("#app"),"worker signed in");

// 1. A circular: the worker can't write there; marks it read; the manager sees the strip.
await boss.click(CHAT);await boss.waitForTimeout(800);await room(boss,"notice");
await boss.fill("#chText","من اليوم الدوام يبدأ 8 الصبح");await boss.press("#chText","Enter");await boss.waitForTimeout(1500);
await w.click(CHAT);await w.waitForTimeout(800);
const rooms=await w.textContent("#chRooms");
ok(["الأسعار","التعاميم","العامة","المدير"].every(x=>rooms.includes(x)),"worker sees the four rooms");
await room(w,"notice");
ok(await w.isHidden("#chForm")&&await w.isVisible("#chRo"),"circulars are read-only for a worker");
ok((await w.textContent("#chMsgs")).includes("الدوام يبدأ"),"worker gets the circular");
await w.click("#chMsgs [data-ack]");await w.waitForTimeout(1500);
ok((await w.textContent("#chMsgs")).includes("اطّلعت"),"worker marked it read");
await boss.waitForTimeout(800);
ok((await boss.textContent("#chMsgs .ch-acks")).includes("لينا ✓"),"manager sees «لينا ✓»");

// 2. A product card with a question, in the general room.
await room(w,"team");
await w.click("#chPlus");await w.click('[data-chp="product"]');await w.waitForTimeout(400);
await w.fill("#cpQ","سكر");await w.waitForTimeout(300);await w.click('#cpL [data-cp="sg1"]');
await w.fill("#cpN","هل سعره صحيح؟");await w.click("#cpGo");await w.waitForTimeout(1500);
const pc=(await query("msgs","/chat/team")).find(d=>d.fields.type.stringValue==="product");
ok(pc&&pc.fields.product.mapValue.fields.pid.stringValue==="sg1"&&pc.fields.text.stringValue.includes("سعره"),"product card saved with the question");
ok(pc&&!/(?<!\d)1100(?!\d)/.test(JSON.stringify(pc.fields)),"…and no cost in it"); // the whole number only: a timestamp such as 1798311000123 has 1100 inside it
await room(boss,"team");
ok((await boss.textContent("#chMsgs")).includes("سكر أبيض")&&await boss.isVisible("#chMsgs [data-pedit]"),"manager sees the card with «تعديل السعر»");

// 3. Item discount: ask, the manager sees the cost and approves 1,300 for 2.
await w.click("#chPlus");await w.click('[data-chp="disc"]');await w.waitForTimeout(400);
await w.fill("#cpQ","سكر");await w.waitForTimeout(300);await w.click('#cpL [data-cp="sg1"]');
await w.fill("#cdP","1250");await w.fill("#cdQ","2");await w.fill("#cdN","زبون دائم");await w.click("#cpGo");await w.waitForTimeout(2000);
let ia=(await query("itemApprovals")).find(d=>d.fields.pid.stringValue==="sg1");
ok(ia&&ia.fields.status.stringValue==="pending","item approval pending");
ok(!(await w.textContent("#chMsgs")).includes("سعر الشراء"),"worker doesn't see a purchase price");
await boss.waitForTimeout(1200);
const bt=await boss.textContent("#chMsgs");
ok(bt.includes("سعر الشراء")&&bt.includes("1,100"),"manager sees the cost on the request");
await boss.fill("#chMsgs [data-din]","1300");await boss.click("#chMsgs [data-dok]");await boss.waitForTimeout(2000);
ia=(await query("itemApprovals")).find(d=>d.fields.pid.stringValue==="sg1");
ok(ia.fields.status.stringValue==="approved"&&ia.fields.approvedPrice.integerValue==="1300","approved at 1,300");
await w.waitForTimeout(1000);
ok(await w.isVisible("#chMsgs [data-dapply]"),"worker gets «تطبيق الخصم في نقطة البيع الآن»");
await w.screenshot({path:"poschat2-apply.png"});
await w.click("#chMsgs [data-dapply]");await w.waitForTimeout(1000);
ok(await w.isHidden("#chBox"),"the chat closes and the cashier shows");
const cart=await w.evaluate(()=>JSON.parse(localStorage.getItem(Object.keys(localStorage).find(k=>/cart/.test(k)))).cart);
const line=cart.find(l=>l.iap);
ok(line&&line.price===1300&&line.qty===2,"the line is at 1,300 × 2");
await w.evaluate(()=>document.querySelector('[data-act="checkout"]').click());await w.waitForTimeout(800);
await w.click("#coGo");await w.waitForTimeout(4000);
const sales=(await query("sales")).map(d=>d.fields).filter(f=>f.iaps);
ok(sales.length===1&&sales[0].items.arrayValue.values[0].mapValue.fields.price.integerValue==="1300","sale saved with the approved price");
ia=(await query("itemApprovals")).find(d=>d.fields.pid.stringValue==="sg1");
ok(ia.fields.status.stringValue==="used","the approval is spent");

// 4. A reaction and a reply.
await w.click(CHAT);await w.waitForTimeout(600);await room(w,"team");
await w.click("#chMsgs .ch-m", {button:"right"});await w.waitForTimeout(400);
await w.click('[data-ce="👍"]');await w.waitForTimeout(1200);
ok((await query("msgs","/chat/team")).some(d=>JSON.stringify(d.fields.reacts||{}).includes("👍")),"reaction saved");
await w.click("#chMsgs .ch-m", {button:"right"});await w.waitForTimeout(400);
await w.click('[data-ct="reply"]');await w.fill("#chText","تمام");await w.press("#chText","Enter");await w.waitForTimeout(1500);
ok((await query("msgs","/chat/team")).some(d=>d.fields.replyTo&&d.fields.text.stringValue==="تمام"),"reply saved with its quote");
await boss.waitForTimeout(800);await boss.screenshot({path:"poschat2-boss.png"});
await b.close();
console.log(bad?`${bad} failed`:"all passed");process.exit(bad?1:0);
