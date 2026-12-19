'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const path = require('path');
const { keysToAppleScript, expandHome } = require('../src/mac/executor');

test('shortcuts become System Events commands', () => {
  assert.equal(keysToAppleScript('return'), 'tell application "System Events" to key code 36');
  assert.equal(keysToAppleScript('cmd+c'), 'tell application "System Events" to keystroke "c" using {command down}');
  assert.equal(
    keysToAppleScript('Cmd+Shift+4'),
    'tell application "System Events" to keystroke "4" using {command down, shift down}',
  );
  assert.equal(keysToAppleScript('ctrl+alt+left'), 'tell application "System Events" to key code 123 using {control down, option down}');
  assert.equal(keysToAppleScript('"'), 'tell application "System Events" to keystroke "\\""');
  assert.throws(() => keysToAppleScript('hyper+x'));
  assert.throws(() => keysToAppleScript('cmd+banana'));
});

test('paths starting with ~ resolve to the home folder', () => {
  assert.equal(expandHome('~'), os.homedir());
  assert.equal(expandHome('~/Desktop'), path.join(os.homedir(), 'Desktop'));
  assert.equal(expandHome('Documents'), path.join(os.homedir(), 'Documents'));
  assert.equal(expandHome('/tmp/x'), '/tmp/x');
});
