# Release publication authorization

## Automatic installer previews

Every branch push builds Linux x64 and macOS arm64 installers for both Engram Client and Engram Server. After both builds succeed, CI publishes a GitHub prerelease tagged `build-<run-id>-<attempt>` at the pushed commit. The release includes the four installers, `SHA256SUMS`, and a link to the CI run. Installers are also available as workflow artifacts.

Linux and macOS QA runs independently. Check the linked CI run for QA results. Pick a preview from the branch you intend to install.

## Owner-approved version tags

On a version tag (`vMAJOR.MINOR.PATCH`, with optional prerelease/build metadata), the publish job verifies that the commit is reachable from `main` and that a release owner signed authorization for this exact source and tag. The protected `engram-release` environment requires separate owner review.

The workflow publishes these builds as installer previews using the `installer-preview` authorization profile and a `BETA` release level. Full-profile verification is available as a separate QA check. See the [release profile contract](release-profile-contract.md) for the cross-platform evidence requirements and qualification commands.

## Required repository configuration

Before enabling version-tag publication, a repository owner must configure the `engram-release` GitHub Actions environment with:

- Required reviewers limited to the release owner(s).
- Prevent self-review enabled.
- Deployment branches/tags restricted to version tags (`v*`).
- No environment secrets unless a documented release step requires one.
- `ENGRAM_RELEASE_AUTHORIZATION_JSON` containing a short-lived owner-signed authorization and `ENGRAM_RELEASE_AUTHORIZATION_PUBLIC_KEY` containing the corresponding trusted public key. The private signing key must remain offline and must never be stored in GitHub.
- Repository Actions permissions set to read-only by default. The two publishing jobs request `contents: write`.

The workflow's `authorize_release` checkbox controls packaging on manual dispatch; it is not a replacement for the signed authorization or protected environment approval. A version-tag push can also reach the publish job, but cannot publish without the exact signed authorization and environment approval. If the environment has not been configured with the requirements above, publication is not authorized. Do not test this by publishing a release.

## Release sequence

1. Complete review and select a version tag through the repository's normal protected-branch process.
2. Allow tag CI to build installers. Platform verification runs independently.
3. If using manual dispatch for packaging, dispatch against that exact version tag and check `authorize_release`.
4. A separate required reviewer approves the protected `engram-release` environment.
5. Before publication, the workflow verifies the owner's detached signature over an authorization bound to the exact source fingerprint, commit SHA, semantic-version tag, the `installer-preview` profile, `BETA` level, approver and fresh timestamp. The signature is checked against `ENGRAM_RELEASE_AUTHORIZATION_PUBLIC_KEY`; editable dispatch inputs do not count as authorization.
6. The workflow publishes the installers as a GitHub prerelease after packaging, environment review, and signed authorization succeed.

The authorization JSON has `schemaVersion: 1`, `purpose: "engram-release"`, `sourceFingerprint`, `ref` (for example `refs/tags/v1.2.3`), `commit`, `profile` (`installer-preview`), `releaseLevel` (`BETA`), `approvedBy`, `approvedAt` (no more than seven days old), and a base64 Ed25519 `signature`. Sign the canonical JSON object with the `signature` field omitted. The verifier rejects missing keys, stale/future timestamps, signature changes, or any source/ref/commit/profile/level mismatch.
