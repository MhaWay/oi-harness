// Experimental. Host supplies a trusted local policy and an isolated turn handler.
const person = id => typeof id === 'string' && /^[0-9]+@(s\.whatsapp\.net|lid)$/.test(id)
const group = id => typeof id === 'string' && /^[0-9]+(?:-[0-9]+)?@g\.us$/.test(id)

export function createBridge({ account, grants, turn, send, active, limit = 2048 }) {
  if (!person(account)) throw new Error('Invalid linked account')
  const seen = new Set()

  return async function receive(event) {
    if (event?.type !== 'notify' || !Array.isArray(event.messages)) return
    for (const msg of event.messages) {
      const key = msg?.key
      const chat = key?.remoteJid
      if (!person(chat) && !group(chat)) continue
      const self = chat === account
      if (key.fromMe !== self) continue
      if (!group(chat) && key.participant != null && key.participant !== chat) continue
      const sender = group(chat) ? key.participant : chat
      if (!person(sender) || (group(chat) && sender === account)) continue
      const text = msg.message?.conversation ?? msg.message?.extendedTextMessage?.text
      if (typeof text !== 'string' || !text.trim() || typeof key.id !== 'string' || !key.id) continue
      // Only explicit commands in self chat and groups. Never reflect a reply as a command.
      const prefix = '/oi '
      if ((self || group(chat)) && !text.startsWith(prefix)) continue
      const input = text.startsWith(prefix) ? text.slice(prefix.length).trim() : text
      if (!input) continue
      const session = JSON.stringify(['whatsapp', account, chat, sender])
      const id = JSON.stringify([session, key.id])
      if (seen.has(id)) continue
      let open = true
      function allows(action, target) {
        if (!open || !active() || typeof target !== 'string' || !target) return false
        const rows = grants()
        return Array.isArray(rows) && rows.some(r =>
          r?.account === account && r.sender === sender && r.chat === chat &&
          r.action === action && r.target === target)
      }
      if (!allows('chat', chat)) continue
      seen.add(id)
      if (seen.size > limit) seen.delete(seen.values().next().value)
      try {
        const reply = await turn(Object.freeze({
          session, account, chat, sender, input,
          canUse: (tool, resource) => typeof tool === 'string' && !!tool &&
            allows('chat', chat) && allows('tool:' + tool, resource)
        }))
        if (typeof reply === 'string' && reply.trim() &&
            allows('chat', chat) && allows('reply', chat)) {
          await send(chat, { text: 'OI · ' + reply })
        }
      } finally {
        open = false
      }
    }
  }
}

// auth is a Baileys authentication state owned by the host. Never log QR or credentials.
export function attach(socket, { account, grants, turn, showQR, saveCreds, onError }) {
  const events = socket.ev
  let ready = false
  let stopped = false
  function active() {
    const linked = socket.user?.id?.replace(/:\d+@/, '@')
    return !stopped && ready && linked === account
  }
  const receive = createBridge({ account, grants, turn, active,
    send: (chat, body) => socket.sendMessage(chat, body) })
  function stop() {
    if (stopped) return
    stopped = true
    for (const [name, handler] of Object.entries(handlers)) events.off(name, handler)
    showQR(null)
  }
  function fail() {
    stop()
    onError('whatsapp_bridge_stopped')
  }
  const handlers = {
    'connection.update': update => {
      if (update.connection === 'close') return stop()
      if (update.qr) {
        ready = false
        showQR(update.qr)
      }
      if (update.connection === 'open') {
        ready = true
        if (!active()) return fail()
        showQR(null)
      }
    },
    'creds.update': () => Promise.resolve().then(saveCreds).catch(fail),
    'messages.upsert': event => {
      if (active()) return receive(event).catch(fail)
    }
  }
  for (const [name, handler] of Object.entries(handlers)) events.on(name, handler)
  return stop
}

export async function connect({ auth, logger, ...options }) {
  const { default: makeSocket } = await import('@whiskeysockets/baileys')
  const socket = makeSocket({ auth, logger, syncFullHistory: false, markOnlineOnConnect: false })
  const detach = attach(socket, options)
  return { socket, detach }
}
