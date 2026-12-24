import test from 'node:test'
import assert from 'node:assert/strict'
import { collect, digest } from './community.mjs'

const now = Date.parse('2026-12-24T12:00Z')
const row = {number: 1, title: '[Field report] UNTRUSTED', body: 'SECRET',
  user: {login:'PRIVATE'}, comments: 0, created_at: '2026-12-22T12:00Z'}
const ok = rows => ({ok:true, json:async () => rows})

test('prioritizes zero-comment issues at 48h, separates PRs and omits text', async () => {
  const result = digest(await collect(async () => ok([row, {...row, number:2, pull_request:{}},
    {...row, number:3, title:'x', created_at:'2026-12-24T00:00Z'}])), now)
  assert.deepEqual([result.openIssues,result.openPullRequests,result.openFieldReports,result.issuesWithoutCommentsAfter48h],[2,1,1,1])
  assert.match(result.review[0].url, /issues\/1$/)
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE|SECRET|UNTRUSTED/)
})
test('paginates, deduplicates and limits work', async () => {
  let n = 0
  const rows = await collect(async () => ok(++n === 1 ? Array.from({length:100},(_,i)=>({...row,number:i+1})) : [row]))
  assert.equal(rows.length,100)
  assert.equal(digest(rows,now).review.length,3)
})
test('empty queue is distinct from failure', async () => {
  assert.deepEqual(digest([],now).review,[])
  await assert.rejects(collect(async () => ({ok:false,status:403})))
  await assert.rejects(collect(async () => ok([{}])))
})
