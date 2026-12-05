import test from 'node:test';
import assert from 'node:assert/strict';
import { WaveSync } from '../src/app.js';
import { CONFIG } from '../src/config.js';
import { NetworkQuality } from '../src/network-quality.js';
import { HeadCache } from '../src/preload.js';
import { TrackStore,BufferCache } from '../src/track-store.js';
function app(){
  const value=Object.create(WaveSync.prototype);
  Object.assign(value,{session:1,selection:1,transport:0,state:{role:'host',loading:false},
    fileMeta:{trackId:'track-a'},activeId:'track-a',epoch:'epoch-a',hostId:'host-a',hostAvailable:true,
    pendingDecodeIds:new Set(),decodeChain:Promise.resolve(),cache:new BufferCache(),store:new TrackStore(),
    signal:{clock:{synced:true}},audio:{playing:false,duration:60,position:()=>0,play(){this.playing=true;},pause(){this.playing=false;}},
    ui:{notify(){}},patch(update){Object.assign(this.state,update);},publishTimeline(){},setMediaSession(){}});
  return value;
}
test('pending Play cannot override a newer Pause',async()=>{
  const value=app();let resumed;value.enableAudio=()=>new Promise(resolve=>resumed=resolve);
  const playing=value.play();value.pause();resumed();await playing;
  assert.equal(value.audio.playing,false);
});
test('pending Play cannot activate audio after selecting a different track',async()=>{
  const value=app();let resumed;value.enableAudio=()=>new Promise(resolve=>resumed=resolve);
  const playing=value.play();value.selection++;resumed();await playing;
  assert.equal(value.audio.playing,false);
});
test('decode serialization does not retain its successful AudioBuffer result',async()=>{
  const value=app();const buffer={duration:60};value.audio.decodeToBuffer=async()=>buffer;
  assert.equal(await value.decode(new ArrayBuffer(1)),buffer);
  assert.equal(await value.decodeChain,undefined);
});
test('host-unavailable guest cannot reactivate a cached playing timeline',()=>{
  const value=app();value.state.role='guest';value.hostAvailable=false;
  value.cache.set('track-a',{length:1,numberOfChannels:1});
  value.audio.setBuffer=()=>{throw new Error('Must not reactivate audio');};
  value.activateGuest('track-a');assert.equal(value.audio.playing,false);
});
test('duplicate delivered track is not decoded over the current buffer',async()=>{
  const value=app();value.state.role='guest';value.cache.set('track-a',{length:1,numberOfChannels:1});
  value.decode=()=>{throw new Error('Duplicate decode');};
  await value.receiveFile({id:'host-a',buffer:new ArrayBuffer(1),meta:{epoch:'epoch-a',trackId:'track-a'}},1);
  assert.equal(value.pendingDecodeIds.size,0);
});
test('failed replacement leaves active track in the queue',async()=>{
  const value=app();const [a]=value.store.append([{name:'A.wav',size:1,type:'audio/wav'},{name:'B.wav',size:1,type:'audio/wav'}]);
  value.activeId=a.id;value.store.currentId=a.id;value.loadTrack=async()=>{throw new Error('Unsupported audio');};
  await assert.rejects(value.removeTrack(a.id),/Unsupported/);
  assert.equal(value.store.get(a.id),a);
});
test('guests advertise preload capability only when the server offers it', async () => {
  const sent = [];
  const value = app();
  Object.assign(value, {
    state: { role: 'guest', name: 'Guest' }, sync: null,
    signal: { send: (message) => sent.push(message) },
    settings: { event() {}, diagnostics() {} }, renderDevices() {}, control() {}, invite() {}, ui: { notify() {}, renderQR() {} }
  });
  value.welcome({ id: 'host-a', host: 'host-a', epoch: 'epoch-a', peers: [] });
  assert.deepEqual(sent, []);
  value.welcome({ id: 'host-a', host: 'host-a', epoch: 'epoch-a', peers: [], preload: 1 });
  assert.deepEqual(sent, [{ t: 'preload-cap', v: 1 }]);
});

test('guest head preload is cached and acknowledged without decoding', async () => {
  const value = app();
  Object.assign(value, {
    state: { role: 'guest' }, headCache: new HeadCache(), headAcks: new Map(), headSent: new Set(),
    supportedPeers: new Set(), headChain: Promise.resolve(), decode: () => { throw new Error('must not decode a head'); },
    cache: new BufferCache(), peers: { peers: new Map() }
  });
  const controls = [];
  value.peers.peers.set('host-a', { sendControl: (message) => controls.push(message) });
  const buffer = new ArrayBuffer(2048);
  await value.receiveFile({
    id: 'host-a', buffer, part: 'head', offset: 0,
    meta: { epoch: 'epoch-a', trackId: 'track-b', size: 8192, duration: 200, mime: 'audio/mpeg' }
  }, 1);
  assert.equal(value.headCache.get('epoch-a', 'track-b').length, 2048);
  assert.deepEqual(controls, [{ kind: 'head-ack', trackId: 'track-b', epoch: 'epoch-a', bytes: 2048, size: 8192 }]);
  assert.equal(value.pendingDecodeIds.size, 0);
});

test('a completed full transfer discards its cached head before decoding', async () => {
  const value = app();
  Object.assign(value, {
    state: { role: 'guest' }, headCache: new HeadCache(), headAcks: new Map(), headSent: new Set(),
    supportedPeers: new Set(), headChain: Promise.resolve(), pendingDecodeIds: new Set(),
    cache: new BufferCache(), peers: { peers: new Map() }
  });
  value.headCache.set('epoch-a', 'track-a', { bytes: new ArrayBuffer(100), size: 200 });
  let decoded = 0;
  value.decode = async () => { decoded++; return { duration: 200 }; };
  value.patch = (update) => Object.assign(value.state, update);
  value.activateGuest = () => {};
  await value.receiveFile({
    id: 'host-a', buffer: new ArrayBuffer(200), part: 'full',
    meta: { epoch: 'epoch-a', trackId: 'track-a', size: 200, duration: 200, mime: 'audio/mpeg' }
  }, 1);
  assert.equal(decoded, 1);
  assert.equal(value.headCache.has('epoch-a', 'track-a'), false);
});

test('loadTrack resumes only peers whose acknowledgement matches epoch, track, and size', async () => {
  const bytes = new ArrayBuffer(4096);
  const item = { id: 'track-b', name: 'B.mp3', mime: 'audio/mpeg', size: 4096, duration: 200,
    file: { size: 4096, arrayBuffer: async () => bytes } };
  const value = app();
  Object.assign(value, {
    activeId: 'track-a', store: { currentId: 'track-a', get: (id) => id === 'track-b' ? item : undefined },
    cache: new BufferCache(), audio: { playing: false, pause() {}, setBuffer() {}, position: () => 0 },
    headAcks: new Map([
      ['peer-ok', new Map([['track-b', { epoch: 'epoch-a', bytes: 1024, size: 4096 }]])],
      ['peer-size', new Map([['track-b', { epoch: 'epoch-a', bytes: 1024, size: 999 }]])],
      ['peer-epoch', new Map([['track-b', { epoch: 'old', bytes: 1024, size: 4096 }]])]
    ]),
    supportedPeers: new Set(), headSent: new Set(), headChain: Promise.resolve(),
    quality: { profile: () => ({ prefetchNext: true }) }, prefetchNext: async () => {}, queueHeads: () => {},
    recordHistory: () => {}, renderQueue: () => {}, patch: (update) => Object.assign(value.state, update),
    signal: { clock: { synced: true }, control() {} }
  });
  let sent = null;
  value.peers = { broadcastFile: (...args) => { sent = args; return Promise.resolve([]); } };
  value.cache.set('track-b', { duration: 200 });
  value.decode = async () => { throw new Error('cached buffer should be used'); };
  await value.loadTrack('track-b', false);
  assert.deepEqual([...sent[2].entries()], [['peer-ok', 1024]]);
  assert.ok(sent[2] instanceof Map);
});

test('queued heads go only to capable peers without an ack and skip the active track', async () => {
  const head = async () => new Uint8Array(1024 * 1024).fill(7).buffer;
  const items = [
    { id: 'active', name: 'A.mp3', mime: 'audio/mpeg', duration: 200, file: { size: 1024 * 1024, arrayBuffer: head } },
    { id: 'queued', name: 'B.mp3', mime: 'audio/mpeg', duration: 200, file: { size: 1024 * 1024, arrayBuffer: head } }
  ];
  const calls = [];
  const peer = (id) => ({ id, dc: { readyState: 'open' }, sendFile: async (_bytes, _meta, options) => { calls.push([id, _meta.trackId, options]); } });
  const value = app();
  Object.assign(value, {
    state: { role: 'host' }, activeId: 'active', store: { items }, quality: { profile: () => ({ prefetchNext: true }) },
    peers: { peers: new Map([['ready', peer('ready')], ['acked', peer('acked')], ['closed', { id: 'closed', dc: { readyState: 'closed' }, sendFile: async () => {} }]]) },
    supportedPeers: new Set(['ready', 'acked', 'closed']),
    headAcks: new Map([['acked', new Map([['queued', { epoch: 'epoch-a', bytes: 1000, size: 1024 * 1024 }]])]]),
    headSent: new Set()
  });
  await value.preloadHeads(1, 1);
  assert.deepEqual(calls, [['ready', 'queued', { headBytes: 65536 }]]);
  await value.preloadHeads(1, 1);
  assert.equal(calls.length, 1);
});
test('LAN transition triggers one bounded burst and respects the cooldown',()=>{
  const value=app();const bursts=[];
  value.quality=new NetworkQuality({});
  value.sync={reportP2pSample(){}};
  value.signal={clock:{synced:true},burstClock:options=>{bursts.push(options);return true;}};
  value.p2pSample({rtt:8,jitter:1,loss:0});
  assert.equal(bursts.length,0);
  value.p2pSample({rtt:8,jitter:1,loss:0});
  assert.equal(bursts.length,1);
  assert.equal(bursts[0].count,CONFIG.lanBurstCount);
  assert.equal(bursts[0].intervalMs,CONFIG.lanBurstIntervalMs);
  value.p2pSample({rtt:8,jitter:1,loss:0});
  assert.equal(bursts.length,1);
});
