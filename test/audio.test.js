import test from 'node:test';
import assert from 'node:assert/strict';
import { TableAudio } from '../web/audio.js';

test('music and sound effects route through independent controls', t => {
  const context = { state: 'running', currentTime: 1 };
  const timers = new Set();
  const levels = { music: 0, effects: 0 };
  const notes = [];
  const oldDocument = globalThis.document;
  const oldWindow = globalThis.window;
  globalThis.document = { hidden: false, addEventListener() {} };
  globalThis.window = {
    setInterval(callback) { timers.add(callback); return callback; },
    clearInterval(callback) { timers.delete(callback); }
  };
  t.after(() => {
    globalThis.document = oldDocument;
    globalThis.window = oldWindow;
  });

  const audio = new TableAudio({ music: true, sound: false });
  audio.context = context;
  audio.musicBus = { gain: { setTargetAtTime: value => { levels.music = value; } } };
  audio.effectsBus = { gain: { setTargetAtTime: value => { levels.effects = value; } } };
  audio.tone = (bus, start) => notes.push({ bus, start });
  audio.brush = (bus, start) => notes.push({ bus, start });

  audio.updatePlayback();
  assert.ok(levels.music > 0);
  assert.equal(levels.effects, 0);
  assert.equal(timers.size, 1);
  assert.ok(notes.length > 0);
  const intro = notes.length;
  audio.play('click');
  assert.equal(notes.length, intro);

  audio.configure({ music: false, sound: true });
  assert.equal(levels.music, 0);
  assert.ok(levels.effects > 0);
  assert.equal(timers.size, 0);
  audio.play('chips');
  assert.equal(notes.length - intro, 6);
  assert.ok(notes.slice(intro).every(note => note.bus === audio.effectsBus));

  audio.visible = false;
  audio.updatePlayback();
  assert.equal(levels.effects, 0);
  audio.play('deal');
  assert.equal(notes.length - intro, 6);
});
