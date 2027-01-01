// The cashier's internal chat: a worker and the manager talk in the team room and in private, the unread count and the
// cart that never moves, a photo, a voice note, a price enquiry answered by the manager and added to the invoice, and a
// request to take back an invoice that the manager approves from the chat. Runs after posstaff (it uses its manager).
const { chromium } = await import(process.env.PW);
// The chat button: floating on a computer, «التواصل» in the bottom bar on a phone.
const CHAT="#hdChat:visible, #tabs [data-tabchat]:visible";
const W="http://127.0.0.1:5077",U="http://127.0.0.1:5075/";
const DOCS="http://127.0.0.1:8080/v1/projects/shahm-demo/databases/(default)/documents";
let bad=0;const ok=(c,m)=>{if(!c)bad++;console.log((c?"  ok ":"  XX ")+m)};
const api=async(path,tok,body)=>{const r=await fetch(`${W}/pos/${path}`,{method:body?"POST":"GET",headers:{"Content-Type":"application/json",...(tok?{Authorization:"Bearer "+tok}:{})},...(body?{body:JSON.stringify(body)}:{})});return {s:r.status,j:await r.json().catch(()=>({}))}};
const query=async(coll,parent="")=>(await (await fetch(`${DOCS}${parent}:runQuery`,{method:"POST",headers:{Authorization:"Bearer owner","Content-Type":"application/json"},body:JSON.stringify({structuredQuery:{from:[{collectionId:coll}]}})})).json()).filter(x=>x.document).map(x=>x.document);
const god=(p,f)=>fetch(`${DOCS}/${p}`,{method:"PATCH",headers:{Authorization:"Bearer owner","Content-Type":"application/json"},body:JSON.stringify({fields:f})});
await god("products/p1",{id:{stringValue:"p1"},name:{stringValue:"شاي العروسة"},price:{integerValue:"2500"},category:{stringValue:"شاي وقهوة"},active:{booleanValue:true}});

const b=await chromium.launch({executablePath:process.env.CHROME||undefined,args:["--use-fake-ui-for-media-stream","--use-fake-device-for-media-stream","--autoplay-policy=no-user-gesture-required"]});
const fresh=async(w=1280,h=860)=>{const c=await b.newContext({viewport:{width:w,height:h},locale:"ar-IQ",serviceWorkers:"block",permissions:["microphone"]});const p=await c.newPage();p.on("pageerror",x=>{bad++;console.log("PAGEERR",x.message)});return {c,p}};
const login=async(p,u,pin)=>{await p.goto(U+"pos/");await p.waitForSelector("#sUser",{timeout:15000});await p.fill("#sUser",u);await p.fill("#sPin",pin);await p.click("#sGo");await p.waitForTimeout(5000)};
const cartNames=p=>p.evaluate(()=>JSON.parse(localStorage.getItem([...Object.keys(localStorage)].find(k=>/cart/.test(k))||"null")));

// The manager signs in and makes a worker.
const {c:bc,p:boss}=await fresh();
await login(boss,"boss","4321");
ok(await boss.isVisible("#app"),"manager signed in");
ok(await boss.isVisible("#hdChat"),"manager has the chat button");
const bossTok=await boss.evaluate(()=>window.firebase.app("pos").auth().currentUser.getIdToken());
const mk=await api("staff",bossTok,{name:"عمر",username:"omar",pin:"556677"});
ok(mk.s===200&&mk.j.staff&&mk.j.staff.perms.chat===true,"new worker gets the chat perm by default");
const omarId=mk.j.staff&&mk.j.staff.id;

// The worker, on a phone: an item on the invoice, then the chat.
const {c:wc,p:w}=await fresh(390,844);
await login(w,"omar","556677");
ok(await w.isVisible("#app"),"worker signed in");
await w.fill("#q","شاي");await w.waitForTimeout(600);await w.click('[data-add="p1"]');await w.waitForTimeout(400);
await w.screenshot({path:"poschat-fab.png"});
await w.click(CHAT);await w.waitForTimeout(800);
ok(await w.isVisible("#chBox"),"chat drawer opens");
const rooms=await w.textContent("#chRooms");ok(rooms.includes("العامة")&&rooms.includes("المدير")&&rooms.includes("الأسعار")&&rooms.includes("التعاميم"),"worker sees the team room and a private room with the manager");
await w.fill("#chText","السلام عليكم، وصلت الشحنة");await w.press("#chText","Enter");await w.waitForTimeout(1500);
ok((await w.textContent("#chMsgs")).includes("وصلت الشحنة"),"message shows in the team room");
const team=await query("msgs",`/chat/team`);
ok(team.some(d=>d.fields.text&&d.fields.text.stringValue.includes("وصلت الشحنة")&&d.fields.byName.stringValue==="عمر"),"message saved under the worker's name");

// The manager: the unread count, then a private reply.
await boss.waitForTimeout(1500);
ok((await boss.textContent("#hdChat .badge"))==="1","manager's chat button counts 1 unread");
await boss.click(CHAT);await boss.waitForTimeout(800);
ok((await boss.textContent("#chMsgs")).includes("وصلت الشحنة")&&(await boss.textContent("#chMsgs")).includes("عامل"),"manager reads it, with name and role");
await boss.waitForTimeout(1800);
ok(await boss.isHidden("#hdChat .badge"),"unread count clears once read");
await boss.click(`#chRooms [data-room="${omarId}"]`);await boss.waitForTimeout(400);
await boss.fill("#chText","هلا عمر، رتبها بالمخزن");await boss.click("#chSend");await boss.waitForTimeout(1500);
await w.click(`#chRooms [data-room="${omarId}"]`);await w.waitForTimeout(800);
ok((await w.textContent("#chMsgs")).includes("رتبها بالمخزن"),"private reply reaches the worker");

// A photo, made smaller before it goes.
const png=Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAQ0lEQVR42u3OMQ0AAAgDIN8/9K3hHFQg0ttV8w8BAgQIECBAgAABAgQIECBAgAABAgQIECBAgAABAgQIECBAgACBlw8xQAAB0TJ6tgAAAABJRU5ErkJggg==","base64");
await w.setInputFiles("#chPic",{name:"p.png",mimeType:"image/png",buffer:png});await w.waitForTimeout(2500);
const files=await query("chatFiles");
ok(files.some(d=>d.fields.kind.stringValue==="image"&&/^data:image\/jpeg;base64,/.test(d.fields.data.stringValue)),"photo saved as a compressed JPEG");
await boss.waitForTimeout(1500);
ok(await boss.evaluate(()=>[...document.querySelectorAll("#chMsgs img[data-file]")].some(i=>/^data:image\/jpeg/.test(i.src))),"manager sees the photo");

// A voice note: hold the mic, let go to send.
const mic=await w.$("#chMic");const mb=await mic.boundingBox();
await w.mouse.move(mb.x+mb.width/2,mb.y+mb.height/2);await w.mouse.down();await w.waitForTimeout(2500);
ok(await w.isVisible("#chRec"),"recording shows while the mic is held");
await w.mouse.up();await w.waitForTimeout(2500);
const vf=(await query("chatFiles")).find(d=>d.fields.kind.stringValue==="voice");
ok(vf&&/^data:audio\/(webm|ogg|mp4)/.test(vf.fields.data.stringValue),"voice note saved");
await boss.waitForTimeout(1500);
ok(await boss.isVisible("#chMsgs [data-voice]"),"manager gets the voice note");
await boss.click("#chMsgs [data-voice]");await boss.waitForTimeout(800);
ok(await boss.isVisible("#chMsgs .ch-voice.on"),"voice note plays");

// A price enquiry: the manager confirms a price, the worker adds it to the invoice.
await w.click("#chPlus");await w.click('[data-chp="price"]');await w.waitForTimeout(400);
await w.fill("#pqName","بسكت أبو الهيل");await w.click('#pqF button[type="submit"]');await w.waitForTimeout(1500);
await boss.waitForTimeout(1500);
ok((await boss.textContent("#chMsgs")).includes("استفسار سعر")&&(await boss.textContent("#chMsgs")).includes("بسكت أبو الهيل"),"manager gets the price enquiry");
await boss.fill("#chMsgs [data-qin]","1250");await boss.click("#chMsgs [data-qok]:not([data-save])");await boss.waitForTimeout(1800);
const wt=await w.textContent("#chMsgs");ok(wt.includes("1,250")&&wt.includes("إضافة للسلة فوراً"),"worker sees the confirmed price with «إضافة للسلة فوراً»");
await w.screenshot({path:"poschat-price.png"});
await w.click("#chMsgs [data-qadd]");await w.waitForTimeout(800);
const cart=await cartNames(w);
const flat=JSON.stringify(cart);
ok(flat.includes("شاي العروسة")&&flat.includes("بسكت أبو الهيل")&&flat.includes("1250"),"invoice kept its item and got the confirmed one");
await boss.screenshot({path:"poschat-boss.png"});

// A cash sale, then a request to take it back, approved by the manager from the chat.
await w.click("#chX");await w.waitForTimeout(300);
await w.evaluate(()=>document.querySelector('[data-act="checkout"]').click());await w.waitForTimeout(600);
await w.click("#coGo");await w.waitForTimeout(3000);
await w.evaluate(()=>document.querySelector('[data-go="sales"]').click());await w.waitForTimeout(2000);
await w.click("#invBtn");await w.waitForTimeout(500);
await w.click("[data-sale]");await w.waitForTimeout(800);
ok(await w.isVisible("#sdAsk"),"worker's invoice has «طلب إرجاع أو إلغاء»");
await w.click("#sdAsk");await w.waitForTimeout(300);await w.fill("#vkNote","الزبون رجّع البسكت");await w.click("#vkGo");await w.waitForTimeout(1500);
ok(await w.isVisible("#chBox")&&(await w.textContent("#chMsgs")).includes("بانتظار المدير"),"request shows in the private chat, pending");
await boss.waitForTimeout(1500);
await boss.click("#chMsgs [data-aok]");await boss.waitForTimeout(800);
ok((await boss.textContent("#modalRoot")).includes("بطلب عمر"),"approving opens the cancel window with the reason");
await boss.click("#vGo");await boss.waitForTimeout(2500);
const sales=await query("sales");const s=sales.map(d=>d.fields).find(f=>f.by&&f.by.stringValue==="عمر");
ok(s&&s.status.stringValue==="void","invoice cancelled by the manager");
await w.waitForTimeout(1500);
ok((await w.textContent("#chMsgs")).includes("تمت الموافقة"),"worker sees «تمت الموافقة»");
await w.screenshot({path:"poschat-approval.png"});

// Chat off for the worker: the button goes away at once.
await api("staff/update",bossTok,{uid:omarId,perms:{...mk.j.staff.perms,chat:false}});await w.waitForTimeout(3000);
ok(await w.isHidden("#hdChat")&&!(await w.locator("#tabs [data-tabchat]").count()),"chat perm off: no chat button");

// The debt book's owner, signed in to the cashier with the book's login: the chat is there, as the manager.
const o=(await fresh()).p;
await o.goto(U+"pos/");await o.waitForSelector("#sBook",{timeout:15000});await o.click("#sBook");await o.waitForSelector("#lUser");
await o.fill("#lUser","admin");await o.fill("#lPw","123456");await o.click("#lGo");await o.waitForTimeout(6000);
await o.waitForSelector("#hdChat",{timeout:15000}).catch(()=>{});ok(await o.isVisible(CHAT),"book owner gets the chat button");
await o.click(CHAT);await o.waitForTimeout(1500);
ok((await o.textContent("#chBox")).includes("عمر"),"book owner sees the workers' rooms");
await o.fill("#chText","هلا من صاحب الدفتر");await o.click("#chSend");await o.waitForTimeout(2000);
const ownTeam=await (await fetch(`${DOCS}/chat/team/msgs`,{headers:{Authorization:"Bearer owner"}})).json();
ok((ownTeam.documents||[]).some(d=>d.fields.text&&d.fields.text.stringValue==="هلا من صاحب الدفتر"),"book owner's message saved in the team room");
await o.screenshot({path:"poschat-owner.png"});

await b.close();
process.exit(bad?1:0);
