import { setSecret } from '@actions/core'
import { isPlainObject } from './utils'

function maskSecretValues(value: unknown): void {
    if (typeof value === 'string') {
        if (value.length > 0) {
            setSecret(value)
        }
        return
    }

    if (typeof value === 'object' && value !== null) {
        for (const entry of Object.values(value)) {
            maskSecretValues(entry)
        }
    }
}

export function createComposerAuth(composerAuth: string, token: string): string {
    if (composerAuth.length === 0 && token.length === 0) {
        return '{}'
    }

    if (composerAuth.length > 0) {
        setSecret(composerAuth)
    }

    if (token.length > 0) {
        setSecret(token)
    }

    try {
        const auth: unknown = JSON.parse(composerAuth.length > 0 ? composerAuth : '{}')
        if (!isPlainObject(auth)) {
            throw new Error()
        }

        if (token) {
            if (auth['github-oauth'] !== undefined && !isPlainObject(auth['github-oauth'])) {
                throw new Error()
            }
            const githubOauth = (auth['github-oauth'] as Record<string, unknown> | undefined) ?? {}
            githubOauth['github.com'] ??= token
            auth['github-oauth'] = githubOauth
        }

        maskSecretValues(auth)
        const serialized = JSON.stringify(auth)
        setSecret(serialized)
        return serialized
    } catch {
        throw new Error('Invalid JSON supplied for composer auth')
    }
}
