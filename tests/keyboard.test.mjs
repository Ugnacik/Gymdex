import assert from 'node:assert/strict';
import { test } from 'node:test';
import { followVisualViewport } from '../static/keyboard.mjs';

function page() {
  const events = {};
  const on = (name, handler) => { events[name] = handler; };
  const style = {};
  const frames = [];
  const timers = new Map();
  const viewport = { offsetTop: 0, height: 780, addEventListener: on };
  const window = {
    visualViewport: viewport, scrollY: 0,
    addEventListener: (name, fn) => { events['page-' + name] = fn; },
    requestAnimationFrame: fn => frames.push(fn),
    setTimeout(fn) { timers.set(fn, fn); return fn; },
    clearTimeout(id) { timers.delete(id); },
  };
  const root = {
    clientHeight: 780, get scrollHeight() { return 1600 + parseFloat(style['--keyboard-height']); },
    style: { setProperty(name, value) { style[name] = value; } },
    toggleAttribute(name, on) { this[name] = on; },
  };
  const document = { documentElement: root, addEventListener: on };
  const sheet = {
    scrollTop: 0, classList: { contains: () => false },
    getBoundingClientRect: () => ({ top: 20, bottom: 760 }),
    querySelector: () => ({ getBoundingClientRect: () => ({ bottom: 76 }) }),
  };
  function focus(top, container = sheet) {
    document.activeElement = { matches: () => true, closest: () => container,
      getBoundingClientRect: () => ({ top, bottom: top + 50 }) };
    events.focusin();
  }
  function resize(height, offsetTop = 0) {
    Object.assign(viewport, { height, offsetTop });
    events.resize();
  }
  function settle() {
    for (const fn of timers.values()) fn();
    timers.clear();
    frames.splice(0).forEach(fn => fn());
  }
  return { window, document, root, events, style, focus, sheet, resize, settle };
}

test('a closing keyboard keeps the sheet and filter stable through a tap', () => {
  const p = page();
  followVisualViewport(p);
  p.resize(400, 40);
  assert.deepEqual(p.style, { '--viewport-top': '40px', '--viewport-bottom': '340px', '--viewport-height': '400px', '--keyboard-height': '380px' });
  p.resize(500);
  p.events.pointerdown({});
  p.resize(780);
  p.events.scroll();
  p.settle();
  assert.equal(p.style['--viewport-height'], '400px');
  assert.equal(p.root['data-keyboard'], true);
  p.events.pointerup();
  p.settle();
  assert.equal(p.style['--viewport-height'], '780px');
  assert.equal(p.root['data-keyboard'], false);
  p.resize(700);
  assert.equal(p.style['--keyboard-height'], '0px');
});

test('a second field opening the keyboard cancels the pending close', () => {
  const p = page();
  followVisualViewport(p);
  p.resize(400);
  p.resize(780);
  p.focus(150);
  p.resize(400);
  p.settle();
  assert.equal(p.style['--viewport-height'], '400px');
  assert.equal(p.sheet.scrollTop, 0);
});

test('only reveal the current obscured field, within its own sheet', () => {
  const p = page();
  followVisualViewport(p);
  p.focus(610);
  p.resize(400);
  p.focus(180);
  p.settle();
  assert.equal(p.sheet.scrollTop, 0);
  p.focus(380);
  p.settle();
  assert.equal(p.sheet.scrollTop, 38);
  p.focus(45);
  p.settle();
  assert.equal(p.sheet.scrollTop, -1);
  p.focus(600, null);
  p.settle();
  assert.equal(p.sheet.scrollTop, -1);
});

test('closing at the bottom releases only padding that would not move a Set', () => {
  const p = page();
  followVisualViewport(p);
  p.resize(400);
  p.window.scrollY = 1000;
  p.resize(780);
  p.settle();
  assert.equal(p.style['--keyboard-height'], '180px');
  p.window.scrollY = 780;
  p.events['page-scroll']();
  assert.equal(p.style['--keyboard-height'], '0px');
});

test('without visualViewport nothing is changed', () => {
  const p = page();
  delete p.window.visualViewport;
  followVisualViewport(p);
  assert.deepEqual(p.style, {});
});
