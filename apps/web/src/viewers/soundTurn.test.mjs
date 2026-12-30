import assert from 'node:assert/strict'
import test from 'node:test'
import { soundLevel, soundThreshold, soundTrigger } from './soundTurn.ts'

test('sound meter and threshold use the same logarithmic scale', () => {
  assert.equal(soundLevel(new Float32Array(64)), 0)
  assert.equal(soundLevel(new Float32Array([1, -1])), 100)
  assert.equal(Math.round(soundLevel(new Float32Array([10 ** (-36 / 20)]))), 50)
  assert.equal(soundThreshold(35), 35)
  for (const invalid of [0, 100, NaN, '40', null]) assert.equal(soundThreshold(invalid), 50)
})

test('one sound per turn, with quiet rearming, hysteresis and a cooldown', () => {
  const fire = soundTrigger(50)
  assert(!fire(80, 0))
  assert(!fire(0, 10))
  assert(!fire(4, 300))
  assert(!fire(49, 320))
  assert(fire(50, 330))
  assert(!fire(3, 400))
  assert(!fire(3, 700))
  assert(!fire(70, 800))
  assert(!fire(70, 2100))
  assert(!fire(46, 2500))
  assert(!fire(46, 2900))
  assert(!fire(55, 3000))
  assert(!fire(0, 3200))
  assert(!fire(0, 3500))
  assert(fire(78, 3525))
})
