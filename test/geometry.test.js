'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { resizedSize, imageToScreen, roundHalfEven } = require('../src/mac/geometry');

test('known sizes from the vision documentation', () => {
  assert.deepEqual(resizedSize(1920, 1080), { width: 1456, height: 819 });
  assert.deepEqual(resizedSize(1075, 1520), { width: 924, height: 1307 });
});

test('small images are left alone', () => {
  assert.deepEqual(resizedSize(1024, 640), { width: 1024, height: 640 });
});

test('Retina MacBook screenshots fit the limits', () => {
  for (const [w, h] of [[2880, 1800], [3024, 1964], [3456, 2234], [5120, 2880]]) {
    const r = resizedSize(w, h);
    assert.ok(Math.ceil(r.width / 28) * Math.ceil(r.height / 28) <= 1568, `${w}x${h}`);
    assert.ok(r.width <= 1568 && r.height <= 1568);
    assert.ok(Math.abs(r.width / r.height - w / h) < 0.01);
  }
});

test('points map back to screen points', () => {
  const image = { width: 1456, height: 819 };
  const screen = { width: 1440, height: 810 };
  assert.deepEqual(imageToScreen(0, 0, image, screen), { x: 0, y: 0 });
  assert.deepEqual(imageToScreen(728, 409, image, screen), { x: 720, y: 405 });
  // out of range points are clamped to the edge
  assert.deepEqual(imageToScreen(5000, -20, image, screen), { x: 1439, y: 0 });
});

test('round half to even matches Python', () => {
  assert.equal(roundHalfEven(2.5), 2);
  assert.equal(roundHalfEven(3.5), 4);
  assert.equal(roundHalfEven(2.4), 2);
});
