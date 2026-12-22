---
id: eypc-codex-build-action-pnpm-path-drift
status: verified
scope: project
fingerprint: codex-build-action-direct-pnpm__gui-shell-omits-user-pnpm-home__package-manager-resolution-differs__eypc
first_seen: 2026-12-22
last_verified: 2026-12-22
review_after: 2027-06-22
evidence:
  - .codex/environments/environment.toml
  - package.json
  - scripts/install-project-dependencies.mjs
  - scripts/validate-codex-environment.mjs
  - preload/codex/node-runtime.cjs
  - tests/platform/favoriteFileBridge.test.ts
tags:
  - codex-environment-action
  - pnpm
  - npm
  - corepack
  - gui-shell
  - build
---

# Codex Build Action Depends On A User-Level pnpm PATH

## Symptom

Codex Environment Build Action 1 failed before the project script started. The shell reported `zsh: command not found: pnpm`.

## Wrong Assumption

The Environment Action was expected to inherit the interactive zsh PATH, including the user's `PNPM_HOME`. The `packageManager` field was also treated as proof that a matching executable was available to the GUI shell.

## Verified Root Cause

The action definition invoked `pnpm run build` directly. Codex's GUI shell did not expose the user-level pnpm installation, so process creation failed before npm scripts or project validation could run. The fallback pnpm supplied by the host also had a different version from the project pin. When that fallback entered the dependency path, ignored native build scripts for `esbuild` and `koffi` could stop installation and create a generated workspace policy prompt.

The Action Host's package-manager resolver had another compatibility gap. It looked for standalone pnpm files but did not include the Corepack `pnpm.js` entry shipped beside the active Node runtime.

## Evidence

- The failing action was declared in [environment.toml](../../../.codex/environments/environment.toml#L1).
- The project keeps its package-manager pin and lockfile contract in [package.json](../../../package.json#L1) and [pnpm-lock.yaml](../../../pnpm-lock.yaml#L1).
- Corepack resolution and version matching are implemented in [install-project-dependencies.mjs](../../../scripts/install-project-dependencies.mjs#L1).
- Environment drift is rejected by [validate-codex-environment.mjs](../../../scripts/validate-codex-environment.mjs#L1) before the production build.
- The Action Host now considers Corepack entries in [node-runtime.cjs](../../../preload/codex/node-runtime.cjs#L218) and its public mirror.
- The focused package-script regression passed in [favoriteFileBridge.test.ts](../../../tests/platform/favoriteFileBridge.test.ts#L443).

## Correct Detection Order

1. Read the exact Environment setup and Action command before inspecting application code.
2. Test the command in a shell with the user-level package-manager directory removed from PATH.
3. Check `npm` and Node availability separately from the package-manager shim.
4. Compare the project `packageManager` pin with the executable or Corepack entry that would run.
5. Inspect any generated `pnpm-workspace.yaml` or ignored-build policy before treating dependency installation as successful.
6. Verify the Action Host resolver can locate Corepack's package-manager entry for the active Node runtime.

## Prevention Rule

Build and Serve Actions must use `npm run build` and `npm run serve`. Environment setup must use `npm run install:dependencies`, whose resolver selects the project-pinned pnpm through a matching direct executable, Corepack command, Corepack file entry, or npm fallback. The production build must run `validate:codex-environment` first so regenerated Environment files fail with an explicit configuration error. Keep `packageManager` and `pnpm-lock.yaml` as the dependency contract, and do not accept an unreviewed generated workspace build-policy file.

## Latest Applicable Implementation

- [Environment Actions](../../../.codex/environments/environment.toml#L5) no longer require a user-level pnpm executable.
- [package.json](../../../package.json#L7) exposes the dependency resolver and runs Environment validation as the first build step.
- [node-runtime.cjs](../../../preload/codex/node-runtime.cjs#L218) and [public/codex/node-runtime.cjs](../../../public/codex/node-runtime.cjs#L218) include Corepack pnpm and yarn candidates.
- `npm run build` passed with the normal shell and with a minimal PATH that excluded pnpm.

## User Acceptance

- 2026-12-22 GUI 验收确认 Codex Environment 的 Action 1 Build 已可正常执行。

## Alternative Route

- **Status** `verified`.
- **Preconditions** Node and npm are available, and the repository retains its pinned package manager and lockfile.
- **Ordered steps** use `npm run install:dependencies`, then `npm run build`. If package installation is needed, the resolver checks the declared pnpm version before invoking it.
- **Verification** Environment validation, contract validation, `vue-tsc`, Vite production build, uTools source/package preservation, mirror checks and the focused Action tests passed on 2026-12-22. The same build passed with pnpm absent from PATH.
- **Applicability boundary** EyPc Codex Environment setup and Actions. It does not change the package manager used by a separately authorized dependency workflow.
- **Fallback** if Node/npm is unavailable, report the missing runtime. Do not silently switch to an arbitrary global pnpm version.

## Occurrence History

| Date | Task | Trigger | Failed Route | Evidence | Recovery | Outcome |
| --- | --- | --- | --- | --- | --- | --- |
| 2026-12-22 | Codex Build Action 1 | GUI shell lacked user-level pnpm | Environment Action called `pnpm run build` directly | Action error and project/runtime inspection | Move Build/Serve to npm, add pinned Corepack installer, add Environment validator and Corepack runtime candidates | verified, normal and minimal-PATH builds passed |
