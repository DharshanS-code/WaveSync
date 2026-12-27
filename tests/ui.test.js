import test from 'node:test';
import assert from 'node:assert/strict';
import { UI } from '../src/ui.js';
function ui() {
 const controls=new Map(['create-room','join-room'].map(id=>[id,{disabled:false}]));
 const value=Object.create(UI.prototype);value.el=Object.fromEntries(controls);value.last={};
 value.root={querySelectorAll:()=>[],getElementById:()=>null};
 value._text=()=>{};value._showScreen=()=>{};value.navigate=()=>{};value._applyPreference=()=>{};
 return {value,controls};
}
test('online transition never enables Create/Join during an active room',()=>{
 const {value,controls}=ui();value.render({role:'host',online:false,screen:'room'});value.render({online:true});
 assert.equal(controls.get('create-room').disabled,true);assert.equal(controls.get('join-room').disabled,true);
 value.render({role:null,screen:'home'});assert.equal(controls.get('create-room').disabled,false);
});
test('focus trap wraps forward and reverse among visible controls',()=>{
 const {value}=ui();let focused;
 const first={getClientRects:()=>[{}],closest:()=>null,focus:()=>{focused='first';}};
 const last={getClientRects:()=>[{}],closest:()=>null,focus:()=>{focused='last';}};
 const hidden={getClientRects:()=>[],closest:()=>null};
 const container={querySelectorAll:()=>[first,hidden,last]};
 const descriptor=Object.getOwnPropertyDescriptor(globalThis,'document');
 Object.defineProperty(globalThis,'document',{configurable:true,value:{activeElement:last}});
 try{
  let prevented=false;value._trapFocus({shiftKey:false,preventDefault(){prevented=true;}},container);
  assert.equal(focused,'first');assert.equal(prevented,true);
  document.activeElement=first;value._trapFocus({shiftKey:true,preventDefault(){}},container);assert.equal(focused,'last');
 }finally{if(descriptor)Object.defineProperty(globalThis,'document',descriptor);else delete globalThis.document;}
});
test('notification checkboxes display their nested persisted values',()=>{
 const {value}=ui();const room={dataset:{setting:'notifyRoom'},type:'checkbox'},playback={dataset:{setting:'notifyPlayback'},type:'checkbox'};
 value.root.querySelectorAll=()=>[room,playback];
 const original=Object.getOwnPropertyDescriptor(globalThis,'document');Object.defineProperty(globalThis,'document',{configurable:true,value:{documentElement:{dataset:{}}}});
 try{value.renderSettings({notifications:{room:true,playback:false},defaultVolume:1});assert.equal(room.checked,true);assert.equal(playback.checked,false);}
 finally{if(original)Object.defineProperty(globalThis,'document',original);else delete globalThis.document;}
});

import { readFile } from 'node:fs/promises';
function contrastRatio(a, b) {
 const channel = value => { const c = parseInt(value, 16) / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
 const luminance = hex => 0.2126 * channel(hex.slice(1, 3)) + 0.7152 * channel(hex.slice(3, 5)) + 0.0722 * channel(hex.slice(5, 7));
 const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
 return (high + 0.05) / (low + 0.05);
}
test('theme accents and button gradients meet WCAG AA contrast', async () => {
 const css = await readFile(new URL('../src/styles.css', import.meta.url), 'utf8');
 const onAccent = css.match(/--on-accent:\s*(#[0-9a-fA-F]{6})/)?.[1];
 assert.ok(onAccent, 'expected an --on-accent token');
 const accents = [...new Set([...css.matchAll(/--accent:\s*(#[0-9a-fA-F]{6})/g)].map(match => match[1]))];
 assert.ok(accents.length >= 6, 'expected light and dark tokens for all three accent themes');
 for (const color of accents) assert.ok(contrastRatio(onAccent, color) >= 4.5, `${onAccent} on ${color} must be >= 4.5:1`);
 const gradients = [...css.matchAll(/--gradient-accent:\s*linear-gradient\(([^)]+)\)/g)];
 assert.ok(gradients.length >= 9, 'expected light and dark accent gradients');
 for (const [, stops] of gradients) for (const color of stops.match(/#[0-9a-fA-F]{6}/g) || []) {
   assert.ok(contrastRatio(onAccent, color) >= 4.5, `${onAccent} on gradient stop ${color} must be >= 4.5:1`);
 }
 const darkAccents = ['#c5432e', '#c23c62', '#a56016'];
 for (const color of darkAccents) assert.ok(contrastRatio(color, '#1c1c18') >= 3, `${color} on dark surface must be >= 3:1`);
});
