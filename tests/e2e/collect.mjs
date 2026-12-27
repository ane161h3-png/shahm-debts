// «تحصيل اليوم»: due promises, due follow-ups and late accounts in one ordered list; pay, put off (with undo) and remind move a customer to «خلصوا اليوم».
const A="http://127.0.0.1:9099",W="http://127.0.0.1:5077";
const { chromium } = await import(process.env.PW);
let bad=0;const ok=(c,m)=>{if(!c)bad++;console.log((c?"  ok ":"  XX ")+m)};
const tok=(await (await fetch(`${A}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=k`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({email:"admin@shahm-debts.app",password:"123456",returnSecureToken:true})})).json()).idToken;
const push=async ops=>{const r=await fetch(`${W}/db/push?tenant=main`,{method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+tok},body:JSON.stringify({ops})});if(!r.ok)console.log("push",r.status)};
const now=Date.now(),D=n=>{const d=new Date(now-72e5+n*864e5);return d.getFullYear()+"-"+String(d.getMonth()+1).padStart(2,"0")+"-"+String(d.getDate()).padStart(2,"0")};
const C=(id,name,x={})=>["customers",id,{id,name,phone:"07700000001",createdAt:now-1e7,...x}],T=(id,customerId,amount,ago)=>["txns",id,{id,customerId,type:"debt",amount,date:D(-ago),createdAt:now-ago*864e5,by:"المدير"}];
await push([C("ka","ظافر الواعد",{promise:{date:D(-2),amount:5000,at:now-5*864e5}}),T("kat","ka",12000,5),C("kb","ظاهر المؤجل",{follow:{status:"later",next:D(0),note:"بعد الراتب",at:now-4*864e5}}),T("kbt","kb",7000,5),
  C("kc","ظبية القديمة"),T("kct","kc",90000,100),C("kd","ظريف الجديد"),T("kdt","kd",80000,1),C("ke","ظفر وعده جاي",{promise:{date:D(3),amount:0,at:now-5*864e5}}),T("ket","ke",60000,100),C("kf","ظليل المؤجلة",{follow:{status:"nores",next:D(2),note:"",at:now-2*864e5}}),T("kft","kf",60000,100)]);
const b=await chromium.launch({executablePath:process.env.CHROME||undefined});
const p=await (await b.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,locale:"ar-IQ",serviceWorkers:"block"})).newPage();p.on("pageerror",x=>{bad++;console.log("PAGEERR",x.message)});
await p.addInitScript(()=>{window.open=()=>({});try{localStorage.setItem("shahm-reveal-for","300")}catch(e){}});
await p.goto("http://127.0.0.1:5075/");await p.waitForTimeout(2000);await p.fill("#lUser","admin");await p.fill("#lPw","123456");await p.click("#lGo");await p.waitForSelector("#hq",{timeout:20000});await p.waitForTimeout(3000);
await p.locator('.bottom-nav [data-go="reminders"]').click();await p.waitForTimeout(600);
while(await p.locator("[data-colmore]").count()){await p.click("[data-colmore]");await p.waitForTimeout(200)}
const names=()=>p.locator(".col-r .linkish").allTextContents(),row=n=>p.locator(".col-r",{hasText:n}),done=()=>p.locator(".col-done li").allTextContents();
const n0=await names(),i=x=>n0.findIndex(y=>y.includes(x));
ok(i("ظافر")>=0&&i("ظاهر")>i("ظافر")&&i("ظبية")>i("ظاهر"),"order: broken promise, follow-up due today, then the old debt");
ok(i("ظريف")<0&&i("ظفر")<0&&i("ظليل")<0,"left out: new debt, promise still ahead, put off to another day");
ok(/5,000/.test(await row("ظافر").locator(".col-a").textContent())&&/12,000/.test(await row("ظافر").locator(".col-a").textContent()),"asks for the promised amount, shows the whole balance");
ok(/بعد الراتب/.test(await row("ظاهر").textContent()),"shows the follow-up note");
await row("ظافر").locator("[data-colpay]").click();await p.waitForTimeout(400);ok(await p.inputValue("#qkAmt")==="5,000"&&/ظافر/.test(await p.textContent(".qk-who b")),"«سدد» opens the payment with the customer and the amount");
await p.click("#qkSave");await p.waitForTimeout(700);await p.click(".qk-x");await p.waitForTimeout(400);
ok(!(await names()).some(x=>x.includes("ظافر"))&&(await done()).some(x=>x.includes("ظافر")&&x.includes("7,000")),"paid: moved to «خلصوا اليوم» with what is left");
await row("ظاهر").locator("[data-colput]").click();await p.waitForTimeout(300);await p.locator("[data-cfo] >> nth=1").click();await p.waitForTimeout(400);
ok(!(await names()).some(x=>x.includes("ظاهر")),"put off 3 days: off the list");await p.click(".toast .toast-btn");await p.waitForTimeout(400);
ok((await names()).some(x=>x.includes("ظاهر"))&&/بعد الراتب/.test(await row("ظاهر").textContent()),"undo brings it back with its note");
await row("ظاهر").locator("[data-colput]").click();await p.waitForTimeout(300);await p.locator("[data-cpr] >> nth=0").click();await p.waitForTimeout(400);ok((await done()).some(x=>x.includes("ظاهر")&&x.includes("وعد يدفع")),"a new promise moves it to done");
await row("ظبية").locator("[data-remind]").evaluate(a=>{a.removeAttribute("target");a.addEventListener("click",e=>e.preventDefault())});await row("ظبية").locator("[data-remind]").click();await p.waitForTimeout(1200);
ok((await done()).some(x=>x.includes("ظبية")&&x.includes("تذكير")),"WhatsApp reminder counts as done today");
ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),"no sideways scroll");
await p.click('[data-remtab="send"]');await p.waitForTimeout(300);ok(await p.locator(".rem-row").count()>0,"the reminders tab still works");
await p.waitForTimeout(1500);await b.close();
await push(["ka","kb","kc","kd","ke","kf"].map((c,k)=>["txns","kz"+k,{id:"kz"+k,customerId:c,type:"pay",amount:[7000,7000,90000,80000,60000,60000][k],date:D(0),createdAt:Date.now(),by:"المدير"}])); // settled, so the next tests count as before
console.log(bad?"FAIL "+bad:"ALL OK");process.exit(bad?1:0);
