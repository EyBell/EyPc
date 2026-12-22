'use strict'

// One synchronous reduction only. The three readers often inspect the same
// suffix at several limits. A hit requires the *actual* complete line at the
// same position from the end, never just equal file length or timestamp.
// No line, request or parsed object survives into another sample.
const usage = require('./resource-usage.cjs')
function createLineReader() {
  if (process.env?.EYPC_RESOURCE_PARSE === '0') return undefined
  const cache = []
  let hits = 0
  return {
    parse(line, fromEnd) {
      if (fromEnd > 8192) return JSON.parse(line)
      const prior = cache[fromEnd]
      if (prior && prior.line === line) {
        hits++
        return prior.value
      }
      const value = JSON.parse(line)
      cache[fromEnd] = { line, value }
      return value
    },
    finish() { if (hits) usage.count('sharedLines', hits) }
  }
}
function createRolloutLines() {
  return { reader: createLineReader }
}
module.exports = { createLineReader, createRolloutLines }
