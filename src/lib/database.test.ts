import dumpDatabase from './database'
import { beforeEach, expect, it, MockedObject, vi } from 'vitest'
import { DockerCompose } from './docker'
import { ExecOptions } from '@actions/exec'
import { gunzipSync } from 'node:zlib'
import { vol } from 'memfs'

vi.mock('node:fs')
vi.mock('node:fs/promises')

function dockerCompose(stdoutChunks: string[], stderrChunks: string[] = []): MockedObject<DockerCompose> {
    const mock = vi.mockObject(
        new DockerCompose(
            {
                phpVersion: '8.2',
                composerAuth: '{}',
                opensearchVersion: '2.2',
                mariaDbVersion: '10.11',
            },
            '',
        ),
    )

    mock.exec.mockImplementation(
        async (_container: string, _command: string, _args: string[], options?: ExecOptions): Promise<boolean> => {
            for (const chunk of stderrChunks) {
                options?.listeners?.stderr?.(Buffer.from(chunk))
            }
            for (const chunk of stdoutChunks) {
                options?.listeners?.stdout?.(Buffer.from(chunk))
            }
            return true
        },
    )

    return mock
}

beforeEach(() => {
    vol.reset()
    vol.mkdirSync('/output')
})

it('should pipe database dump into gzip silently', async () => {
    const compose = dockerCompose(['line1\nline2\n', 'line3\nline4\n'])

    await dumpDatabase(compose, '/output/db.sql.gz')

    expect(compose.exec).toHaveBeenCalledWith(
        'db',
        'mariadb-dump',
        ['-u', 'magento', '-pmagento', 'magento'],
        expect.objectContaining({ silent: true }),
    )
    expect(gunzipSync(vol.readFileSync('/output/db.sql.gz')).toString()).toBe('line1\nline2\nline3\nline4\n')
})

it('should not include stderr warnings in gzipped SQL dump', async () => {
    const stderrSpy = vi.spyOn(process.stderr, 'write').mockReturnValue(true)
    const compose = dockerCompose(['CREATE TABLE test (id INT);\n'], ['WARN[0000] the attribute version is obsolete\n'])

    await dumpDatabase(compose, '/output/db.sql.gz')

    expect(gunzipSync(vol.readFileSync('/output/db.sql.gz')).toString()).toBe('CREATE TABLE test (id INT);\n')
    expect(stderrSpy).toHaveBeenCalledWith(Buffer.from('WARN[0000] the attribute version is obsolete\n'))
    stderrSpy.mockRestore()
})

it('should remove partial dump file and rethrow when mariadb-dump fails', async () => {
    const compose = dockerCompose([])
    compose.exec.mockRejectedValueOnce(new Error('mariadb-dump failed'))

    await expect(dumpDatabase(compose, '/output/db.sql.gz')).rejects.toThrow('mariadb-dump failed')
    expect(vol.existsSync('/output/db.sql.gz')).toBe(false)
})
