import { DockerCompose } from './docker'
import { open, rm } from 'node:fs/promises'
import { finished } from 'node:stream/promises'
import zlib from 'node:zlib'

async function dumpDatabase(docker: DockerCompose, outputFile: string): Promise<void> {
    const outFile = await open(outputFile, 'w')
    const gzip = zlib.createGzip()
    const outStream = gzip.pipe(outFile.createWriteStream({ encoding: 'binary' }), {
        end: true,
    })

    gzip.on('error', (err) => outStream.destroy(err))
    const streamFinished = finished(outStream)
    streamFinished.catch(() => {})

    let succeeded = false
    try {
        await docker.exec('db', 'mariadb-dump', ['-u', 'magento', '-pmagento', 'magento'], {
            silent: true,
            listeners: {
                stdout: (chunk: Buffer) => {
                    gzip.write(chunk)
                },
                stderr: (chunk: Buffer) => {
                    process.stderr.write(chunk)
                },
            },
        })

        gzip.end()
        await streamFinished
        succeeded = true
    } catch (error) {
        gzip.destroy()
        outStream.destroy()
        throw error
    } finally {
        await outFile.close()
        if (!succeeded) {
            await rm(outputFile, { force: true })
        }
    }
}

export default dumpDatabase
