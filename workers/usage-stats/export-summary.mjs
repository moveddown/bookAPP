import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const cells = (segment, condition) => `
  SELECT '${segment}' AS segment, r.kind AS kind,
    CASE r.kind WHEN 'weekly' THEN json_extract(r.fields, '$.week') ELSE 'retained' END AS period,
    f.key AS field,
    CASE WHEN f.type IN ('true', 'false') THEN f.type ELSE f.value END AS value,
    count(*) / 10 * 10 AS reports_at_least
  FROM reports r, json_each(r.fields) f
  WHERE ${condition}
  GROUP BY 1, 2, 3, 4, 5
  HAVING count(*) >= 10`

const oneLine = sql => sql.replace(/\s+/g, ' ').trim()

export const SUMMARY_SQL = oneLine(`${cells('all', '1')}
  UNION ALL ${cells('ten_plus_chapters', "json_extract(r.fields, '$.longestWorkChapters') NOT IN ('0', '1-9')")}
  ORDER BY 1, 2, 3, 4, 5`)
export const OLDEST_WEEK_SQL = 'SELECT min(received_week) AS oldest_received_week FROM reports'

const COLUMNS = ['segment', 'kind', 'period', 'field', 'value', 'reports_at_least']

export const toCsv = rows => [COLUMNS, ...rows.map(row => COLUMNS.map(column => row[column]))]
  .map(line => line.join(',')).join('\n') + '\n'

function runWrangler(sql) {
  const result = spawnSync(
    `npx --yes wrangler@4.169.1 d1 execute DB --remote --json --command "${sql}"`,
    {
      cwd: path.dirname(fileURLToPath(import.meta.url)),
      shell: true,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['inherit', 'pipe', 'inherit'],
    },
  )
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`wrangler 退出码 ${result.status}\n${result.stdout}`)
  return JSON.parse(result.stdout)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [summary, oldest] = runWrangler(`${SUMMARY_SQL}; ${OLDEST_WEEK_SQL}`)
  process.stdout.write(toCsv(summary.results))
  process.stderr.write(`最早一份的收到周：${oldest.results[0].oldest_received_week ?? '没有报告'}\n`)
}
