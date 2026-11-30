import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getBooleanInput, getInput, info, setFailed, setOutput } from '@actions/core'
import { DockerCompose } from './lib/docker'
import { BuildCache, ComposerCache } from './lib/cache'
import { createComposerProject, magentoReindex, magentoSetupInstall } from './lib/magento'
import { Artifact } from './lib/artifact'
import { run } from './main'

vi.mock('@actions/core', () => ({
    getInput: vi.fn(),
    getBooleanInput: vi.fn(),
    info: vi.fn(),
    setFailed: vi.fn(),
    setOutput: vi.fn(),
    setSecret: vi.fn(),
    group: vi.fn(async (_name: string, fn: () => Promise<any>) => fn()),
}))

vi.mock('./lib/magento', async (importOriginal) => {
    const actual = await importOriginal<typeof import('./lib/magento')>()
    return {
        ...actual,
        createComposerProject: vi.fn(),
        magentoSetupInstall: vi.fn(),
        magentoReindex: vi.fn(),
    }
})

let upSpy: ReturnType<typeof vi.spyOn>
let downSpy: ReturnType<typeof vi.spyOn>
let exportOpenSearchSpy: ReturnType<typeof vi.spyOn>
let exportDatabaseSpy: ReturnType<typeof vi.spyOn>
let exportMediaSpy: ReturnType<typeof vi.spyOn>
let uploadSpy: ReturnType<typeof vi.spyOn>

function setInputs(inputs: Record<string, string>, booleans: Record<string, boolean> = {}) {
    vi.mocked(getInput).mockImplementation((name, options) => {
        const value = inputs[name] ?? ''
        if (options?.required && !value) {
            throw new Error(`Input required and not supplied: ${name}`)
        }
        return value
    })
    vi.mocked(getBooleanInput).mockImplementation((name) => booleans[name] ?? false)
}

beforeEach(() => {
    upSpy = vi.spyOn(DockerCompose.prototype, 'up').mockResolvedValue()
    downSpy = vi.spyOn(DockerCompose.prototype, 'down').mockResolvedValue()
    vi.spyOn(BuildCache.prototype, 'execute').mockImplementation(async (cb) => cb())
    vi.spyOn(ComposerCache.prototype, 'execute').mockImplementation(async (cb) => cb())
    exportOpenSearchSpy = vi.spyOn(Artifact.prototype, 'exportOpenSearch').mockResolvedValue()
    exportDatabaseSpy = vi.spyOn(Artifact.prototype, 'exportDatabase').mockResolvedValue()
    exportMediaSpy = vi.spyOn(Artifact.prototype, 'exportMedia').mockResolvedValue()
    uploadSpy = vi.spyOn(Artifact.prototype, 'upload').mockResolvedValue({
        id: 101,
        digest: 'sha256:deadbeef',
        size: 1024 * 1024 * 10,
    })
})

afterEach(() => {
    vi.restoreAllMocks()
    vi.clearAllMocks()
})

describe('root single-step action', () => {
    it('executes full lifecycle, sets outputs, and tears down docker environment', async () => {
        setInputs(
            {
                name: 'magento-2.4.9',
                'mariadb-version': '11.8',
                'php-version': '8.4',
                'opensearch-version': '3.0',
                'magento-version': '2.4.9',
                'additional-packages': '{}',
                auth: '{}',
                token: 'ghp_test',
            },
            {
                'no-dev': true,
                'sample-data': false,
            },
        )

        await run()

        expect(setFailed).not.toHaveBeenCalled()
        expect(upSpy).toHaveBeenCalledOnce()
        expect(createComposerProject).toHaveBeenCalledWith(expect.any(DockerCompose), {
            version: '2.4.9',
            metaPackage: 'magento/project-community-edition',
            repository: 'https://mirror.mage-os.org/',
            sampleData: false,
            stability: 'stable',
            extraPackages: undefined,
            noDev: true,
        })
        expect(magentoSetupInstall).toHaveBeenCalledOnce()
        expect(magentoReindex).toHaveBeenCalledOnce()
        expect(exportOpenSearchSpy).toHaveBeenCalledWith(undefined)
        expect(exportDatabaseSpy).toHaveBeenCalledOnce()
        expect(exportMediaSpy).toHaveBeenCalledOnce()
        expect(uploadSpy).toHaveBeenCalledWith('magento-2.4.9', expect.anything())
        expect(downSpy).toHaveBeenCalledOnce()
        expect(setOutput).toHaveBeenCalledWith('artifact-id', 101)
        expect(setOutput).toHaveBeenCalledWith('artifact-digest', 'sha256:deadbeef')
        expect(info).toHaveBeenCalledWith('Uploaded artifact magento-2.4.9 with ID 101 and total size 10 MB')
    })

    it('forwards custom opensearch-index-prefix from install-arguments to exportOpenSearch', async () => {
        setInputs({
            name: 'magento-custom-prefix',
            'mariadb-version': '11.8',
            'php-version': '8.4',
            'opensearch-version': '3.0',
            'magento-version': '2.4.9',
            'install-arguments': '{"opensearch-index-prefix":"custom_idx"}',
        })

        await run()

        expect(setFailed).not.toHaveBeenCalled()
        expect(exportOpenSearchSpy).toHaveBeenCalledWith('custom_idx')
    })

    it('forwards custom elasticsearch-index-prefix from install-arguments to exportOpenSearch', async () => {
        setInputs({
            name: 'magento-2.4.5',
            'mariadb-version': '10.11',
            'php-version': '8.1',
            'opensearch-version': '2.19',
            'magento-version': '2.4.5',
            'install-arguments': '{"elasticsearch-index-prefix":"es_idx"}',
        })

        await run()

        expect(setFailed).not.toHaveBeenCalled()
        expect(exportOpenSearchSpy).toHaveBeenCalledWith('es_idx')
    })

    it('always runs docker.down() in finally when a build step throws', async () => {
        setInputs({
            name: 'magento-2.4.9',
            'mariadb-version': '11.8',
            'php-version': '8.4',
            'magento-version': '2.4.9',
        })
        vi.mocked(magentoSetupInstall).mockRejectedValueOnce(new Error('setup:install failed'))

        await run()

        expect(downSpy).toHaveBeenCalledOnce()
        expect(exportDatabaseSpy).not.toHaveBeenCalled()
        expect(setFailed).toHaveBeenCalledWith('setup:install failed')
    })

    it('marks action failed when upload returns no artifact id', async () => {
        setInputs({
            name: 'magento-2.4.9',
            'mariadb-version': '11.8',
            'php-version': '8.4',
            'magento-version': '2.4.9',
        })
        uploadSpy.mockResolvedValueOnce({})

        await run()

        expect(downSpy).toHaveBeenCalledOnce()
        expect(setOutput).not.toHaveBeenCalled()
        expect(setFailed).toHaveBeenCalledWith('Failed to upload artifact magento-2.4.9')
    })

    it('marks action failed without starting docker when inputs are invalid', async () => {
        setInputs({
            name: 'magento-2.4.9',
            'mariadb-version': '11.8',
            'php-version': '8.4',
            'magento-version': '2.4.9',
            auth: 'not-valid-json',
        })

        await run()

        expect(upSpy).not.toHaveBeenCalled()
        expect(downSpy).not.toHaveBeenCalled()
        expect(setFailed).toHaveBeenCalledWith('Invalid JSON supplied for composer auth')
    })

    it('handles non-Error rejections gracefully', async () => {
        setInputs({
            name: 'magento-2.4.9',
            'mariadb-version': '11.8',
            'php-version': '8.4',
            'magento-version': '2.4.9',
        })
        vi.mocked(magentoReindex).mockRejectedValueOnce('string error')

        await run()

        expect(downSpy).toHaveBeenCalledOnce()
        expect(setFailed).toHaveBeenCalledWith('string error')
    })
})
