// The cashier sold on its own: a new shop signs up from the cashier's login screen and its manager is in at once, with no
// debt book (cash only). Its trial ends, it is locked, and the manager opens it again with a code from the owner's panel.
// Then the debt book's owner makes a link code, the manager links, and selling on credit appears.
const { chromium } = await import(process.env.PW);
const A="http://127.0.0.1:9099",W="http://127.0.0.1:5077",U="http://127.0.0.1:5075/";
const DOCS="http://127.0.0.1:8080/v1/projects/shahm-demo/databases/(default)/documents";
let bad=0;const ok=(c,m)=>{if(!c)bad++;console.log((c?"  ok ":"  XX ")+m)};
const god=(p,f,mask)=>fetch(`${DOCS}/${p}${mask?"?"+mask.map(k=>"updateMask.fieldPaths="+k).join("&"):""}`,{method:"PATCH",headers:{Authorization:"Bearer owner","Content-Type":"application/json"},body:JSON.stringify({fields:f})});
const fsGet=async p=>{const r=await fetch(`${DOCS}/${p}`,{headers:{Authorization:"Bearer owner"}});return r.ok?(await r.json()).fields||{}:null};
const idt=async(op,body)=>(await (await fetch(`${A}/identitytoolkit.googleapis.com/v1/accounts:${op}?key=k`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({...body,returnSecureToken:true})})).json());

const b=await chromium.launch({executablePath:process.env.CHROME||undefined});
const c=await b.newContext({viewport:{width:1280,height:860},locale:"ar-IQ",serviceWorkers:"block"});const p=await c.newPage();
p.on("pageerror",x=>{bad++;console.log("PAGEERR",x.message)});

// 1. Sign up from the login screen.
await p.goto(U+"pos/");await p.waitForSelector("#sNew",{timeout:15000});
ok((await p.textContent("#gate")).includes("محل جديد"),"login screen offers a new shop");
await p.click("#sNew");await p.waitForSelector("#nShop");
await p.fill("#nShop","ماركت النور");await p.fill("#nName","حسن");await p.fill("#nPhone","07711112222");await p.fill("#nUser","alnoor");await p.fill("#nPin","2468");await p.fill("#nPin2","2468");
await p.screenshot({path:"posshop-signup.png"});
await p.click("#nGo");await p.waitForTimeout(7000);
ok(await p.isVisible("#app"),"the new manager is in right away");
const uid=await p.evaluate(()=>window.firebase.app("pos").auth().currentUser.uid);
const shop=await fsGet("shops/"+uid);
ok(shop&&shop.kind.stringValue==="pos"&&shop.trial.booleanValue===true&&shop.book.booleanValue===false,"shops/{uid} kind pos, trial, no book");
const days=(Number(shop.until.integerValue)-Date.now())/864e5;ok(days>13.9&&days<=14.01,"trial is 14 days");
ok((await p.textContent("header")).includes("ماركت النور"),"header shows the shop's own name");
// Same username again: refused.
const again=await (await fetch(W+"/pos/signup",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({shop:"x محل",name:"x",phone:"07700000001",username:"alnoor",pin:"1111"})})).json();
ok(/مأخوذ/.test(again.error||""),"a taken username is refused");
const res=await (await fetch(W+"/pos/signup",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({shop:"x محل",name:"x",phone:"07700000001",username:"admin1",pin:"1111"})})).json();
ok(/محجوز/.test(res.error||""),"a reserved username is refused");

// 2. Cash only: no debt in checkout. Add an item and sell.
await god(`shops/${uid}/products/p1`,{id:{stringValue:"p1"},name:{stringValue:"شاي"},price:{integerValue:"1000"},active:{booleanValue:true}});
await p.waitForTimeout(1500);
await p.fill("#q","شاي");await p.waitForTimeout(600);await p.click('[data-add="p1"]');await p.waitForTimeout(400);
await p.evaluate(()=>document.querySelector('[data-act="checkout"]').click());await p.waitForTimeout(600);
ok(!(await p.isVisible('[data-pm="debt"]')),"no «دين» without a debt book");
await p.click("#coGo");await p.waitForTimeout(3000);
const sales=await (await fetch(`${DOCS}/shops/${uid}:runQuery`,{method:"POST",headers:{Authorization:"Bearer owner","Content-Type":"application/json"},body:JSON.stringify({structuredQuery:{from:[{collectionId:"sales"}]}})})).json();
ok(sales.filter(x=>x.document).length===1,"cash sale saved in the shop");
await p.keyboard.press("Escape").catch(()=>{});await p.waitForTimeout(300);

// 3. Trial over: locked, then a code opens it.
await god(`shops/${uid}`,{until:{integerValue:String(Date.now()-1000)}},["until"]);await p.waitForTimeout(3000);
ok((await p.textContent("#gate")).includes("انتهت الفترة التجريبية"),"trial over: locked");
ok(await p.isVisible("#acCode"),"the manager gets the activation box");
await god("posCodes/ABCDEFGHJKLM",{id:{stringValue:"ABCDEFGHJKLM"},days:{integerValue:"30"},used:{booleanValue:false},at:{integerValue:String(Date.now())}});
await p.fill("#acCode","ZZZZ-ZZZZ-ZZZZ");await p.click("#acGo");await p.waitForTimeout(2000);
ok((await p.textContent("#acErr")).includes("غلط"),"a wrong code is refused");
await p.fill("#acCode","abcd-efgh-jklm");await p.click("#acGo");await p.waitForTimeout(6000);
ok(await p.isVisible("#app"),"the code opens the cashier again");
const s2=await fsGet("shops/"+uid),c2=await fsGet("posCodes/ABCDEFGHJKLM");
const d2=(Number(s2.until.integerValue)-Date.now())/864e5;
ok(s2.trial.booleanValue===false&&d2>29.9&&d2<30.1,"30 days added, trial off");
ok(c2.used.booleanValue===true&&c2.shop.stringValue===uid,"code marked used by this shop");

// 4. Link a debt book: the book's owner makes a code, the manager enters it; «دين» appears.
const own=await idt("signInWithPassword",{email:"admin@shahm-debts.app",password:"123456"});
const lc=await (await fetch(W+"/pos/link/code",{method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+own.idToken},body:JSON.stringify({tenant:"main"})})).json();
ok(/^\d{8}$/.test(lc.code||""),"book owner gets an 8-digit link code");
await p.click("#meBox");await p.waitForTimeout(500);
const menu=await p.textContent("#modalRoot");ok(menu.includes("الاشتراك")&&menu.includes("ربط بدفتر ديون"),"manager menu: subscription and link");
await p.click("#mLink");await p.waitForTimeout(400);await p.fill("#lkCode","00000000");await p.click("#lkGo");await p.waitForTimeout(1500);
ok((await p.textContent("#lkErr")).includes("غلط"),"a wrong link code is refused");
await p.fill("#lkCode",lc.code);await p.click("#lkGo");await p.waitForTimeout(4000);
const sp=await fsGet(`shops/${uid}/settings/pos`);ok(sp&&sp.linked&&sp.linked.booleanValue===true,"settings/pos.linked set");
await p.fill("#q","شاي");await p.waitForTimeout(600);await p.click('[data-add="p1"]');await p.waitForTimeout(400);
await p.evaluate(()=>document.querySelector('[data-act="checkout"]').click());await p.waitForTimeout(600);
ok(await p.isVisible('[data-pm="debt"]'),"«دين» shows once linked");
await p.click('[data-pm="debt"]');await p.waitForTimeout(3000);
await p.fill("#coQ","أحمد");await p.waitForTimeout(800);
ok((await p.textContent("#modalRoot")).includes("أحمد"),"the linked book's customers are listed");
await p.screenshot({path:"posshop-linked.png"});

await b.close();
console.log(bad?`FAILED ${bad}`:"PASSED");process.exit(bad?1:0);
