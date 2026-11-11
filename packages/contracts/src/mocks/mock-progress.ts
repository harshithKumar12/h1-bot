import type { ProgressArtifact, ProgressPort } from '../index.js'

/** Contract mock (HX9). Refuses to overwrite a newer version. */
export class InMemoryProgress implements ProgressPort {
  private readonly artifacts = new Map<string, ProgressArtifact>()

  async read(runId: string): Promise<ProgressArtifact | null> {
    return this.artifacts.get(runId) ?? null
  }

  async write(artifact: ProgressArtifact): Promise<void> {
    const current = this.artifacts.get(artifact.runId)
    if (current && current.version > artifact.version) {
      throw new Error('progress_version_stale')
    }
    this.artifacts.set(artifact.runId, Object.freeze({ ...artifact }))
  }
}
