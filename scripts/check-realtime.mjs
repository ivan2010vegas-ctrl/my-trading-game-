import { createClient } from '@supabase/supabase-js'
import fs from 'fs'

const env = fs.readFileSync(new URL('../.env.local', import.meta.url), 'utf8')
const get = (k) => (env.match(new RegExp('^' + k + '=(.*)$', 'm')) || [])[1]?.trim()
const url = get('NEXT_PUBLIC_SUPABASE_URL')
const key = get('NEXT_PUBLIC_SUPABASE_ANON_KEY')
const sb = createClient(url, key)

const NEEDED = [
  'territories', 'buildings', 'hex_resources', 'players',
  'map_tanks', 'map_terrain', 'event_log', 'chat_messages',
  'game_sessions', 'notifications', 'commodity_current_prices',
  'commodity_holdings', 'diplomacy',
]

console.log('Проверяю Realtime-подписки (параллельно, без гонки отписка/подписка)...\n')

const results = await Promise.all(NEEDED.map(async (t) => {
  const ch = sb.channel('probe-' + t + '-' + Math.random().toString(36).slice(2))
    .on('postgres_changes', { event: '*', schema: 'public', table: t }, () => {})

  const status = await new Promise((resolve) => {
    const timer = setTimeout(() => resolve('timeout'), 10000)
    ch.subscribe((s) => {
      if (s === 'SUBSCRIBED' || s === 'CHANNEL_ERROR' || s === 'TIMED_OUT') {
        clearTimeout(timer); resolve(s)
      }
    })
  })
  return { t, status, ch }
}))

for (const { t, status } of results) {
  console.log(`  ${status === 'SUBSCRIBED' ? '✅' : '❌'} ${t.padEnd(26)} ${status}`)
}

await Promise.all(results.map(r => sb.removeChannel(r.ch)))
process.exit(0)