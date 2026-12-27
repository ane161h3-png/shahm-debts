// Cashier accounts apart from the debt book: the book's owner sets them up once, the manager adds a worker with a username
// and PIN, the worker sells on credit (the debt reaches the book through the server only), can't read the book directly,
// and a frozen worker is signed out and can't sign in again. Debt-book logins can be turned off for the cashier.
const { chromium } = await import(process.env.PW);
const A="http://127.0.0.1:9099",W="http://127.0.0.1:5077",U="http://127.0.0.1:5075/";
const DOCS="http://127.0.0.1:8080/v1/projects/shahm-demo/databases/(default)/documents";
let bad=0;const ok=(c,m)=>{if(!c)bad++;console.log((c?"  ok ":"  XX ")+m)};
const idt=async(op,body)=>(await (await fetch(`${A}/identitytoolkit.googleapis.com/v1/accounts:${op}?key=k`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({...body,returnSecureToken:true})})).json());
const api=async(path,tok,body)=>{const r=await fetch(`${W}/pos/${path}`,{method:body?"POST":"GET",headers:{"Content-Type":"application/json",...(tok?{Authorization:"Bearer "+tok}:{})},...(body?{body:JSON.stringify(body)}:{})});return {s:r.status,j:await r.json().catch(()=>({}))}};
const fsGet=async(p,tok)=>{const r=await fetch(`${DOCS}/${p}`,{headers:{Authorization:"Bearer "+tok}});return {s:r.status,j:await r.json().catch(()=>({}))}};
const god=(p,f)=>fetch(`${DOCS}/${p}`,{method:"PATCH",headers:{Authorization:"Bearer owner","Content-Type":"application/json"},body:JSON.stringify({fields:f})});
await god("products/p1",{id:{stringValue:"p1"},name:{stringValue:"شاي العروسة"},price:{integerValue:"2500"},category:{stringValue:"شاي وقهوة"},active:{booleanValue:true}});

const b=await chromium.launch({executablePath:process.env.CHROME||undefined});
const fresh=async(w=1280,h=860)=>{const c=await b.newContext({viewport:{width:w,height:h},locale:"ar-IQ",serviceWorkers:"block"});const p=await c.newPage();p.on("pageerror",x=>{bad++;console.log("PAGEERR",x.message)});return {c,p}};
const staffLogin=async(p,u,pin)=>{await p.goto(U+"pos/");await p.waitForSelector("#sUser",{timeout:15000});await p.fill("#sUser",u);await p.fill("#sPin",pin);await p.click("#sGo");await p.waitForTimeout(5000)};

// 1. The login screen: username + PIN, no sign-up.
let {c,p}=await fresh();
await p.goto(U+"pos/");await p.waitForSelector("#sUser",{timeout:15000});
const gate=await p.textContent("#gate");
ok(gate.includes("اسم المستخدم")&&gate.includes("الرمز"),"login asks for username and PIN");
ok(!gate.includes("ما عندك حساب")&&!gate.includes("سوّيه من"),"no sign-up on the cashier's login");
await p.screenshot({path:"posstaff-login.png"});

// 2. The book's owner sets the cashier accounts up (with the book's login), once.
await p.click("#sBook");await p.waitForSelector("#lUser");await p.fill("#lUser","admin");await p.fill("#lPw","123456");await p.click("#lGo");await p.waitForTimeout(5000);
ok(await p.isVisible("#app"),"book owner opens the cashier");
await p.click("#meBox");await p.waitForTimeout(500);await p.click("#mSetup");await p.waitForTimeout(400);
await p.fill("#suName","حسين");await p.fill("#suUser","boss");await p.fill("#suPin","4321");await p.click("#suGo");await p.waitForTimeout(5000);
ok((await p.textContent("#modalRoot")).includes("انجهزت حسابات الكاشير"),"setup done: manager login made");
const sp=await fsGet("settings/pos","owner");ok(sp.j.fields&&sp.j.fields.staffLogin&&sp.j.fields.staffLogin.booleanValue===true,"settings/pos.staffLogin set");
await c.close();

// 3. The manager signs in with the new login and adds a worker.
({c,p}=await fresh());
await staffLogin(p,"boss","4321");
ok(await p.isVisible("#app"),"manager signs in with username + PIN");
await p.click("#meBox");await p.waitForTimeout(500);
ok(!(await p.textContent("#modalRoot")).includes("فتح دفتر الديون"),"no link to the debt book for cashier accounts");
await p.click("#mStaff");await p.waitForTimeout(1500);
ok((await p.textContent("#stList")).includes("حسين"),"manager listed in «إدارة العمال»");
await p.click("#stAdd");await p.waitForTimeout(300);
await p.fill("#stName","علي");await p.fill("#stUser","ali");
const pin=await p.inputValue("#stPin");ok(/^\d{6}$/.test(pin),"a PIN is generated ("+pin+")");
await p.click("#stGo");await p.waitForTimeout(4000);
const cred=await p.textContent("#modalRoot");
ok(cred.includes("ali")&&cred.includes(pin)&&cred.includes("نسخ بيانات الدخول"),"credentials card with copy button");
await p.screenshot({path:"posstaff-cred.png"});
await p.click("#cpBack");await p.waitForTimeout(1500);
ok((await p.textContent("#stList")).includes("علي"),"worker listed");
await p.screenshot({path:"posstaff-list.png"});
const bossTok=await p.evaluate(()=>window.firebase.app("pos").auth().currentUser.getIdToken());
await c.close();

// 4. The worker: sells on credit; the debt reaches the book through the server.
({c,p}=await fresh(390,844));
await staffLogin(p,"ali",pin);
ok(await p.isVisible("#app"),"worker signs in (phone size)");
const me=await p.textContent("#meBox");ok(me.includes("علي"),"signed in under their own name");
await p.fill("#q","شاي");await p.waitForTimeout(600);await p.click('[data-add="p1"]');await p.waitForTimeout(400);
await p.evaluate(()=>document.querySelector('[data-act="checkout"]').click());await p.waitForTimeout(600);
await p.click('[data-pm="debt"]');await p.waitForTimeout(2500);
await p.fill("#coQ","أحمد");await p.waitForTimeout(500);
await p.click('#coList [data-cid="c1"]');await p.waitForTimeout(2500);
const co=await p.textContent("#modalRoot");
ok(!co.includes("رصيده الحالي"),"worker without «يشوف الرصيد» doesn't see the balance");
await p.screenshot({path:"posstaff-credit.png"});
await p.click("#coGo");await p.waitForTimeout(5000);
const aliTok=await p.evaluate(()=>window.firebase.app("pos").auth().currentUser.getIdToken());
const sales=await (await fetch(`${DOCS}:runQuery`,{method:"POST",headers:{Authorization:"Bearer owner","Content-Type":"application/json"},body:JSON.stringify({structuredQuery:{from:[{collectionId:"sales"}]}})})).json();
const sale=sales.find(x=>x.document)?.document?.fields||{};
ok(sale.by&&sale.by.stringValue==="علي"&&sale.debtStatus&&sale.debtStatus.stringValue==="sent","sale saved under the worker's name, debt sent");
const saleId=sale.id&&sale.id.stringValue;
const tx=await fsGet("txns/pos_"+saleId,"owner");
ok(tx.s===200&&tx.j.fields.amount.integerValue==="2500"&&tx.j.fields.by.stringValue==="علي"&&tx.j.fields.source.stringValue==="pos","debt in the book (Firestore) with the worker's name");
const adm=await idt("signInWithPassword",{email:"admin@shahm-debts.app",password:"123456"});
const pull=await (await fetch(`${W}/db/pull?tenant=main&since=0`,{headers:{Authorization:"Bearer "+adm.idToken}})).json();
ok(pull.rows.some(r=>r[0]==="txns"&&r[1]==="pos_"+saleId),"debt in the book's D1 copy too");
// Again: the same sale's debt is never written twice.
const again=await api("debt",aliTok,{saleId,customerId:"c1",amount:2500,date:new Date(Date.now()-72e5).toISOString().slice(0,10),no:"1"});
ok(again.s===200&&again.j.again===true,"sending the same sale's debt again changes nothing");
// The debt must be the credit part of the worker's own saved invoice.
const aliId=await p.evaluate(()=>window.firebase.app("pos").auth().currentUser.uid),day=new Date(Date.now()-72e5).toISOString().slice(0,10);
await god("sales/tamper1",{id:{stringValue:"tamper1"},byId:{stringValue:aliId},customerId:{stringValue:"c1"},debt:{integerValue:"1000"},total:{integerValue:"1000"},status:{stringValue:"done"}});
const big=await api("debt",aliTok,{saleId:"tamper1",customerId:"c1",amount:9000,date:day,no:"7"});
ok(big.s===409&&!(await fsGet("txns/pos_tamper1","owner")).j.fields,"a debt bigger than its saved invoice is refused");
const other=await api("debt",aliTok,{saleId:"tamper1",customerId:"c2",amount:1000,date:day,no:"7"});
ok(other.s===409,"…and one on another customer than the invoice's");
const right=await api("debt",aliTok,{saleId:"tamper1",customerId:"c1",amount:1000,date:day,no:"7"});
ok(right.s===200,"the invoice's own credit part goes through");

// 5. The worker's login can't reach the debt book.
ok((await fsGet("customers/c1",aliTok)).s===403,"worker can't read customers directly");
ok((await fsGet("txns/t1",aliTok)).s===403,"worker can't read debts directly");
ok((await fsGet("settings/main",aliTok)).s===403,"worker can't read the book's settings");
ok((await (await fetch(`${W}/db/pull?tenant=main&since=0`,{headers:{Authorization:"Bearer "+aliTok}})).status)===403,"worker can't pull the book from D1");
const cl=await api("customers",aliTok);ok(cl.s===200&&cl.j.customers.length>0&&!JSON.stringify(cl.j).includes("amount"),"customer names through the server, no debts");
const one=await api("customer?id=c1",aliTok);ok(one.s===200&&!("bal" in one.j),"no balance without «يشوف الرصيد»");
ok((await api("staff",aliTok,{name:"x",username:"xx1",pin:"1234"})).s===403,"worker can't add workers");
// The debt book won't take the worker either.
({c:c,p:p}={c,p});const q=await c.newPage();await q.goto(U);await q.waitForTimeout(3000);
ok(!(await q.isVisible("#app")),"opening the debt book in the same browser doesn't sign the worker in");

// 6. Freeze: signed out at once, can't sign in again.
const list=await (await fetch(`${DOCS}:runQuery`,{method:"POST",headers:{Authorization:"Bearer owner","Content-Type":"application/json"},body:JSON.stringify({structuredQuery:{from:[{collectionId:"posStaff"}]}})})).json();
const aliUid=list.map(x=>x.document&&x.document.fields).find(f=>f&&f.username.stringValue==="ali").id.stringValue;
const fz=await api("staff/update",bossTok,{uid:aliUid,status:"disabled"});ok(fz.s===200,"manager freezes the worker");
await p.waitForTimeout(4000);
ok(await p.isVisible("#sUser"),"frozen worker is sent back to the login screen");
ok((await p.textContent("#gate")).includes("إيقاف"),"…and told the account was stopped");
await p.screenshot({path:"posstaff-frozen.png"});
const relog=await api("login",null,{username:"ali",pin});ok(relog.s===403,"frozen worker can't sign in");
ok((await api("info",aliTok)).s===401||(await api("info",aliTok)).s===403,"frozen worker's old login refused by the server");
await c.close();

// 7. Wrong PINs: five in a row hold the username.
// (on a worker made for it, so the manager stays usable for the chat test that follows)
await api("staff",bossTok,{name:"مؤقت",username:"tmp1",pin:"2468"});
for(let i=0;i<5;i++)await api("login",null,{username:"tmp1",pin:"0000"});
ok((await api("login",null,{username:"tmp1",pin:"2468"})).s===429,"five wrong PINs hold the username for a few minutes");

await b.close();console.log(bad?"FAIL "+bad:"ALL OK");process.exit(bad?1:0);
