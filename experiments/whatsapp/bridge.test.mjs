import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { attach, createBridge } from './bridge.mjs'

const account = '1@s.whatsapp.net'
const alice = '2@lid'
const bob = '3@lid'
const room = '4@g.us'
const grant = (sender, chat, action = 'chat', target = chat) =>
  ({ account, sender, chat, action, target })
function event(chat, participant, text = '/oi hello', fromMe = false) {
  return { type: 'notify', messages: [{
    key: { remoteJid: chat, participant, fromMe, id: 'm1' },
    pushName: 'Owner', message: { conversation: text }
  }] }
}
function setup(rows) {
  const turns = [], sent = []
  const opts = { account, active: () => true, grants: () => rows,
    turn: ctx => { turns.push(ctx); return 'ok' },
    send: (...args) => sent.push(args) }
  return { turns, sent, opts, receive: createBridge(opts) }
}

test('direct grants never leak into groups, other senders or accounts', async () => {
  const { receive, turns } = setup([grant(alice, alice), { ...grant(bob, bob), account: alice }])
  await receive(event(room, alice))
  await receive(event(bob))
  await receive(event(alice, bob))
  await receive(event(alice, undefined, 'echo', true))
  await receive({ ...event(alice), type: 'append' })
  assert.equal(turns.length, 0)
})
test('group requires explicit command and participant, separate sessions, reply stays in room', async () => {
  const { receive, turns, sent } = setup([grant(alice, room), grant(bob, room),
    grant(alice, room, 'reply', alice), grant(bob, room, 'reply')])
  await receive(event(room))
  await receive(event(room, bob, 'ambient'))
  await receive(event(room, alice))
  await receive(event(room, bob))
  await receive(event(room, bob))
  assert.equal(turns.length, 2)
  assert.notEqual(turns[0].session, turns[1].session)
  assert.deepEqual(sent, [[room, { text: 'OI · ok' }]])
})
test('tool and target must match, revocation during turn stops tool and reply', async () => {
  const rows = [grant(alice, alice), grant(alice, alice, 'reply'),
    grant(alice, alice, 'tool:status', 'spark')]
  const { opts, sent } = setup(rows)
  let calls = 0
  await createBridge({ ...opts, turn: ({ canUse }) => {
    calls++
    assert.ok(canUse('status', 'spark'))
    assert.ok(!canUse('exec', 'spark'))
    assert.ok(!canUse('status', 'desktop'))
    rows.length = 0
    assert.ok(!canUse('status', 'spark'))
    return 'private'
  } })(event(alice))
  assert.equal(calls, 1)
  assert.equal(sent.length, 0)
})
test('self-chat ignores ordinary notes and echoes', async () => {
  const { receive, turns } = setup([grant(account, account)])
  for (const text of ['my notes', 'OI · /oi hello', '/oi hello']) {
    await receive(event(account, undefined, text, true))
  }
  assert.deepEqual(turns.map(t => t.input), ['hello'])
})
test('QR clears on open, credentials save, wrong linked account detaches', async () => {
  const ev = new EventEmitter()
  const qr = [], errors = []
  let saves = 0
  const { opts, turns } = setup([grant(alice, alice)])
  const socket = { ev, user: { id: '1:8@s.whatsapp.net' } }
  attach(socket, { ...opts, showQR: value => qr.push(value),
    saveCreds: () => saves++, onError: e => errors.push(e) })
  ev.emit('connection.update', { qr: 'synthetic' })
  ev.emit('messages.upsert', event(alice))
  assert.equal(turns.length, 0)
  ev.emit('creds.update', {})
  ev.emit('connection.update', { connection: 'open' })
  ev.emit('messages.upsert', event(alice))
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(qr, ['synthetic', null])
  assert.equal(saves, 1)
  assert.equal(turns.length, 1)
  socket.user.id = bob
  ev.emit('connection.update', { connection: 'open' })
  assert.equal(errors.length, 1)
  assert.equal(ev.listenerCount('messages.upsert'), 0)
})
