import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { WaveSync } from '../src/app.js';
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

test('sha256Hex computes SHA-256 and caches it per file object', async () => {
  const value = app();
  const bytes = new TextEncoder().encode('wavesync digest').buffer;
  const expected = createHash('sha256').update(Buffer.from(bytes)).digest('hex');
  const file = {};
  assert.equal(await value.sha256Hex(bytes, file), expected);
  assert.equal(value.digests.get(file), expected);
  assert.equal(await value.sha256Hex(new ArrayBuffer(0), file), expected);
});

test('sendCurrentFile attaches digest without mutating control metadata or sending for stale sessions', async () => {
  const bytes = new ArrayBuffer(4096);
  const file = { size: 4096 };
  const item = { id: 'track-a', file };
  const calls = [];
  const value = app();
  Object.assign(value, {
    session: 1, fileBuffer: bytes,
    fileMeta: { kind: 'track', epoch: 'epoch-a', trackId: 'track-a', name: 'A.mp3', mime: 'audio/mpeg', size: 4096, duration: 60 },
    store: { get: (id) => id === 'track-a' ? item : undefined },
    sha256Hex: async (input, key) => { assert.equal(input, bytes); assert.equal(key, file); return 'b'.repeat(64); }
  });
  const peer = { sendFile: async (...args) => { calls.push(args); } };
  await value.sendCurrentFile(peer, 1);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], bytes);
  assert.equal(calls[0][1].sha256, 'b'.repeat(64));
  assert.equal(calls[0][1].trackId, 'track-a');
  assert.equal(Object.hasOwn(value.fileMeta, 'sha256'), false);
  await value.sendCurrentFile(peer, 0);
  assert.equal(calls.length, 1);
});

test('loadTrack attaches digest to outgoing transfer metadata without mutating control metadata', async () => {
  const bytes = new ArrayBuffer(4096);
  const file = { size: 4096, arrayBuffer: async () => bytes };
  const item = { id: 'track-a', name: 'A.mp3', mime: 'audio/mpeg', file, duration: 0 };
  const value = app();
  let sentMeta = null;
  let sentControl = null;
  Object.assign(value, {
    state: { role: 'host', loading: false }, activeId: null,
    store: { get: (id) => id === 'track-a' ? item : undefined, currentId: null },
    audio: { ...value.audio, setBuffer() {} },
    decode: async () => ({ duration: 60 }),
    signal: { clock: { synced: true }, control: (message) => { sentControl = message; } },
    peers: { broadcastFile: async (_buffer, meta) => { sentMeta = meta; return []; } },
    renderQueue() {}, prefetchNext: async () => {}, recordHistory() {}
  });
  value.sha256Hex = async (input, key) => { assert.equal(input, bytes); assert.equal(key, file); return 'c'.repeat(64); };
  await value.loadTrack('track-a', false);
  assert.equal(sentMeta.sha256, 'c'.repeat(64));
  assert.equal(sentMeta.trackId, 'track-a');
  assert.equal(sentControl.kind, 'track');
  assert.equal(Object.hasOwn(sentControl, 'sha256'), false);
  assert.equal(Object.hasOwn(value.fileMeta, 'sha256'), false);
});
