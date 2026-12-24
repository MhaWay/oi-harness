// Public metadata only. No credentials, subprocesses, writes or outbound posts.
import { pathToFileURL } from 'node:url'

const repo = 'MhaWay/oi-harness'
const api = 'https://api.github.com/repos/' + repo
const day = 86400000

export async function collect(request = fetch) {
  const unique = new Map()
  for (let page = 1; page <= 10; page++) {
    const res = await request(api + '/issues?state=open&sort=created&direction=asc&per_page=100&page=' + page,
      { redirect: 'error', signal: AbortSignal.timeout(15000) })
    if (!res.ok) throw Error('GitHub HTTP ' + res.status)
    const rows = await res.json()
    if (!Array.isArray(rows)) throw Error('Unexpected GitHub response')
    for (const row of rows) {
      if (!Number.isSafeInteger(row?.number) || row.number < 1 ||
          !Number.isFinite(Date.parse(row.created_at)) ||
          !Number.isSafeInteger(row.comments) || row.comments < 0) throw Error('Invalid issue metadata')
      unique.set(row.number, {
        number: row.number, pr: !!row.pull_request, created: Date.parse(row.created_at),
        unanswered: row.comments === 0, field: /^\[field report\]/i.test(row.title || '')
      })
    }
    if (rows.length < 100) return [...unique.values()]
  }
  throw Error('Pagination limit reached. Review manually.')
}

export function digest(rows, now = Date.now()) {
  const issues = rows.filter(r => !r.pr)
  const prs = rows.filter(r => r.pr)
  const waiting = issues.filter(r => r.unanswered && now - r.created >= 2 * day)
  const reports = issues.filter(r => r.field)
  const queue = [...new Set([...waiting, ...prs, ...reports, ...issues])].slice(0, 3)
  return {
    dateUTC: new Date(now).toISOString().slice(0, 10),
    openIssues: issues.length, openPullRequests: prs.length,
    openFieldReports: reports.length, issuesWithoutCommentsAfter48h: waiting.length,
    review: queue.map(r => ({
      url: 'https://github.com/' + repo + (r.pr ? '/pull/' : '/issues/') + r.number,
      ageDays: Math.max(0, Math.floor((now - r.created) / day)),
      task: r.pr ? 'Check scope and tests before review' : 'Verify status and reproduce before drafting a reply'
    })),
    experiment: reports.length ? 'Reproduce one field report on a second setup' :
      'Try the documented first run on a clean profile and draft a request for independent reproduction'
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { console.log(JSON.stringify(digest(await collect()), null, 2)) }
  catch { console.error('Community data unavailable. No metrics generated.'); process.exitCode = 1 }
}
