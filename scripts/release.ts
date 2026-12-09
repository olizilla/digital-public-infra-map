// Cut a data release (D45, D66): `npm run release -- 2026-12-09`. It does by hand-free steps what
// changesets/next/README.md describes, on a branch, for a release pull request:
// - moves every pending changeset, changesets/next/<resource>/<id>.toml, into changesets/<release>/<resource>/
//   (released changesets are never edited again; next/README.md stays);
// - builds it, `npm run data:build -- --release <release>`, which writes public/data/<release>/, the
//   redirects and the /data/latest/ headers, and reports/data-build-<release>.md;
// - points the site at the release: the date in src/ReleaseFiles.ts (`release` and its JSON paths) and
//   the version and date-released in CITATION.cff (after the build, which reads ReleaseFiles.ts);
// - then checks it, `npm run data:check`, which rebuilds the release the site now points at and compares.
// It commits nothing: review `git status`, then commit and open the pull request.
//
// Run it again with the same date to re-cut a release that isn't merged yet, after more proposals were
// accepted (merge main into the release branch first): it moves the newly pending changesets into the same
// folder and rebuilds. It refuses on main, with uncommitted changes, with nothing pending to release, or
// with a date that isn't after the current release.
//
// usage: npm run release -- YYYY-MM-DD
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

const root = path.resolve(import.meta.dirname, '..')
const PENDING = path.join(root, 'changesets', 'next')
const RELEASE_FILES = path.join(root, 'src', 'ReleaseFiles.ts')
const CITATION = path.join(root, 'CITATION.cff')

const fail = (message: string): never => { console.error(`release: ${message}`); process.exit(1) }
const git = (...args: string[]) => {
  const ran = spawnSync('git', args, { cwd: root, encoding: 'utf8' })
  if (ran.status !== 0) fail(`git ${args.join(' ')} failed: ${ran.stderr.trim()}`)
  return ran.stdout.trim()
}
const run = (label: string, args: string[]) => {
  console.log(`\n$ ${label}`)
  return spawnSync(process.execPath, args, { cwd: root, stdio: 'inherit' }).status
}

/** A real date, YYYY-MM-DD */
const isDate = (text: string) => { const date = new Date(`${text}T00:00:00Z`); return /^\d{4}-\d{2}-\d{2}$/.test(text) && !isNaN(+date) && date.toISOString().startsWith(text) }

/** The pending changesets, as paths relative to changesets/next/: <resource>/<id>.toml */
const pending = () => fs.existsSync(PENDING)
  ? fs.readdirSync(PENDING, { withFileTypes: true }).filter(entry => entry.isDirectory())
    .flatMap(dir => fs.readdirSync(path.join(PENDING, dir.name)).filter(name => name.endsWith('.toml')).map(name => `${dir.name}/${name}`)).sort()
  : []

const release = process.argv.slice(2).find(arg => !arg.startsWith('-'))
if (!release || !isDate(release)) fail('usage: npm run release -- YYYY-MM-DD (the release\'s date, a real date)')

const current = /export const release = '(\d{4}-\d{2}-\d{2})'/.exec(fs.readFileSync(RELEASE_FILES, 'utf8'))?.[1] ?? fail(`can't find \`export const release = '…'\` in ${path.relative(root, RELEASE_FILES)}`)
// cutting it again: the site already points at it, and its folder exists
const recut = current === release
if (!recut && release <= current) fail(`${release} isn't after the current release, ${current}.`)

const branch = git('rev-parse', '--abbrev-ref', 'HEAD')
if (branch === 'main' || branch === 'HEAD') fail(`cut a release on a branch for its pull request, not on ${branch}: git switch -c release-${release}`)
if (git('status', '--porcelain', '--untracked-files=normal')) fail('there are uncommitted changes: commit or stash them first, so the release is a change of its own.')

const toMove = pending()
if (!toMove.length && !recut) fail('nothing is pending in changesets/next/: accept a proposal first (close its issue as completed), and merge main into this branch.')

// 1. the pending changesets join the release's folder
for (const file of toMove) {
  const to = path.join('changesets', release, file)
  if (fs.existsSync(path.join(root, to))) fail(`${to} already exists`)
  fs.mkdirSync(path.dirname(path.join(root, to)), { recursive: true })
  git('mv', path.join('changesets', 'next', file), to)
}
console.log(toMove.length ? `Moved ${toMove.length} changeset${toMove.length === 1 ? '' : 's'} into changesets/${release}/:\n${toMove.map(file => `  ${file}`).join('\n')}` : 'Nothing new was pending: rebuilding the release as it is.')

// 2. build it, from the current release and the changesets: the build reads src/ReleaseFiles.ts, so the site
// still points at the current release while it runs
const build = run(`npm run data:build -- --release ${release}`, ['scripts/data-build.ts', '--release', release])
if (build !== 0) fail(`the build found something that blocks the release: see reports/data-build-${release}.md, fix it, and run this again.`)
// 3. then the site and the citation point at the release, and it is checked as CI does
if (!recut) {
  const source = fs.readFileSync(RELEASE_FILES, 'utf8')
  const paths = source.match(new RegExp(`public/data/${current}/`, 'g'))?.length ?? 0
  if (paths !== 4) fail(`expected 4 paths to public/data/${current}/ in src/ReleaseFiles.ts, found ${paths}: update it by hand`)
  fs.writeFileSync(RELEASE_FILES, source
    .replaceAll(`public/data/${current}/${current}-`, `public/data/${release}/${release}-`)
    .replaceAll(`public/data/${current}/`, `public/data/${release}/`)
    .replace(`export const release = '${current}'`, `export const release = '${release}'`))
  const cff = fs.readFileSync(CITATION, 'utf8')
  const versions = cff.match(new RegExp(`^\\s*(version|date-released): "${current}"$`, 'gm'))?.length ?? 0
  if (versions !== 4) fail(`expected version and date-released, twice each, as "${current}" in CITATION.cff, found ${versions}: update it by hand`)
  fs.writeFileSync(CITATION, cff.replace(new RegExp(`^(\\s*(?:version|date-released): )"${current}"$`, 'gm'), `$1"${release}"`))
  console.log(`Pointed src/ReleaseFiles.ts and CITATION.cff at ${release} (was ${current}).`)
}

const check = run('npm run data:check', ['scripts/data-build.ts', '--check'])
if (check !== 0) fail('the release was built, but data:check failed: see above.')

// what changed for the DPI test, from the build's report
const report = path.join(root, 'reports', `data-build-${release}.md`)
const section = fs.existsSync(report) ? /## DPI status changes[\s\S]*?(?=\n## |$)/.exec(fs.readFileSync(report, 'utf8'))?.[0] : undefined
console.log(`\nThe ${release} release is built.${section ? `\n\n${section.trim()}` : ''}

Next: review \`git status\`, run \`npm run test:site && npx astro build\`, then commit
("release: ${release}") and open the pull request. The full report is reports/data-build-${release}.md.`)
