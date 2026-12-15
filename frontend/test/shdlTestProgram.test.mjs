import test from 'node:test'
import assert from 'node:assert/strict'
import { compileTest, stepProgram } from '../src/lib/shdl/testProgram.js'

test('repeat executes once before testing and retries until maxOK changes', () => {
   const program = compileTest(['repeat', 'set cal 1', 'set clk 1', 'until maxOK 1'])
   const values = [false, false, false]
   const step = line => stepProgram(program, line, { __cal: 0, __clk: 1, __maxOK: 2 }, values)
   let line = 0
   for (const expected of [1, 2, 3, 1, 2, 3]) {
      line = step(line).next
      assert.equal(line, expected)
   }
   assert.deepEqual(values, [true, true, false])
   values[2] = true
   assert.equal(step(line).next, program.length)
})

test('nested loops branch independently and resume at the following check', () => {
   const program = compileTest(['repeat // outer', '  repeat', '  // body', '  until bus[1..0] 10 // inner', 'until done 1', 'check done 1'])
   const values = [true, true, false]
   const step = line => stepProgram(program, line, { '__bus[1]': 0, '__bus[0]': 1, __done: 2 }, values)
   assert.equal(step(3).next, 2)
   values[1] = false
   assert.equal(step(3).next, 4)
   assert.equal(step(4).next, 1)
   assert.equal(step(5).error, 'Attendu done = 1')
   values[2] = true
   assert.equal(step(4).next, 5)
   assert.equal(step(5).next, 6)
})

test('invalid loops fail instead of retrying', () => {
   for (const lines of [['repeat'], ['until x 1'], ['repeat', 'until unknown 1'], ['repeat', 'until x 11'], ['repeat', 'until']]) {
      const program = compileTest(lines)
      assert.ok(program.some((_, line) => stepProgram(program, line, { __x: 0 }, [false]).error))
   }
})
