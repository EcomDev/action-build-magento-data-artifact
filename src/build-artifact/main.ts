import { getInput, group, setFailed } from '@actions/core'
import { Build } from '../lib/build'
import { Artifact, reportUploadedArtifact } from '../lib/artifact'
import { DefaultArtifactClient } from '@actions/artifact'
import { errorMessage } from '../lib/utils'

export async function run(): Promise<void> {
    try {
        const build = await Build.load(getInput('config-file', { trimWhitespace: true, required: true }))
        const name = getInput('name', { trimWhitespace: true }) || build.name
        const artifact = new Artifact(build.docker)
        const uploadedArtifact = await group('Upload Artifact', () =>
            artifact.upload(name, new DefaultArtifactClient()),
        )

        reportUploadedArtifact(name, uploadedArtifact)
    } catch (error) {
        setFailed(errorMessage(error))
    }
}
