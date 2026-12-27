// Termux Node reports android inside Debian PRoot; the installed browser is Linux Chromium.
// Restrict this compatibility override to the test driver, never application capabilities.
if (process.platform === 'android' && process.env.WAVESYNC_PROOT_BROWSER === '1') {
  Object.defineProperty(process, 'platform', { value: 'linux' });
}
const { chromium } = await import('playwright');
import { createStaticServer } from './dev.mjs';
import { buildProfile } from './build.mjs';
import { createDevServer } from '../backend/dev-server.js';
import { mkdir,writeFile,readFile } from 'node:fs/promises';
import { resolve,dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const evidence=resolve(root,'test-results');await mkdir(evidence,{recursive:true});
const supportEnabled=JSON.parse(await readFile(resolve(root,'config','features.json'),'utf8')).supportCreator===true;
await buildProfile({profile:'official'});
const web=createStaticServer({port:0,directory:resolve(root,'dist','official')}),signal=createDevServer({port:0});
await Promise.all([web,signal].map(server=>server.listening?Promise.resolve():new Promise(resolve=>server.once('listening',resolve))));
const base=`http://127.0.0.1:${web.address().port}/?signal=${encodeURIComponent(`ws://127.0.0.1:${signal.address().port}/api/room`)}`;
let browser;const errors=[];const checks=[];
function wav(seconds=8,frequency=440){
  const rate=8000,frames=rate*seconds;const bytes=Buffer.alloc(44+frames*2);
  bytes.write('RIFF');bytes.writeUInt32LE(bytes.length-8,4);bytes.write('WAVEfmt ',8);bytes.writeUInt32LE(16,16);
  bytes.writeUInt16LE(1,20);bytes.writeUInt16LE(1,22);bytes.writeUInt32LE(rate,24);bytes.writeUInt32LE(rate*2,28);
  bytes.writeUInt16LE(2,32);bytes.writeUInt16LE(16,34);bytes.write('data',36);bytes.writeUInt32LE(frames*2,40);
  for(let i=0;i<frames;i++)bytes.writeInt16LE(Math.round(Math.sin(i/rate*Math.PI*2*frequency)*6000),44+i*2);
  return bytes;
}
try{
  browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||'/usr/bin/chromium',headless:true,
    args:['--no-sandbox','--disable-dev-shm-usage','--autoplay-policy=no-user-gesture-required']});
  const hostContext=await browser.newContext({viewport:{width:1440,height:900},serviceWorkers:'block'});
  const guestContext=await browser.newContext({viewport:{width:390,height:844},serviceWorkers:'block'});
  for (const context of [hostContext, guestContext]) {
    await context.route('**/*', route => {
      const url = new URL(route.request().url());
      return url.origin === new URL(base).origin ? route.continue() : route.abort('blockedbyclient');
    });
    await context.addInitScript(() => {
      // Local host candidates suffice here. Never contact public STUN services in QA.
      const Native = window.RTCPeerConnection;
      if (Native) window.RTCPeerConnection = class extends Native {
        constructor(config, constraints) { super({ ...config, iceServers: [] }, constraints); }
      };
    });
    if (context.routeWebSocket) await context.routeWebSocket('**/*', socket => {
      if (socket.url().startsWith(`ws://127.0.0.1:${signal.address().port}/`)) socket.connectToServer();
      else socket.close();
    });
  }
  const host=await hostContext.newPage(),guest=await guestContext.newPage();
  for(const page of [host,guest]) {
    page.setDefaultTimeout(30000); page.setDefaultNavigationTimeout(60000);
    page.on('pageerror',error=>errors.push(error.message));
  }
  await host.goto(base);await host.waitForFunction(()=>window.wavesync?.ui);
  await host.screenshot({path:resolve(evidence,'home-1440x900.png'),fullPage:true});
  if (supportEnabled) {
    await host.waitForFunction(()=>window.wavesync.ui.routes.has('support'));
    await host.evaluate(() => { location.hash = 'support'; });
    await host.waitForFunction(()=>window.wavesync.ui.view==='support');
    assert.equal(await host.locator('#support-screen').isVisible(),true);
  } else {
    assert.equal(await host.evaluate(()=>window.wavesync.ui.routes.has('support')),false);
    await host.evaluate(() => { location.hash = 'support'; });
    await host.waitForFunction(()=>window.wavesync.ui.view==='home');
    assert.equal(await host.locator('#support-screen').isVisible(),false);
  }
  await host.evaluate(() => { location.hash = 'settings'; });
  await host.waitForFunction(()=>window.wavesync.ui.view==='settings');
  assert.equal(await host.locator('#home-footer').isVisible(),false);
  checks.push(supportEnabled ? 'Support and Settings hash routes open without secondary-page Home footer' : 'Feature-gated Support fallback and Settings hash route open without secondary-page Home footer');
  await host.locator('#theme-select').selectOption('dark');
  await host.screenshot({path:resolve(evidence,'dark-1440x900.png'),fullPage:true});
  await host.locator('#theme-select').selectOption('light');
  await host.evaluate(() => { location.hash = 'home'; });
  await host.waitForFunction(()=>window.wavesync.ui.view==='home');
  await guest.goto(base);await guest.waitForFunction(()=>!!window.wavesync);
  await guest.screenshot({path:resolve(evidence,'home-390x844.png'),fullPage:true});
  await host.locator('#display-name').fill('Desktop host');await host.locator('#create-room').click();
  await host.waitForFunction(()=>window.wavesync.epoch&&window.wavesync.signal.clock.synced,null,{timeout:20000});
  const code=await host.evaluate(()=>window.wavesync.state.code);
  await guest.locator('#display-name').fill('Phone guest');await guest.locator('#join-code').fill(code);await guest.locator('#join-room').click();
  await guest.waitForFunction(()=>window.wavesync.epoch&&window.wavesync.signal.clock.synced,null,{timeout:20000});
  await guest.evaluate(()=>window.wavesync.audio.ctx.suspend());
  await guest.waitForFunction(()=>window.wavesync.state.audioEnabled===false);
  assert.equal(await guest.locator('#audio-permission').isVisible(),true);
  await guest.screenshot({path:resolve(evidence,'permission-390x844.png'),fullPage:true});
  await guest.locator('#enable-audio').click();
  await guest.waitForFunction(()=>window.wavesync.audio.ctx.state==='running');
  checks.push('Real AudioContext suspension exposes enable-audio permission/recovery action');
  await host.locator('#audio-files').setInputFiles([{name:'Test tone A.wav',mimeType:'audio/wav',buffer:wav(20)},
    {name:'Test tone B.wav',mimeType:'audio/wav',buffer:wav(20,660)}]);
  await host.waitForFunction(()=>window.wavesync.activeId&&!window.wavesync.state.loading);
  await guest.waitForFunction(()=>window.wavesync.cache.get(window.wavesync.activeId),null,{timeout:30000});
  checks.push('Real WebSocket room create/join and WebRTC DataChannel WAV transfer/decode');
  await host.locator('#play-toggle').click();
  await guest.waitForFunction(()=>window.wavesync.audio.playing,null,{timeout:15000});
  const playback=await Promise.all([host,guest].map(page=>page.evaluate(()=>({playing:window.wavesync.audio.playing,position:window.wavesync.audio.position(),trackId:window.wavesync.activeId}))));
  assert.equal(playback[0].trackId,playback[1].trackId);assert.ok(playback.every(p=>p.playing));
  checks.push('Host/guest actual AudioBufferSource playback; no acoustic accuracy claim');
  await host.screenshot({path:resolve(evidence,'host-1440x900.png'),fullPage:true});
  await guest.screenshot({path:resolve(evidence,'guest-390x844.png'),fullPage:true});
  assert.equal(await guest.locator('[data-host-only]:visible').count(),0);
  for(const page of [host,guest])assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  checks.push('Guest role separation and no horizontal overflow at target viewports');
  await host.locator('#play-toggle').click();await guest.waitForFunction(()=>!window.wavesync.audio.playing);
  checks.push('Authoritative pause reaches guest');
  const guestFirstTrack=await guest.evaluate(()=>window.wavesync.activeId);
  await host.locator('#next-track').click();await host.waitForFunction(id=>window.wavesync.activeId!==id,playback[0].trackId);
  await guest.waitForFunction(previous=>window.wavesync.activeId!==previous&&window.wavesync.activeId===window.wavesync.fileMeta?.trackId&&window.wavesync.cache.get(window.wavesync.activeId),guestFirstTrack);
  await host.locator('#play-toggle').click();await guest.waitForFunction(()=>window.wavesync.audio.playing);
  checks.push('Playlist transition by stable track identity');
  await guest.evaluate(()=>window.wavesync.signal.reconnect());
  await guest.waitForFunction(()=>window.wavesync.signal.registered&&[...window.wavesync.peers.peers.values()].some(p=>p.dc?.readyState==='open'),null,{timeout:25000});
  checks.push('Guest signaling reconnect rebuilds direct data channel');
  await host.evaluate(()=>window.wavesync.leave());
  await guest.waitForFunction(()=>!window.wavesync.hostAvailable);
  await guest.waitForFunction(()=>window.wavesync.signal.clock.quality().samples>=6,null,{timeout:10000});
  assert.equal(await guest.evaluate(()=>window.wavesync.audio.playing),false);
  checks.push('Host departure cannot restart guest via clock updates');
  await guest.evaluate(()=>window.wavesync.leave());
  await guest.evaluate(() => { location.hash = 'settings'; });
  await guest.waitForFunction(()=>window.wavesync.ui.view==='settings');
  await guest.locator('#theme-select').selectOption('dark');
  await guest.screenshot({path:resolve(evidence,'dark-390x844.png'),fullPage:true});
  await guest.evaluate(() => { location.hash = 'home'; });
  await guest.waitForFunction(()=>window.wavesync.ui.view==='home');
  await guest.locator('#join-code').fill('AAAAAA');
  await guest.locator('#join-room').click();
  await guest.waitForFunction(()=>window.wavesync.state.screen==='home'&&!!window.wavesync.state.homeError);
  await guest.screenshot({path:resolve(evidence,'error-390x844.png'),fullPage:true});
  checks.push('Nonexistent room produces actual backend error and deterministic home teardown');
  await guest.setViewportSize({width:320,height:844});
  assert.equal(await guest.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  checks.push('Theme switching and 320px reflow');
  assert.deepEqual(errors,[]);
  await writeFile(resolve(evidence,'browser-report.json'),JSON.stringify({status:'pass',checks,playback,errors,
    artifact:JSON.parse(await (await import('node:fs/promises')).readFile(resolve(root,'dist','official','build-info.json'),'utf8')),
    limitations:['Chromium on one machine, not independent physical audio outputs','No acoustic divergence, Android/iOS, Bluetooth or real Wi-Fi-band validation','Service worker tested separately in unit suite']},null,2));
  console.log(JSON.stringify({status:'pass',checks,playback,errors},null,2));
}catch(error){await writeFile(resolve(evidence,'browser-report.json'),JSON.stringify({status:'fail',checks,errors,error:error.stack},null,2));throw error;}
finally{await browser?.close();await Promise.all([web,signal].map(server=>new Promise(resolve=>server.close(resolve))));}
