import test from 'node:test'
import assert from 'node:assert/strict'
import { validateNewPassword, stretch } from '../public/password.js'

test('new passwords accept 8 through 32 Unicode code points with no composition rule', () => {
  for (const symbol of ['a', '陈', '𠮷']) {
    for (const n of [0, 7, 33]) {
      assert.throws(() => validateNewPassword(symbol.repeat(n)), /8～32/)
    }
    for (const n of [8, 12, 32]) {
      assert.doesNotThrow(() => validateNewPassword(symbol.repeat(n)))
    }
  }
})

test('the original derivation still works for older passwords longer than 32 characters', async () => {
  const {pbkdf2Sync} = await import('node:crypto')
  const oldPassword = 'x'.repeat(128)
  const expected = pbkdf2Sync(oldPassword,'qili:v1:test:owner',600000,32,'sha256').toString('hex')
  assert.equal(await stretch('owner',oldPassword,'test'),expected)
})
