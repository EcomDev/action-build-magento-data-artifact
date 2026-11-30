import { DockerCompose } from './docker'
import * as actionCache from '@actions/cache'
import { mkdirP, rmRF } from '@actions/io'
import { basename, join } from 'node:path'
import { info, warning } from '@actions/core'
import { createHash } from 'node:crypto'
import { readdir } from 'node:fs/promises'
import { errorMessage } from './utils'

function isCacheAvailable(): boolean {
    return !actionCache.isFeatureAvailable || actionCache.isFeatureAvailable()
}

async function safeRestoreCache(
    label: string,
    paths: string[],
    key: string,
    restoreKeys?: string[],
): Promise<string | undefined> {
    try {
        return restoreKeys
            ? await actionCache.restoreCache(paths, key, restoreKeys)
            : await actionCache.restoreCache(paths, key)
    } catch (error) {
        warning(`Failed to restore ${label}: ${errorMessage(error)}`)
        return undefined
    }
}

async function safeSaveCache(
    label: string,
    paths: string[],
    key: string,
    onSaved: (cacheId: number) => void,
): Promise<void> {
    try {
        onSaved(await actionCache.saveCache(paths, key))
    } catch (error) {
        warning(`Failed to save ${label}: ${errorMessage(error)}`)
    }
}

export class ComposerCache {
    private readonly cacheDir: string
    private readonly cacheKey: string
    private readonly cacheKeys: string[]

    constructor(
        private readonly docker: DockerCompose,
        input: any,
    ) {
        this.cacheDir = join(docker.path, 'composer-cache')
        this.cacheKey = `composer-cache-${this.docker.config.phpVersion}-${hashValue(input)}`
        this.cacheKeys = [`composer-cache-${this.docker.config.phpVersion}-`, 'composer-cache-']
    }

    private async composerCacheDir(): Promise<string | undefined> {
        const [dir] = await this.docker.execLines('magento', 'composer', [
            'config',
            '--absolute',
            '--global',
            'cache-dir',
        ])
        return dir
    }

    async load(): Promise<boolean> {
        if (!isCacheAvailable()) {
            return false
        }

        await mkdirP(this.cacheDir)
        const targetDir = await this.composerCacheDir()
        if (!targetDir) {
            return false
        }

        const cacheId = await safeRestoreCache(
            'composer cache',
            [join(this.cacheDir, '*')],
            this.cacheKey,
            this.cacheKeys,
        )
        if (!cacheId) {
            return false
        }

        await prepareDstCachedDir(this.docker, targetDir)
        await this.docker.copyTo('magento', this.cacheDir, targetDir)
        await fixPermissions(this.docker, targetDir)
        if (cacheId === this.cacheKey) {
            info(`A full composer cache is restored: ${cacheId}`)
            return true
        }

        info(`A partial composer cache is restored: ${cacheId}`)
        return false
    }

    async save() {
        if (!isCacheAvailable()) {
            return
        }

        await rmRF(this.cacheDir)
        const targetDir = await this.composerCacheDir()
        if (!targetDir) {
            return
        }

        await this.docker.copyFrom('magento', targetDir, this.cacheDir)

        await safeSaveCache('composer cache', [join(this.cacheDir, '*')], this.cacheKey, (cacheId) =>
            info(`Composer cache is saved with id: ${cacheId}`),
        )
    }

    async execute(callback: () => Promise<void>) {
        const cacheLoaded = await this.load()
        await callback()
        if (!cacheLoaded) {
            await this.save()
        }
    }
}

export class BuildCache {
    private readonly cacheDir: string
    private readonly cacheKey: string

    constructor(
        private readonly docker: DockerCompose,
        input: any,
    ) {
        this.cacheDir = join(this.docker.path, 'cache')
        const hashInput = this.docker.config.magentoImage
            ? { input, magentoImage: this.docker.config.magentoImage }
            : input
        this.cacheKey = `build-cache-${basename(this.docker.path)}-${this.docker.config.phpVersion}-${hashValue(hashInput)}`
    }

    private cachePaths(): string[] {
        return [join(this.cacheDir, '*'), join(this.cacheDir, '.*')]
    }

    async load(): Promise<boolean> {
        if (!isCacheAvailable()) {
            return false
        }

        await mkdirP(this.cacheDir)

        const cacheKey = await safeRestoreCache('build cache', this.cachePaths(), this.cacheKey)
        if (!cacheKey) {
            return false
        }

        for (const path of await readdir(this.cacheDir)) {
            await this.docker.copyTo('magento', join(this.cacheDir, path), '/var/www/html')
        }

        await fixPermissions(this.docker, '/var/www/html')

        info(`A build cache restored from: ${cacheKey}`)
        return true
    }

    async save() {
        if (!isCacheAvailable()) {
            return
        }

        await rmRF(this.cacheDir)
        await this.docker.copyFrom('magento', '/var/www/html', this.cacheDir)

        await safeSaveCache('build cache', this.cachePaths(), this.cacheKey, () =>
            info(`A build cache saved to: ${this.cacheKey}`),
        )
    }

    async execute(callback: () => Promise<void>) {
        if (await this.load()) {
            return
        }

        await callback()
        await this.save()
    }
}

function hashValue(input: any): string {
    const hash = createHash('sha1')
    hash.update(JSON.stringify(input))
    return hash.digest('hex')
}

async function prepareDstCachedDir(docker: DockerCompose, targetDir: string) {
    // Make sure full path to folder exists
    await docker.exec('magento', 'mkdir', ['-p', targetDir])
    // Make sure dest dir does not exist, so copy command does not copy inside of it
    await docker.exec('magento', 'rm', ['-rf', targetDir])
}

async function fixPermissions(docker: DockerCompose, targetDir: string) {
    await docker.exec('magento', 'chown', ['-R', 'www-data:www-data', targetDir], { user: 'root' })
}
