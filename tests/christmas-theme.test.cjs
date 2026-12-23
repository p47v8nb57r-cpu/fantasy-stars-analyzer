const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
const script = source.match(/<script id="christmasThemeScript">([\s\S]*?)<\/script>/)[1];

function browser(at) {
  let now = Date.parse(at), enabled = false, callback, delay;
  const events = new Map();
  const document = {documentElement:{classList:{toggle(name, active) {
    assert.equal(name,'christmas-theme');enabled=active;
  }}},addEventListener:(name, fn)=>events.set(name,fn)};
  vm.runInNewContext(script,{Date:{now:()=>now,parse:Date.parse},document,
    window:{addEventListener:(name,fn)=>events.set(name,fn)},
    setTimeout(fn,ms){callback=fn;delay=ms;return 1;},
    clearTimeout(){callback=undefined;delay=undefined;}});
  return {enabled:()=>enabled,delay:()=>delay, advance(at,event) {
    now=Date.parse(at);const fn=event?events.get(event):callback;assert.equal(typeof fn,'function');fn();
  }};
}

test('Christmas theme starts on 23 December and expires at midnight Swedish time',()=>{
  const page=browser('2026-12-22T22:59:59.999Z');
  assert.equal(page.enabled(),false);assert.equal(page.delay(),1);
  page.advance('2026-12-22T23:00:00Z');assert.equal(page.enabled(),true);
  page.advance('2026-12-26T23:00:00Z');assert.equal(page.enabled(),false);
  assert.equal(page.delay(),undefined);
});
test('Christmas theme rechecks dates when an iPhone returns to the foreground',()=>{
  for(const event of ['pageshow','focus','visibilitychange']) {
    const page=browser('2026-12-26T22:59:59Z');assert.equal(page.enabled(),true);
    page.advance('2026-12-27T06:00:00Z',event);assert.equal(page.enabled(),false);
    assert.equal(page.delay(),undefined);
  }
});
test('new sessions outside the 2026 holiday use regular theme',()=>{
  for(const day of ['2026-12-22T12:00:00Z','2026-12-26T23:00:00Z','2027-12-24T12:00:00Z'])
    assert.equal(browser(day).enabled(),false);
  assert.equal(browser('2026-12-26T22:59:59Z').enabled(),true);
});
