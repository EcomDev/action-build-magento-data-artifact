import { DockerCompose } from './docker'
import { join } from 'node:path'
import dumpDatabase from './database'
import { mkdirP, rmRF } from '@actions/io'
import { prepareForExport } from './opensearch'
import { exec } from '@actions/exec'
import { readdir } from 'node:fs/promises'
import { ArtifactClient, UploadArtifactResponse } from '@actions/artifact'
import { info, setFailed, setOutput } from '@actions/core'

export function reportUploadedArtifact(name: string, artifact: UploadArtifactResponse): void {
    if (artifact.id) {
        setOutput('artifact-id', artifact.id)
        setOutput('artifact-digest', artifact.digest)
        info(
            `Uploaded artifact ${name} with ID ${artifact.id} and total size ${(artifact.size ?? 0) / (1024 * 1024)} MB`,
        )
    } else {
        setFailed(`Failed to upload artifact ${name}`)
    }
}

export class Artifact {
    public readonly outputDirectory: string

    constructor(private readonly docker: DockerCompose) {
        this.outputDirectory = join(this.docker.path, 'artifact-output')
    }

    async exportDatabase() {
        await this.createOutputDirectory()
        await dumpDatabase(this.docker, join(this.outputDirectory, 'db.sql.gz'))
    }

    async exportOpenSearch(indexPrefix?: string) {
        await this.createOutputDirectory()
        if (this.docker.config.opensearchVersion) {
            const exported = await prepareForExport(this.docker, indexPrefix ?? 'magento2', this.outputDirectory)
            if (!exported) {
                throw new Error('Failed to export OpenSearch data')
            }
        }
    }

    async exportMedia() {
        await this.createOutputDirectory()
        const mediaPath = join(this.outputDirectory, 'media')
        await this.docker.copyFrom('magento', '/var/www/html/pub/media', mediaPath)
        const result = await exec('tar', ['-czf', './media.tgz', './media'], {
            cwd: this.outputDirectory,
        })

        if (result !== 0) {
            throw new Error('Failed to compress media files')
        }

        await rmRF(mediaPath)
    }

    private async createOutputDirectory() {
        await mkdirP(this.outputDirectory)
    }

    async artifactFiles(): Promise<string[]> {
        const files = await readdir(this.outputDirectory)
        return files
            .filter((file) => file.endsWith('.tgz') || file.endsWith('.gz'))
            .map((file) => join(this.outputDirectory, file))
    }

    async upload(name: string, artifactClient: ArtifactClient): Promise<UploadArtifactResponse> {
        const files = await this.artifactFiles()
        if (files.length === 0) {
            throw new Error(`No artifact files found in ${this.outputDirectory}`)
        }

        return await artifactClient.uploadArtifact(name, files, this.outputDirectory, {
            compressionLevel: 0,
        })
    }
}
