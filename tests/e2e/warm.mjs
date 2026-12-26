// Not a test: opens the cashier once before the tests, so the first of them doesn't meet the emulators and the worker right after
// they start (on GitHub its first sign-in sometimes wasn't through after 15 seconds, on main too). Prints the time, and what the
// page says if it isn't in, so the cause shows in the log; the tests still check everything.
const { chromium } = await import(process.env.PW);
const b=await chromium.launch({executablePath:process.env.CHROME||undefined});
for(let i=1;i<=3;i++){
  const c=await b.newContext({locale:"ar-IQ",serviceWorkers:"block"}),p=await c.newPage(),t=Date.now();
  try{
    await p.goto("http://127.0.0.1:5075/pos/");await p.click("#sBook",{timeout:30000});
    await p.fill("#lUser","admin");await p.fill("#lPw","123456");await p.click("#lGo");await p.waitForSelector("#app:not([hidden])",{timeout:30000});
    console.log(`warm-up ${i}: signed in after ${Date.now()-t} ms`);if(i>1)break;
  }catch(e){console.log(`warm-up ${i}: not in after ${Date.now()-t} ms; the page says: ${(await p.innerText("body").catch(()=>"")).replace(/\s+/g," ").slice(0,200)}`)}
  await c.close();
}
await b.close();
