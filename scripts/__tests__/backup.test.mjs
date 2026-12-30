import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { after, beforeEach, describe, it } from 'node:test'

const REPOSITORY = resolve(import.meta.dirname, '../..')
const BACKUP = join(REPOSITORY, 'deploy/backup/backup.sh')
const RUNBOOK = readFileSync(join(REPOSITORY, 'deploy/RUNBOOK.md'), 'utf8')
const COMPLETE = `${'row\n'.repeat(500)}end of dump\n`
const CUT_SHORT = 'row\n'.repeat(500)

const COMPOSE = `#!/bin/sh
last=
for argument in "$@"; do last="$argument"; done
case "$*" in
  *'pg_dump '*)
    echo "$*" >> "$DRILL/calls"
    cat "$DRILL/dump"
    exit "$(cat "$DRILL/pg_dump_status")"
    ;;
  *'pg_restore '*) tail -n 1 | grep -qx 'end of dump' ;;
  *createbuckets*) exit "$(cat "$DRILL/mirror_status")" ;;
  *) POSTGRES_USER=owner POSTGRES_DB=tests sh -c "$last" ;;
esac
`

const CLOCK = `#!/bin/sh
hour=$(($(cat "$DRILL/hour") + 1))
echo "$hour" > "$DRILL/hour"
echo "20260104T\${hour}0000Z"
`

const root = mkdtempSync(join(tmpdir(), 'flakemetry-backup-'))
const destination = join(root, 'backups')

const dumps = () => readdirSync(destination).sort()

const stub = (name, value, mode = 0o644) => writeFileSync(join(root, name), String(value), { mode })

const backup = (env = {}) => {
  const { status, stderr } = spawnSync('sh', [BACKUP, destination], {
    encoding: 'utf8',
    env: {
      PATH: `${join(root, 'bin')}:${process.env.PATH}`,
      DRILL: root,
      FLAKEMETRY_COMPOSE: `sh ${join(root, 'compose.sh')}`,
      ...env,
    },
  })
  return { status, stderr }
}

const earlier = ['20260101T000000Z', '20260102T000000Z', '20260103T000000Z'].map(
  (stamp) => `flakemetry-${stamp}.dump`,
)

describe('deploy/backup/backup.sh', () => {
  beforeEach(() => {
    rmSync(destination, { recursive: true, force: true })
    mkdirSync(destination)
    for (const name of earlier) writeFileSync(join(destination, name), COMPLETE)
    mkdirSync(join(root, 'bin'), { recursive: true })
    stub('bin/date', CLOCK, 0o755)
    stub('hour', 10)
    stub('compose.sh', COMPOSE)
    stub('calls', '')
    stub('dump', COMPLETE)
    stub('pg_dump_status', 0)
    stub('mirror_status', 0)
  })

  after(() => rmSync(root, { recursive: true, force: true }))

  it('keeps nothing of a dump that failed half way', () => {
    stub('dump', CUT_SHORT)
    stub('pg_dump_status', 1)

    const { status, stderr } = backup({ FLAKEMETRY_BACKUP_KEEP: '3' })

    assert.equal(status, 1)
    assert.match(stderr, /pg_dump did not finish/)
    assert.deepEqual(dumps(), earlier)
  })

  it('keeps nothing of a dump that pg_restore cannot read to its end', () => {
    stub('dump', CUT_SHORT)

    const { status, stderr } = backup({ FLAKEMETRY_BACKUP_KEEP: '3' })

    assert.equal(status, 1)
    assert.match(stderr, /cannot read the dump to its end/)
    assert.deepEqual(dumps(), earlier)
  })

  it('pushes out one good dump after two failures and one success', () => {
    stub('dump', CUT_SHORT)
    stub('pg_dump_status', 1)
    backup({ FLAKEMETRY_BACKUP_KEEP: '3' })
    backup({ FLAKEMETRY_BACKUP_KEEP: '3' })
    stub('dump', COMPLETE)
    stub('pg_dump_status', 0)

    assert.equal(backup({ FLAKEMETRY_BACKUP_KEEP: '3' }).status, 0)

    const kept = dumps()
    assert.equal(kept.length, 3)
    assert.deepEqual(kept.slice(0, 2), earlier.slice(1))
    for (const name of kept) assert.equal(readFileSync(join(destination, name), 'utf8'), COMPLETE)
  })

  it('never removes the dump it just took, whatever the clock said before', () => {
    const fromTheFuture = 'flakemetry-29990101T000000Z.dump'
    writeFileSync(join(destination, fromTheFuture), COMPLETE)

    assert.equal(backup({ FLAKEMETRY_BACKUP_KEEP: '1' }).status, 0)

    const kept = dumps()
    assert.equal(kept.length, 1)
    assert.notEqual(kept[0], fromTheFuture)
  })

  it('refuses a number of dumps to keep that would leave none', () => {
    for (const keep of ['0', 'all', '-1']) {
      assert.equal(backup({ FLAKEMETRY_BACKUP_KEEP: keep }).status, 1)
      assert.deepEqual(dumps(), earlier)
    }
  })

  it('leaves a dump that a person named alone', () => {
    const named = 'flakemetry-before-upgrade.dump'
    writeFileSync(join(destination, named), COMPLETE)

    assert.equal(backup({ FLAKEMETRY_BACKUP_KEEP: '1' }).status, 0)

    const kept = dumps()
    assert.equal(kept.length, 2)
    assert.ok(kept.includes(named))
  })

  it('rotates the dumps when the artifacts cannot be mirrored', () => {
    stub('mirror_status', 1)

    const { status } = backup({
      FLAKEMETRY_BACKUP_KEEP: '2',
      FLAKEMETRY_BACKUP_MIRROR: join(root, 'artifacts'),
    })

    assert.equal(status, 1)
    assert.equal(dumps().length, 2)
  })

  it('lets only the account that runs it read the dump and the mirror', () => {
    const mode = (path) => (statSync(path).mode & 0o777).toString(8)
    const mirror = join(root, 'private-mirror')
    rmSync(destination, { recursive: true })
    const umask = process.umask(0o022)
    const { status } = backup({ FLAKEMETRY_BACKUP_MIRROR: mirror })
    process.umask(umask)

    assert.equal(status, 0)
    const [dump] = dumps()
    assert.equal(mode(join(destination, dump)), '600')
    assert.equal(mode(destination), '700')
    assert.equal(mode(mirror), '700')
  })

  it('dumps the database the stack was set up with', () => {
    assert.equal(backup().status, 0)
    assert.match(readFileSync(join(root, 'calls'), 'utf8'), /pg_dump -U owner -d tests /)
  })

  it('backs up the deploy/compose stack from the timer in the runbook', () => {
    stub('bin/docker', COMPOSE, 0o755)
    const timers = RUNBOOK.match(/^0 \* \* \* \* .*backup\.sh.*$/gm)
    assert.equal(timers?.length, 1)
    const command = timers[0]
      .replace('0 * * * * ', '')
      .replace('/opt/flakemetry', '"$REPOSITORY"')
      .replace('/var/backups/flakemetry', '"$DESTINATION"')

    const { status } = spawnSync('/bin/sh', ['-c', command], {
      env: {
        PATH: `${join(root, 'bin')}:/usr/bin:/bin`,
        DRILL: root,
        REPOSITORY,
        DESTINATION: destination,
      },
    })

    assert.equal(status, 0)
    assert.equal(dumps().length, earlier.length + 1)
    const [stack] = readFileSync(join(root, 'calls'), 'utf8').split(' exec ')
    const [, documented] = RUNBOOK.match(/^export FLAKEMETRY_COMPOSE="docker (.*)"$/m)
    assert.equal(stack, documented)
    assert.match(stack, /-f deploy\/compose\/docker-compose\.yml/)
  })
})
