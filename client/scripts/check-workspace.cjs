// Full React app + real Express routes. Only the Firebase provider and database are fixtures.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),{spawn}=require('node:child_process');
const root=path.resolve(__dirname,'../..'),modules=path.join(root,'client/node_modules/'),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'attendance-integration-'));
const webpack=require(modules+'webpack'),WebSocket=require(modules+'ws');
const chromeBinary=process.env.CHROME_BIN||['/usr/bin/chromium','/usr/bin/chromium-browser','/usr/bin/google-chrome','/opt/google/chrome/chrome'].find(file=>fs.existsSync(file));
if(!chromeBinary)throw Error('Install Chromium/Chrome or set CHROME_BIN before running browser integration checks.');
fs.writeFileSync(tmp+'/firebase.js', `const identity=new URLSearchParams(window.location.search).get('identity')||'hr';const emails={hr:'surya_deekshith@shikshavertex.in',newbie:'new.employee@shikshavertex.in',viewer:'hr_pallavi@shikshavertex.in'};export function fixtureUser(){return {uid:identity,email:emails[identity],emailVerified:true,getIdToken:async()=>identity}}export const auth={currentUser:fixtureUser()};export const firebaseConfigured=true;`);
fs.writeFileSync(tmp+'/firebase-auth.js', `import {auth,fixtureUser} from './firebase';let observer=()=>{};export const onAuthStateChanged=(a,cb)=>{observer=cb;queueMicrotask(()=>cb(a.currentUser));return()=>{observer=()=>{}}};export async function signOut(){auth.currentUser=null;observer(null)}export async function signInWithEmailAndPassword(a,email,password){if(email!==fixtureUser().email||!password)throw {code:'auth/invalid-credential'};a.currentUser=fixtureUser();observer(a.currentUser);return {user:a.currentUser}}export const createUserWithEmailAndPassword=signInWithEmailAndPassword;export const reload=async()=>{};export const sendEmailVerification=async()=>{};export const sendPasswordResetEmail=async()=>{};`);
fs.writeFileSync(tmp+'/entry.jsx', `import React from 'react';import {createRoot} from 'react-dom/client';import App from '${root}/client/src/App';createRoot(document.getElementById('root')).render(<App/>);`);
function compile(){return new Promise((resolve,reject)=>webpack({mode:'development',devtool:false,entry:tmp+'/entry.jsx',output:{path:tmp+'/dist',filename:'app.js'},resolve:{modules:[root+'/client/node_modules','node_modules']},module:{rules:[{test:/\.[jt]sx?$/,exclude:/node_modules/,use:{loader:require.resolve(modules+'babel-loader'),options:{presets:[[require.resolve(modules+'@babel/preset-react'),{runtime:'automatic'}]]}}},{test:/\.css$/,use:[require.resolve(modules+'style-loader'),require.resolve(modules+'css-loader')]}]},plugins:[new webpack.DefinePlugin({'process.env.REACT_APP_API_URL':JSON.stringify('/api')}),new webpack.NormalModuleReplacementPlugin(/^\.\/firebase$/,tmp+'/firebase.js'),new webpack.NormalModuleReplacementPlugin(/^firebase\/auth$/,tmp+'/firebase-auth.js')]},(err,stats)=>err||stats.hasErrors()?reject(err||Error(stats.toString({all:false,errors:true}))):resolve()))}


const {createApp}=require(root+'/server/app'),{loadConfig}=require(root+'/server/config'),{createFakeFirestore}=require(root+'/server/test/fake-firestore'),express=require(root+'/server/node_modules/express'),{indiaDate}=require(root+'/server/security');
const date=indiaDate(Date.now()),past=indiaDate(Date.now()-86400000),config=loadConfig({WORKDAY_ATTENDANCE_ENABLED:'false',HR_ADMIN_EMAIL:'',HR_ADDITIONAL_ADMIN_EMAILS:'',DEVICE_COOKIE_SECRET:'full-app-fixture-'.repeat(4)});
// This test exercises setup-mode orchestration, not a phone's real passkey/GPS/SSID.
config.biometrics.required=false;
// Hardware is never simulated by product code: only this fixture submits synthetic native evidence.
const emails={hr:'surya_deekshith@shikshavertex.in',newbie:'new.employee@shikshavertex.in',viewer:'hr_pallavi@shikshavertex.in'};
const db=createFakeFirestore({['AllowedEmails/'+emails.hr]:{enabled:true,uid:'hr'},'Users/hr':{email:emails.hr,fullName:'HR Fixture'},'Employees/SV001':{fullName:'New Employee',designation:'Operations Executive',department:'Operations',team:'Campus',active:true}});
const tokens={hr:{uid:'hr',email:emails.hr,email_verified:true,committee:true},newbie:{uid:'newbie',email:emails.newbie,email_verified:true},viewer:{uid:'viewer',email:emails.viewer,email_verified:true}};
const fixtureAuth=now=>({verifyIdToken:async(token,revoked)=>{if(!revoked||!tokens[token])throw Error('Bad fixture identity');return {auth_time:Math.floor(now()/1000)-120,...tokens[token]}},getUser:async uid=>({uid,email:emails[uid],emailVerified:true,customClaims:{}}),getUsers:async ids=>({users:ids.map(({uid})=>({uid,email:emails[uid],emailVerified:true})),notFound:[]})});
const app=createApp({db,config,auth:fixtureAuth(Date.now)});
let releaseBuild='feed0001';
function mountFixture(app) {
app.get('/asset-manifest.json',(_,res)=>res.json({files:{'main.js':'/static/js/main.'+releaseBuild+'.js'}}));
app.use(express.static(tmp+'/dist'));app.use(express.static(root+'/client/public',{index:false}));app.get('/fonts/inter.ttf',(_,res)=>res.sendFile(root+'/client/public/fonts/inter.ttf'));app.get(['/', '/hr-mobile'],(_,res)=>res.send('<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>@font-face{font-family:Inter;src:url(/fonts/inter.ttf);font-weight:100 900}body{padding-top:32px}.tour-layout-docked{height:calc(100dvh - 32px)!important}#fixture{position:fixed;top:0;left:0;right:0;z-index:10000;background:#1e1b4b;color:white;font:12px Inter;padding:8px;text-align:center;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}</style></head><body><div id="fixture">Integration fixture · Sample data · Full React app + in-memory Express backend · Firebase provider simulated</div><div id="root"></div><script type="application/json" src="/static/js/main.'+releaseBuild+'.js"></script><script src="/app.js"></script></body></html>'));
}
mountFixture(app);
let server,workdayServer,chrome,ws,id=0, session;const pending=new Map();
const send=(method,params={},sess=session)=>new Promise((resolve,reject)=>{const request=++id;pending.set(request,{resolve,reject});ws.send(JSON.stringify({id:request,method,params,...(sess?{sessionId:sess}:{})}));});
const evaluate=async expression=>{const result=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(result.exceptionDetails)throw Error(result.exceptionDetails.exception?.description||result.exceptionDetails.text);return result.result.value;};
const delay=ms=>new Promise(r=>setTimeout(r,ms));
async function until(expression){for(let i=0;i<75;i++){if(await evaluate(`Boolean(${expression})`))return;await delay(200)}throw Error('Timed out waiting for '+expression)}
(async()=>{try{
 await compile();server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
 const devtools=new Promise((resolve,reject)=>{chrome=spawn(chromeBinary,['--headless=new','--no-sandbox','--disable-gpu','--disable-background-networking','--no-first-run','--remote-debugging-port=0','--user-data-dir='+tmp+'/profile-'+process.pid],{stdio:['ignore','ignore','pipe']});let err='';const timeout=setTimeout(()=>reject(Error('Chrome startup timeout: '+err.slice(-500))),20000);chrome.stderr.on('data',d=>{err+=d;const m=err.match(/DevTools listening on (ws:\/\/[^\s]+)/);if(m){clearTimeout(timeout);resolve(m[1])}});});
 ws=new WebSocket(await devtools);await new Promise(r=>ws.once('open',r));ws.on('message',data=>{const m=JSON.parse(data);if(m.id&&pending.has(m.id)){const p=pending.get(m.id);pending.delete(m.id);m.error?p.reject(Error(m.error.message)):p.resolve(m.result)}});
 const target=await send('Target.createTarget',{url:'about:blank'},null);session=(await send('Target.attachToTarget',{targetId:target.targetId,flatten:true},null)).sessionId;
 await send('Page.enable');await send('Runtime.enable');await send('Emulation.setDeviceMetricsOverride',{width:1440,height:1100,deviceScaleFactor:1,mobile:false});






 async function assert(expression,message){if(!await evaluate(`Boolean(${expression})`))throw Error(message)}
 const leaveWarning = `!window.dispatchEvent(new Event('beforeunload',{cancelable:true}))`;
 async function value(selector,val){await evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});if(!e)throw Error('Missing field '+${JSON.stringify(selector)});Object.getOwnPropertyDescriptor(e.tagName==='SELECT'?HTMLSelectElement.prototype:e.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype,'value').set.call(e,${JSON.stringify(val)});e.dispatchEvent(new Event(e.tagName==='SELECT'?'change':'input',{bubbles:true}));})()`)}
 async function click(text,scope='document'){await evaluate(`[...${scope}.querySelectorAll('button')].find(b=>b.textContent.trim()===${JSON.stringify(text)}).click()`)}
 async function chooseFixturePhoto(selector) {
  await evaluate(`(async () => {
    const source=document.createElement('canvas'); source.width=1024; source.height=512;
    const context=source.getContext('2d'), pixels=context.createImageData(1024,512);
    let random=12345;
    for(let i=0;i<pixels.data.length;i+=4){
      random=(Math.imul(random,1664525)+1013904223)>>>0;
      pixels.data[i]=(i/4%1024<512?0:176)+(random&63);
      pixels.data[i+1]=random>>>24;
      pixels.data[i+2]=(i/4%1024<512?176:0)+(random>>>6&63);
      pixels.data[i+3]=255;
    }
    context.putImageData(pixels,0,0);
    const file=new File([await new Promise(resolve=>source.toBlob(resolve,'image/png'))],'profile.png',{type:'image/png'});
    const input=document.querySelector(${JSON.stringify(selector)}), transfer=new DataTransfer(); transfer.items.add(file);
    input.files=transfer.files; input.dispatchEvent(new Event('change',{bubbles:true}));
  })()`);
  await until(`document.querySelector('.profile-photo-editor[open]')`);
 }
 async function open(identity, listener=server, startup){const context=(await send('Target.createBrowserContext',{},null)).browserContextId;const target=await send('Target.createTarget',{url:'about:blank',browserContextId:context},null);session=(await send('Target.attachToTarget',{targetId:target.targetId,flatten:true},null)).sessionId;await send('Page.enable');await send('Runtime.enable');await send('Emulation.setDeviceMetricsOverride',{width:1440,height:1100,deviceScaleFactor:1,mobile:false});if(startup)await send('Page.addScriptToEvaluateOnNewDocument',{source:startup});await send('Page.navigate',{url:'http://127.0.0.1:'+listener.address().port+'/?identity='+identity});return session}
 async function shot(name){if(!process.env.INTEGRATION_SCREENSHOTS)return;const folder=path.resolve(root,process.env.INTEGRATION_SCREENSHOTS);fs.mkdirSync(folder,{recursive:true});const r=await send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});fs.writeFileSync(path.join(folder,'workspace-integration-'+name+'.png'),Buffer.from(r.data,'base64'))}
 async function mobile(name){for(const width of [320,360,768]){await send('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:width<768});await evaluate('window.scrollTo(0,0)');await assert('document.documentElement.scrollWidth<='+width,'Full '+name+' workspace overflows at '+width+'px');if(width===360)await shot(name+'-mobile');}await send('Emulation.setDeviceMetricsOverride',{width:1440,height:1100,deviceScaleFactor:1,mobile:false});}
 const hr=await open('hr');
 await until(`document.querySelector('#my-check-in') && document.querySelector('.header-actions button')?.innerText==='HR Control'`);
 await assert(`!(${leaveWarning}) && ![...document.querySelectorAll('button')].some(button=>button.textContent==='Exit app')`,'A clean website should have no exit prompt or Exit app button');
 await assert(`!document.querySelector('#hr-controls')`,'Legacy HR sign-in must start on personal attendance');
 await assert(`document.querySelector('.app-header .brand')?.innerText.trim()==='Shikhavertex employee workspace'`,'The website header should show the workspace name');
 await click('HR Control');
 await until(`document.querySelector('#hr-controls') && document.querySelector('#employee-search') && document.querySelector('#attendance-search')`);
 const emailFile=tmp+'/employee-emails.json';
 fs.writeFileSync(emailFile,JSON.stringify({employees:[{employeeId:'SV001',fullName:require(root+'/server/employees.json')[0].fullName,email:emails.newbie}]}));
 await evaluate(`document.querySelector('.email-import summary').click()`);
 const documentNode=await send('DOM.getDocument');
 const fileInput=await send('DOM.querySelector',{nodeId:documentNode.root.nodeId,selector:'#employee-email-file'});
 await send('DOM.setFileInputFiles',{nodeId:fileInput.nodeId,files:[emailFile]});
 await until(`document.querySelector('.email-import').innerText.includes('Ready to import 1 employee emails.')`);
 await assert(`[...document.querySelectorAll('.email-import button')].find(button=>button.textContent==='Save registration emails').disabled`,'Import must require explicit HR confirmation');
 await until(leaveWarning);
 await evaluate(`document.querySelector('.email-import input[type=checkbox]').click()`);await click('Save registration emails');
 await until(`document.querySelector('.email-import').innerText.includes('1 registration emails saved')`);
 await until(`!(${leaveWarning})`);
 if(db.dump()['Employees/SV001'].registrationEmail!==emails.newbie||db.dump()['AllowedEmails/'+emails.newbie])throw Error('Private email import changed permissions or failed to save metadata');
 await until(`document.querySelector('.employee-directory').innerText.includes('Official registration email; login not linked')`);
 await until(`document.querySelector('#attendance-search') && !document.querySelector('.attendance-dashboard [role=alert]')`);
 await assert(`document.querySelector('.workspace-nav-links a').getAttribute('href')==='#all-attendance'`,'HR navigation should prioritize team attendance');
 await evaluate(`document.querySelector('.workspace-nav a[href="#hr-controls"]').click()`);
 await until(`document.querySelector('.workspace-nav a[aria-current="location"]')?.getAttribute('href')==='#hr-controls'`);
 await evaluate(`history.replaceState(null,'',location.pathname+location.search);window.dispatchEvent(new HashChangeEvent('hashchange'));window.scrollTo(0,0)`);
 await value('#attendance-search','New Employee');await click('Create attendance event');await value('#command-event-title','Daily employee attendance');await value('#command-event-date',date);await click('Create event');await until(`!!document.querySelector('[aria-label="Open check-in for Daily employee attendance"]')`);
 await until(`document.querySelector('#attendance-event option[value]:not([value=""])')`);await assert(`document.querySelector('#attendance-search').value==='New Employee'`,'HR event refresh lost report filters');
 const eventId=Object.entries(db.dump()).find(([key])=>key.startsWith('Events/'))[0].split('/')[1];
 await evaluate(`document.querySelector('[aria-label="Open check-in for Daily employee attendance"]').click()`);await until(`!!document.querySelector('[aria-label="Close check-in for Daily employee attendance"]')`);
 const employee=await open('newbie');await until(`document.querySelector('#employee-name')`);await value('#employee-name','New Employee');
 await chooseFixturePhoto('.approval-gate input[accept*="heic"]');
 await click('Use photo');
 await until(`document.querySelector('.approval-gate .profile-photo-trigger img')?.src.startsWith('data:image/jpeg')`);
 await click('Request HR approval');await until(`document.body.innerText.includes('Your request is with HR')`);
 session=hr;await click('Refresh directory & requests');await until(`!!document.querySelector('#employee-newbie')`);await value('#employee-newbie','SV001');await evaluate(`document.querySelector('#employee-newbie').closest('article').querySelector('input[type=checkbox]').click()`);await click('Approve employee');await until(`!document.querySelector('#employee-newbie') && document.querySelector('.attendance-dashboard .report-table tbody')?.innerText.includes('New Employee')`);
 await assert(`document.querySelector('#attendance-search').value==='New Employee' && [...document.querySelector('#report-member').options].some(o=>o.value==='newbie')`,'Approval did not refresh reporting cohort/HR movement member choices');
 session=employee;await click('Check approval status');await until(`document.querySelector('#my-check-in #event option[value="${eventId}"]')`);
 await assert(`document.querySelector('#my-check-in button[type=submit]').disabled`,'Browser check-in must remain unavailable without native connection observation');
 await assert(`!/temporary setup mode|wi-fi|room.?code/i.test(document.body.innerText)`,'Obsolete prerequisite wording remains visible');
 async function nativeFixture(path,identity,body){
  const point={latitude:config.venue.latitude,longitude:config.venue.longitude,accuracyMeters:5,capturedAt:Date.now()};
  const wifi={transport:'wifi',ssid:'Shikshavertex_5G',observedAt:Date.now()};
  return evaluate(`fetch('/api'+${JSON.stringify(path)},{method:'POST',credentials:'include',headers:{'Content-Type':'application/json',Authorization:'Bearer '+${JSON.stringify(identity)}},body:JSON.stringify(${JSON.stringify({location:point,wifi,...body})})}).then(async r=>({status:r.status,data:await r.json()}))`);
 }
 const rejected=await nativeFixture('/attendance','newbie',{eventId,location:{latitude:13.1,longitude:77.6,accuracyMeters:5,capturedAt:Date.now()}});
 if(rejected.status!==403)throw Error('Offsite native fixture was not rejected');
 const marked=await nativeFixture('/attendance','newbie',{eventId});
 if(marked.status!==200||!marked.data.attendance?.locationVerified)throw Error('Matching native venue fixture failed: '+JSON.stringify(marked));
 if(marked.data.attendance.fullName!=='New Employee'||!(Date.parse(marked.data.attendance.signedInAt)<Date.parse(marked.data.attendance.timestamp)))throw Error('Check-in did not capture the approved employee name and sign-in time');
 await click('Refresh my attendance');await until(`document.querySelector('#my-history tbody')?.innerText.includes('Daily employee attendance')`);
 await assert(`!document.querySelector('#event option[value="${eventId}"]')`,'Confirmed receipt did not prevent a duplicate');await shot('employee');await mobile('employee');
 session=hr;await click('Refresh attendance records');await until(`document.querySelector('.attendance-dashboard tbody')?.innerText.includes('Marked')`);
 // Exercise the HR form through the real amendment endpoint and audit transaction.
 await until(`document.querySelector('.attendance-dashboard details summary')`);
 await evaluate(`[...document.querySelectorAll('.attendance-dashboard summary')].find(el=>el.textContent.includes('HR: update departure')).click()`);
 await value('.attendance-dashboard details select','afternoon');
 await value('.attendance-dashboard details input:not([type=time])','Approved afternoon leave');
 await until(leaveWarning);
 await click('Save HR update');
 await until(`document.querySelector('.attendance-dashboard tbody')?.innerText.includes('Half-day leave: afternoon')`);
 await until(`!(${leaveWarning})`);
 const amendedRecord=db.dump()['AttendanceLogs/'+marked.data.attendance.id];
 const amendmentAudits=Object.entries(db.dump()).filter(([key])=>key.startsWith('AttendanceAudit/'));
 if(amendedRecord.timestamp!==marked.data.attendance.timestamp || amendmentAudits.length!==1 || amendmentAudits[0][1].operatorUid!=='hr')throw Error('HR update lost original time or audit identity');
 await assert(`!document.querySelector('.help-chat')`,'The old help chat launcher is still visible');
 await assert(`[...document.querySelectorAll('button')].find(b=>b.textContent==='Committee attendance override').disabled`,'Browser HR could bypass attendance requirements');
 const duplicate=await nativeFixture('/attendance/manual','hr',{eventId,email:emails.newbie,reason:'Duplicate must preserve original self check-in'});
 if(duplicate.status!==200||duplicate.data.alreadyMarked!==true)throw Error('Duplicate native fixture override changed the original');
 const firstLogs=Object.entries(db.dump()).filter(([key,row])=>key.startsWith('AttendanceLogs/')&&row.uid==='newbie'&&row.eventId===eventId).map(([,row])=>row);if(firstLogs.length!==1||firstLogs[0].method!=='self')throw Error('HR duplicate replaced the employee receipt');
 const override=await nativeFixture('/attendance/manual','hr',{eventId,email:emails.hr,reason:'Identity confirmed for fixture manual attendance'});
 if(override.status!==200)throw Error('Native operator fixture could not record audited override');
 await evaluate(`document.querySelector('[aria-label="Refresh attendance sessions"]').click()`);await until(`document.querySelector('[aria-label="Manual attendance override audit"]')?.innerText.includes('Administrator UID: hr')`);
 await assert(`document.querySelector('#attendance-search').value==='New Employee'`,'Attendance refresh reset report filters');await shot('hr');await mobile('hr');
 await value('#report-date',past);await value('#report-member','newbie');await click('Load daily report');await until(`document.querySelector('.movement-panel .report-results')`);await assert(`document.querySelector('.movement-panel').innerText.includes('10h 0m') && document.querySelector('.movement-panel').innerText.includes('No confirmed movement observations')`,'Movement no-evidence snapshot invented time');
 const viewer=await open('viewer');await until(`document.querySelector('.attendance-dashboard tbody')?.innerText.includes('New Employee')`);await assert(`!document.querySelector('#my-check-in') && !document.querySelector('#hr-controls') && !document.querySelector('#hr-directory') && !document.querySelector('#movement-report') && document.body.innerText.includes('Attendance viewer')`,'Viewer-only scope leaked employee/HR/movement controls');await shot('viewer');await mobile('viewer');
 await assert(`![...document.querySelectorAll('button')].some(b=>b.textContent==='Delete check-in')`,'Viewer can see delete controls');
 session=hr;
 await assert(`document.querySelector('.attendance-dashboard tbody').innerText.includes('Name at check-in: New Employee') && document.querySelector('.attendance-dashboard tbody').innerText.includes('Signed in:')`,'Report omitted saved name or sign-in time');
 await click('Delete check-in');
 await value('.attendance-delete input','HR approved deletion');
 await click('Confirm deletion');
 await until(`document.querySelector('.attendance-dashboard tbody')?.innerText.includes('Not marked yet')`);
 if(db.dump()['AttendanceLogs/'+marked.data.attendance.id]||!Object.values(db.dump()).some(row=>row.action==='delete'&&row.attendanceId===marked.data.attendance.id&&row.operatorUid==='hr'))throw Error('Deletion did not remove the record and save an HR audit');
 session=employee;await click('Refresh my attendance');
 await until(`!document.querySelector('#my-history tbody')?.innerText.includes('Daily employee attendance')`);
 session=viewer;
 await db.collection('AttendanceViewers').doc(emails.viewer).set({enabled:false},{merge:true});await click('Refresh attendance records');await until(`document.querySelector('.attendance-dashboard [role=alert]') && !document.querySelector('.attendance-dashboard tbody')`);await assert(`!document.querySelector('.range-export')`,'Viewer revocation kept CSV controls');
 session=employee;
 const bindingCookie = async () => (await send('Network.getCookies',{urls:[`http://127.0.0.1:${server.address().port}/`]})).cookies.find(cookie=>cookie.name==='placement_device')?.value;
 const previousBinding = await bindingCookie();
 await click('Log out');await until(`document.querySelector('dialog[open] #log-out-title')`);
 await click('Cancel',`document.querySelector('dialog[open]')`);
 await assert(`!!document.querySelector('#my-history') && !document.querySelector('dialog[open]')`,'Cancelling logout changed the signed-in screen');
 await click('Log out');await click('Log out',`document.querySelector('dialog[open]')`);
 await until(`document.body.innerText.includes('Sign in to check in')`);
 await assert(`document.querySelector('#email')?.value==='' && !document.querySelector('#my-history') && !document.body.innerText.includes('This browser was first registered to')`,'Sign-out disclosed the previous profile');
 if(!previousBinding || previousBinding!==await bindingCookie()) throw Error('Sign-out changed the browser binding');
 await until(`[...document.querySelectorAll('.brand-logo,.onboarding-art img')].every(image=>image.complete&&image.naturalWidth>0)`);
 await shot('sign-in');await mobile('sign-in');
 await evaluate(`document.querySelectorAll('.tabs button')[1].click()`);await until(`document.querySelector('.auth-card h2')?.innerText==='Create your account'`);await shot('registration');await mobile('registration');
 let workdayTime=Date.parse(date+'T12:00:00+05:30');
 const workdayConfig={...config,workdayAttendance:true,wifi:{...config.wifi,allowedBssids:['24:89:c1:08:7a:41']}};
 const workdayApp=createApp({db,config:workdayConfig,now:()=>workdayTime,auth:fixtureAuth(()=>workdayTime)});
 mountFixture(workdayApp);
 workdayServer=workdayApp.listen(0,'127.0.0.1');await new Promise(resolve=>workdayServer.once('listening',resolve));
 // The current workday gets a first-run tour in this fixture independently
 // of the earlier legacy workspace regression.
 await db.collection('GuidedTourProgress').doc('hr').delete();
 await db.collection('GuidedTourProgress').doc('newbie').delete();
 const tourLayer = 'document.querySelector(".tour-layer")';
 const guideStep = title => until(`document.querySelector('#guided-tour-title')?.innerText===${JSON.stringify(title)} && document.querySelector('.tour-highlight')`);
 const spotlight = async (step, selector) => {
   const target = JSON.stringify(selector);
   const isAligned = `(()=>{const highlight=document.querySelector('[data-highlight-step="${step}"]'), anchor=document.querySelector(${target});
     if(!highlight||!anchor)return false;
     const h=highlight.getBoundingClientRect(), a=anchor.getBoundingClientRect();
     const x=a.left+a.width/2, y=a.top+a.height/2;
     return h.width>0 && h.height>0 && x>=h.left && x<=h.right && y>=h.top && y<=h.bottom;})()`;
   await until(isAligned);
   await send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
   await until(isAligned);
   await send('Emulation.setDeviceMetricsOverride',{width:1440,height:1100,deviceScaleFactor:1,mobile:false});
   await until(isAligned);
 };
 const waitProgress = async (uid, status, step) => {
   for(let i=0;i<75;i++){
     const progress=db.dump()['GuidedTourProgress/'+uid];
     if(progress?.status===status && (!step || step===progress.step))return;
     await delay(100);
   }
   throw Error('Tour state did not persist for '+uid);
 };
 const hrWorkday=await open('hr',workdayServer,`Object.defineProperty(document,'hidden',{get:()=>false})`);
 await until(`document.querySelector('.workday-home')?.innerText.includes('registered phone') && document.querySelector('.header-actions button')?.innerText==='HR Control'`);
 await assert(`!document.querySelector('.hr-tabs')`,'Daily HR sign-in must start on personal attendance');
 await assert(`document.querySelector('.workday-home h2 + .workday-email')?.textContent===${JSON.stringify(emails.hr)}`,'The full work email should have its own line beneath the name');
 await mobile('hr-personal');
 await click('HR Control');
 await until(`document.querySelector('.hr-metrics')?.innerText.includes('Total employees')`);
 await guideStep('Today’s attendance');
 await spotlight('today', 'button[data-tour=hr-today]');
 await assert(`document.activeElement?.id==='guided-tour-title'`,'The first tour step did not receive keyboard focus');
 await assert(`document.querySelector('.tour-count').innerText.endsWith('1 of 7')`,'HR tour has the wrong initial step count');
 for(const [title,step,selector] of [
   ['Attendance totals','summary','.hr-metrics'],
   ['Monthly register','register','button[data-tour=hr-register]'],
   ['Review or edit a day','cell','button[data-tour=hr-cell]'],
   ['Select a month','month','select[data-tour=hr-month]'],
   ['Download Excel','export','button[data-tour=hr-export]'],
   ['Employee directory','employees','button[data-tour=hr-employees]']]){
   await click('Next',tourLayer);await guideStep(title);
   await spotlight(step,selector);
   if(title==='Review or edit a day'){
     await assert(`document.querySelector('.hr-grid') && document.querySelector('.hr-tabs [aria-current=page]').innerText==='Register'`,'Tour did not navigate to the actual register');
     await shot('hr-tour');await mobile('hr-tour');
   }
 }
 await click('Next',tourLayer);
 await until(`document.querySelector('#guided-tour-title')?.innerText==='Guide complete'`);
 await click('Finish',tourLayer);
 await waitProgress('hr','completed');
 await click('Register');
 await until(`document.querySelector('.hr-grid')?.innerText.includes('New Employee')`);
 await assert(`getComputedStyle(document.querySelector('.hr-grid thead th')).position==='sticky' && getComputedStyle(document.querySelector('.hr-grid tbody th')).position==='sticky'`,'Register headers and names should stay frozen');
 await shot('hr-register');await mobile('hr-register');
 await click('Settings');
 await until(`document.querySelector('#workday-settings [role=switch]')?.checked`);
 await evaluate(`document.querySelector('#workday-settings details summary').click()`);
 await evaluate(`document.querySelector('#workday-settings [role=switch]').click()`);
 await click('Save attendance policy');
 await until(`document.querySelector('#workday-settings [role=status]')?.textContent.includes('Attendance policy saved')`);
 if(db.dump()['System/workday-attendance'].offices[0].requireWifi!==false)throw Error('HR office toggle did not persist');
 await evaluate(`document.querySelector('.tour-settings > summary').click()`);
 await until(`document.querySelector('.tour-settings form')`);
 await assert(`document.querySelector('.tour-settings').innerText.includes('Completed 1 · Skipped 0')`,'Tour counts do not reflect unique accounts');
 await evaluate(`document.querySelector('.tour-settings form > details').open=true`);
 await value('.tour-settings textarea','Confirm your name and work email.');
 await evaluate(`document.querySelector('.tour-settings input[type=checkbox]').click()`);
 await click('Save tour settings');
 await until(`!document.querySelector('.tour-dock') && document.querySelector('.tour-settings [role=status]')?.innerText==='Tour settings saved.'`);
 await assert(`document.querySelector('.tour-settings .tour-replay').textContent==='Replay tour'`,'Settings toggle removed Replay tour');
 await evaluate(`document.querySelector('.tour-settings input[type=checkbox]').click()`);
 await click('Save tour settings');await until(`document.querySelector('.tour-dock')`);
 await click('Employees'); await until(`document.querySelector('.hr-directory')?.innerText.includes('New Employee')`);
 await click('Add employee'); await until(`document.querySelector('dialog[open] input[name=employeeId]')`);
 await assert(`!document.querySelector('dialog[open] input[name=shiftStart]')`,'Add employee should use the default shift');
 await value('dialog input[name=employeeId]','OPS-101'); await value('dialog input[name=fullName]','Test Operations');
 await value('dialog input[name=email]','operations@shikshavertex.in'); await value('dialog input[name=department]','Operations');
 await click('Save employee'); await until(`document.querySelector('.hr-directory')?.innerText.includes('Test Operations')`);
 if(db.dump()['Employees/OPS-101'].shiftStart!==null)throw Error('Adding an employee saved a shift override');
 await evaluate(`document.querySelector('[aria-label="Edit Test Operations"]').click()`);
 await until(`document.querySelector('dialog[open] input[name=shiftStart]')`);
 await evaluate(`document.querySelector('dialog[open] [aria-label="Close dialog"]').click()`);
 await click('Register');
 await until(`document.querySelector('.hr-grid')?.innerText.includes('Test Operations')`);
 await evaluate(`[...document.querySelectorAll('.hr-cell')].find(button=>button.getAttribute('aria-label').startsWith('Test Operations, ${date}')).click()`);
 await assert(`!(${leaveWarning})`,'Opening a register cell without changes should not trigger a warning');
 await value('dialog textarea','Discard this draft');await until(leaveWarning);
 await evaluate(`document.querySelector('dialog [aria-label="Close dialog"]').click()`);await until(`!(${leaveWarning})`);
 await evaluate(`[...document.querySelectorAll('.hr-cell')].find(button=>button.getAttribute('aria-label').startsWith('Test Operations, ${date}')).click()`);
 await click('Mark as Half Day'); await value('dialog textarea','Left early');
 await until(leaveWarning);
 await click('Save attendance status'); await until(`[...document.querySelectorAll('.hr-cell')].some(button=>button.getAttribute('aria-label').startsWith('Test Operations, ${date}, Half Day, edited'))`);
 await until(`!(${leaveWarning})`);
 await click('Today');
 await until(`document.querySelector('.hr-today-lists')?.innerText.includes('Test Operations')`);

 await open('newbie',workdayServer);
 await until(`document.querySelector('.workday-home')?.innerText.includes('registered phone')`);
 await assert(`document.querySelector('.workday-home h2 + .workday-email')?.textContent===${JSON.stringify(emails.newbie)}`,'The employee’s work email is missing or truncated');
 await guideStep('Your profile');
 await spotlight('profile','[data-tour=employee-profile]');
 await assert(`document.querySelector('#guided-tour-copy').innerText==='Confirm your name and work email.' && document.querySelector('.tour-count').innerText.endsWith('1 of 7')`,'Employee tour did not receive the HR copy or the full main tour');
 await click('Next',tourLayer);await guideStep('Add a profile photo');
 await click('Next',tourLayer);await guideStep('Set up biometrics');
 await click('Next',tourLayer);await guideStep('Mark attendance');
 await assert(`document.querySelector('#guided-tour-copy').innerText.includes('registered phone') && !document.querySelector('.workday-primary')`,'Regular browser suggests it can mark attendance');
 await click('Next',tourLayer);await guideStep('Attendance confirmation');
 await spotlight('confirmation','[data-tour=employee-confirmation]');
 await assert(`document.querySelector('.tour-example')?.textContent.includes('Example') && !document.querySelector('.workday-result')`,'Confirmation is not a clearly marked example');
 await waitProgress('newbie','in-progress','confirmation');
 await evaluate(`window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}))`);
 await until(`!document.querySelector('.tour-layer') && document.querySelector('.tour-dock').innerText.includes('Resume tour')`);
 const fixtureBridge=`
   window.fixtureClock=${workdayTime};window.fixtureOffsite=true;
   async function workdayFixture(path,token,body){
     const response=await fetch('/api/workday/'+path,{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token,'X-Attendance-Phone':'a'.repeat(64)},body:JSON.stringify(body)});
     return {status:response.status,data:await response.json()};
   }
   window.webkit={messageHandlers:{attendance:{postMessage:async input=>{
     if(input.action==='checkoutAlert'){window.checkoutAlerted=true;return {status:200};}
     if(input.action!=='markWorkday')return {status:200,data:{pending:false}};
     const bound=await workdayFixture('phone',input.idToken,{});if(bound.status!==200)return bound;
     return workdayFixture('mark',input.idToken,{date:input.date,kind:input.kind,attemptId:crypto.randomUUID(),confirmedEarly:input.confirmedEarly,
       wifi:input.kind==='out' ? {transport:'wifi',bssid:'24:89:c1:08:7a:41',observedAt:window.fixtureClock} : undefined,
       location:{latitude:${config.venue.latitude}+(window.fixtureOffsite ? 0.5 : 0),longitude:${config.venue.longitude},accuracyMeters:5,capturedAt:window.fixtureClock}});
   }}}};`;
 const employeeWorkday=await open('newbie',workdayServer,fixtureBridge);
 await until(`document.querySelector('.workday-primary')`);
 await mobile('daily-attendance-ready');
 await until(`document.querySelector('.tour-dock')?.innerText.includes('Resume tour') && !document.querySelector('.tour-layer')`);
 await click('Resume tour');await guideStep('Attendance confirmation');
 await click('Back',tourLayer);await guideStep('Mark attendance');
 await spotlight('check-in','button[data-tour=employee-mark]');
 await assert(`!document.querySelector('#guided-tour-copy').innerText.includes('Wi-Fi')`,'Location-only office showed a Wi-Fi prerequisite');
 await shot('employee-tour');await mobile('employee-tour');
 await send('Emulation.setEmulatedMedia',{features:[{name:'prefers-color-scheme',value:'dark'},{name:'prefers-reduced-motion',value:'reduce'}]});
 await until(`getComputedStyle(document.querySelector('.tour-dialog')).backgroundColor==='rgb(255, 255, 255)' && getComputedStyle(document.querySelector('.tour-dialog')).animationName==='none'`);
 await assert(`document.activeElement?.id==='guided-tour-title'`,'Moving back did not focus the current tour step');
 await mobile('employee-tour-dark');
 await send('Emulation.setEmulatedMedia',{features:[]});
 const markPoint=await evaluate(`(()=>{const button=document.querySelector('.workday-primary'), r=button.getBoundingClientRect();
   const point={x:r.x+r.width/2,y:r.y+r.height/2};return document.elementFromPoint(point.x,point.y)?.closest('button')===button ? point : null;})()`);
 if(!markPoint)throw Error('The tour blocks the real attendance control');
 await send('Input.dispatchMouseEvent',{type:'mousePressed',button:'left',clickCount:1,...markPoint});
 await send('Input.dispatchMouseEvent',{type:'mouseReleased',button:'left',clickCount:1,...markPoint});
 await until(`!document.querySelector('.tour-layer') && document.querySelector('.workday-home [role=alert]')?.innerText.includes('m away')`);
 await waitProgress('newbie','in-progress','check-in');
 await evaluate('window.fixtureOffsite=false');
 await click('Tap here to mark your attendance today');
 await until(`document.querySelector('.workday-result')?.innerText.includes('Check-in: Verified via Location')`);
 await assert(`!document.querySelector('.workday-result')?.innerText.includes('Location + Wi-Fi')`,'No Wi-Fi proof was captured at check-in');
 await mobile('daily-attendance-saved');
 session=hrWorkday;
 await until(`document.querySelector('.hr-today-lists section:first-child ul')?.innerText.includes('New Employee')`);
 session=employeeWorkday;
 workdayTime+=60000;await evaluate(`window.fixtureClock=${workdayTime}`);
 await click('Mark check-out');await until(`window.checkoutAlerted && document.querySelector('[role=alertdialog]')`);
 await click('Cancel');
 await assert(`document.querySelector('.workday-primary').innerText==='Mark check-out'`,'Cancelling check-out modified the saved check-in');
 await click('Mark check-out');await click('Yes, Check Out');
 await until(`document.querySelector('.workday-result')?.innerText.includes('0h 1m worked')`);
 await assert(`document.querySelector('.workday-result')?.innerText.includes('Check-out: Verified via Location + Wi-Fi')`,'Approved optional Wi-Fi proof was not shown at check-out');
 await click('History');await until(`document.querySelector('.workday-table tbody')?.innerText.includes('0h 1m')`);
 await click('Calendar');await mobile('daily-attendance-calendar');
 await evaluate(`document.querySelector('.tour-dock [aria-label="Hide for today"]').click()`);
 await until(`document.querySelector('.tour-dock [aria-label="Open guided tour"]')`);
 await evaluate(`document.querySelector('.tour-dock [aria-label="Open guided tour"]').click()`);
 await guideStep('Attendance confirmation');
 await spotlight('confirmation','[data-tour=employee-confirmation][data-tour-example=false]');
 await assert(`!document.querySelector('.tour-example') && document.querySelector('.workday-result')`,'Completed day should show the real receipt');
 await click('Next',tourLayer);await guideStep('Attendance history');
 await spotlight('history','button[data-tour=employee-history]');
 await click('Next',tourLayer);await guideStep('Replay this guide');
 await spotlight('help','button[data-tour=tour-dock]');
 await click('Skip tour',tourLayer);
 await waitProgress('newbie','skipped');
 await click('Today');
 await until(`document.querySelector('.workday-settings')`);
 await evaluate(`document.querySelector('.workday-settings').open=true`);
 await assert(`![...document.querySelectorAll('button')].some(button=>button.textContent==='Exit app')`,'The iPhone workspace should have no Exit app button');
 await click('Log out',`document.querySelector('.workday-settings')`);
 await until(`document.querySelector('dialog[open] #log-out-title')`);
 await click('Cancel',`document.querySelector('dialog[open]')`);
 await assert(`!!document.querySelector('.workday-result') && !document.querySelector('dialog[open]')`,'Cancelling logout in the iPhone workspace lost attendance');
 await until(`document.querySelector('.workday-avatar .profile-photo-trigger img')`);
 const originalPhoto=await evaluate(`document.querySelector('.workday-avatar img').src`);
 await chooseFixturePhoto('.workday-avatar input[accept*="heic"]');
 await mobile('profile-crop');
 await click('Cancel', `document.querySelector('.profile-photo-editor')`);
 await assert(`document.querySelector('.workday-avatar img').src===${JSON.stringify(originalPhoto)}`,'Cancelling the crop changed the saved profile');
 await chooseFixturePhoto('.workday-avatar input[accept*="heic"]');
 await click('Rotate 90°'); await click('Reset');
 await value('.profile-photo-editor input[type=range]','2');
 await evaluate(`for(let i=0;i<12;i++)document.querySelector('.profile-photo-stage canvas').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true,cancelable:true}))`);
 await evaluate(`(() => {
   const open=XMLHttpRequest.prototype.open;
   XMLHttpRequest.prototype.open=function(method,url,...args) {
     if(method==='PUT' && String(url).endsWith('/workday/photo')) {
       XMLHttpRequest.prototype.open=open;
       return open.call(this, method, '/api/photo-failure-fixture',...args);
     }
     return open.call(this, method, url,...args);
   };
 })()`);
 await click('Use photo');
 await until(`document.querySelector('.workday-home [role=alert]')?.innerText.includes('Upload failed')`);
 await assert(`document.querySelector('.workday-avatar img').src===${JSON.stringify(originalPhoto)}`,'A failed upload replaced the saved profile');
 await click('Try again');await until(`document.body.innerText.includes('Profile picture updated')`);
 const stored=db.dump()['Users/newbie'].attendancePhoto;
 if(stored===originalPhoto || stored.length<16384 || stored.length>270000 || db.dump()['Employees/SV001'].attendancePhoto!==stored)throw Error('Crop was not saved to the employee directory');
 if(!await evaluate(`(async()=>{
   const photo=await createImageBitmap(await (await fetch(document.querySelector('.workday-avatar img').src)).blob());
   const c=document.createElement('canvas'); c.width=c.height=512;
   const context=c.getContext('2d'); context.drawImage(photo,0,0);
   const center=context.getImageData(256,256,1,1).data, corner=context.getImageData(0,0,1,1).data;
   return photo.width===512 && photo.height===512 && center[2]>center[0]+60 && corner[0]>245 && corner[1]>245 && corner[2]>245;
 })()`))throw Error('The 512px result did not match the selected area or mask the corners');
 await click('History');await until(`document.querySelector('.profile-history-photo')?.src===${JSON.stringify(stored)}`);
 session=hrWorkday;
 await until(`[...document.querySelectorAll('.hr-today-lists img')].some(img=>img.src===${JSON.stringify(stored)})`);
 await click('Register');await until(`[...document.querySelectorAll('.hr-grid img')].some(img=>img.src===${JSON.stringify(stored)})`);
 session=employeeWorkday;
 await click('Today');
 await evaluate(`document.querySelector('.workday-avatar .profile-photo-trigger').click()`);
 await click('Remove photo');await click('Remove photo');
 await until(`document.body.innerText.includes('Profile picture removed')`);
 if(db.dump()['Users/newbie'].attendancePhoto!==null)throw Error('Confirmed removal did not clear the saved photo');
 console.log('Profile crop passed registration, cancel, rotate, zoom, position, 512px output, retry, history and HR refresh, and removal.');
 const androidUrl='http://127.0.0.1:'+workdayServer.address().port+'/hr-mobile';
 async function openAndroidHr(embeddedSession, token) {
   session=embeddedSession;
   await send('Page.addScriptToEvaluateOnNewDocument',{source:`
     if(location.pathname==='/hr-mobile') addEventListener('load',()=>{
       const channel=new MessageChannel();
       channel.port1.onmessage=({data})=>{
         const request=JSON.parse(data);
         channel.port1.postMessage(JSON.stringify({id:request.id,value:${JSON.stringify(token)}}));
       };
       window.postMessage('shikshavertex-hr',location.origin,[channel.port2]);
     });
   `});
   await send('Page.navigate',{url:androidUrl+'?tour=replay'});
 }
 await openAndroidHr(hrWorkday,'hr');
 await until(`document.querySelector('.hr-mobile-header') && document.querySelector('.hr-today-lists')?.innerText.includes('New Employee')`);
 await assert(`document.querySelector('.hr-mobile-header strong')?.innerText==='Shikhavertex employee workspace · HR'`,'The embedded HR screen should show the workspace name');
 await guideStep('Today’s attendance');
 await spotlight('today','button[data-tour=hr-today]');
 await click('Next',tourLayer);await guideStep('Attendance totals');
 await spotlight('summary','.hr-metrics');
 await mobile('hr-embedded');
 await assert(`!window.dispatchEvent(new Event('attendance-native-back',{cancelable:true}))`,'The first Android Back should be handled by the HR tour');
 await until(`!document.querySelector('.tour-layer')`);
 await click('Register');
 await until(`document.querySelector('.hr-cell:not([disabled])')`);
 await evaluate(`document.querySelector('.hr-cell:not([disabled])').click()`);
 await until(`document.querySelector('dialog[open]')`);
 await assert(`!window.dispatchEvent(new Event('attendance-native-back',{cancelable:true}))`,'Back should dismiss an open HR editor');
 await until(`!document.querySelector('dialog[open]') && document.querySelector('.hr-grid')`);
 await assert(`!window.dispatchEvent(new Event('attendance-native-back',{cancelable:true}))`,'Back from the HR register should return to Today');
 await until(`document.querySelector('.hr-today-lists')`);
 await assert(`window.dispatchEvent(new Event('attendance-native-back',{cancelable:true}))`,'The next Android Back should return to the native workspace');
 await openAndroidHr(employeeWorkday,'newbie');
 await until(`document.querySelector('[role=alert]')?.innerText.includes('Live attendance access is required')`);
 await assert(`!document.querySelector('.hr-tabs')`,'Embedded employee session displayed the HR workspace');
 session=await open('hr',workdayServer,`Object.defineProperty(document,'hidden',{get:()=>false})`);
 await until(`document.querySelector('.workday-home')`);
 const fixtureBinding = async () => (await send('Network.getCookies',{urls:[`http://127.0.0.1:${workdayServer.address().port}/`]})).cookies.find(cookie=>cookie.name==='placement_device')?.value;
 const cookieBeforeRefresh = await fixtureBinding();
 await assert(`!document.querySelector('.app-update-banner')`,'The current build should not offer a refresh');
 releaseBuild='feed0002';
 await evaluate(`window.dispatchEvent(new Event('online'))`);
 await until(`document.querySelector('.app-update-banner')?.innerText.includes('A new version is available.')`);
 await click('Refresh',`document.querySelector('.app-update-banner')`);
 await until(`document.querySelector('.app-update-dialog[open]')?.innerText.includes('Updating')`);
 await until(`document.querySelector('.workday-home') && document.querySelector('.app-update-banner')?.innerText.includes('latest version')`);
 if(!cookieBeforeRefresh || cookieBeforeRefresh!==await fixtureBinding())throw Error('A website update changed the signed-in browser binding');
 console.log('Website update verified across an actual tab reload with the signed-in workspace and binding intact.');
 console.log('Full-app integration passed: private HR file import with explicit confirmation and no login grant, workspace opens without a location gate, browser check-in blocked, offsite native fixture rejected, matching location/connection fixture accepted, real API/session cookies, unapproved request -> explicit HR profile approval -> employee check-in -> personal history, shared report/session/member-list refresh with filters preserved, immutable duplicate override, saved manual audit, HR half-day amendment with immutable timestamp and operator audit, role-specific guided tours, editable step text, account-level resume, and a real check-in click through the tour, verified sign-in metadata and HR-only audited deletion, empty movement evidence, viewer-only controls/revocation, sign-out binding, and the daily workday’s per-office Wi-Fi toggle, location-only check-in, optional Wi-Fi proof at check-out, early check-out confirmation, worked hours, responsive history, and the HR grid, roster edits, audited cell changes, and live arrival updates. Firebase Auth is a local provider fixture; biometrics are disabled only in this in-memory test, and native location/connection evidence is synthetic. This does not validate physical phone sensors. No real emails, Firebase or employee records changed.');
}catch(e){console.error(e.stack||e);if(ws&&session)try{console.error('Fixture page:',await evaluate('document.body.innerText.slice(0,5000)'))}catch{}process.exitCode=1}finally{if(ws)ws.close();if(chrome)chrome.kill('SIGTERM');for(const listener of [server,workdayServer])if(listener){listener.close();listener.closeAllConnections();}}})();
