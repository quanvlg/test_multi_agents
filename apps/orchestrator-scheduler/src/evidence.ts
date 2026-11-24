import { canonicalManifestCore, type ManifestArtifact } from '@mac/domain';
import { sha256Hex } from '@mac/platform';

/** evidence_digest = SHA256(JCS(manifest_core)) (spec §8.2, INV07, T19). */
export function evidenceDigest(core: { artifacts: readonly ManifestArtifact[] } & Record<string, unknown>): string {
  return sha256Hex(canonicalManifestCore(core));
}
