# Azure PowerShell documentation

This repository contains the official product documentation for Azure PowerShell, published on
[learn.microsoft.com][azps-docs].

## Microsoft Open Source Code of Conduct

This project has adopted the [Microsoft Open Source Code of Conduct][code-of-conduct].

## Public contributions

We welcome public contributions to the Azure PowerShell documentation. There are two types of
documentation hosted in this repository, with different workflows:

- To submit a change for _conceptual_ documentation (content in the `docs-conceptual` directory),
  make a pull request against this repository. Conceptual documentation is maintained for every
  supported version, so update all the affected versions.
- To submit a change for _current versions of reference_ documentation, submit a pull request
  against this repository. This only updates the online help available for current and previous
  versions.

> NOTE: To submit a change for _future versions of reference_ documentation, submit a pull request
> against [azure/azure-powershell][azps-source-repo]. The reference content for new versions of the
> Az PowerShell module is generated from the source code and is also used in the command-line help.

Please note that before we can accept your pull request you must sign our
[Contribution License Agreement][cla]. This is a one-time requirement.

### Request review and merge

For pull requests targeting `main`, the PR author or someone with repository write access can
comment `#sign-off` when the changes are ready to merge. Put the command in its own comment.
The sign-off workflow checks the required status checks configured for the target branch,
including `license/cla`, `OpenPublishing.Build`, and `PoliCheck Scan`.

If every required check passes, the workflow adds `ready-to-merge` and mentions
`@MicrosoftDocs/azure-deployment-docs-write` in the PR. Notifications depend on each team member's
GitHub notification settings. Merging remains manual and subject to repository rules.

If a required check is pending, failed, missing, or cannot be verified, the workflow does not
keep the label and comments with next steps. Resolve the blockers and add a new `#sign-off`;
the workflow does not automatically retry when checks finish. Required checks that are skipped
or neutral are also blocked: sign-off requires a successful result.

Comment `#hold-off` to remove `ready-to-merge`. New commits, a changed target branch, reopening,
or conversion to draft also remove the label and require a new sign-off. The workflow evaluates
checks when sign-off is requested; the label is not a continuous monitor of check reruns and does
not prevent a writer from manually applying a label. Repository rules enforce checks at merge.

Maintainers: the workflow must be merged into the default branch before comment commands work.
Keep the `Required PR checks` ruleset active for `main`, and ensure the notification team has
repository access and permits the intended team mentions. This workflow does not use PRMerger.
It reads both classic branch protection and active rulesets, including source-app requirements.
If required workflow rules or unverifiable status sources are introduced, sign-off remains blocked
for manual investigation rather than treating those requirements as satisfied.

For fork testing in `kgremban/azure-docs-powershell`, the same workflow mentions `@kgremban`
instead of the production team. Enable GitHub Actions, merge the workflow into the fork's default
branch, create the `ready-to-merge` label, and configure a required check named `signoff-test` on
the fork's `main`. Use a separate test PR targeting the fork's `main`. Publish commit statuses
with context `signoff-test` on the test PR's latest head commit to exercise `pending`, `failure`,
and `success` without production CI. Missing, pending, and failed statuses must block sign-off;
success must allow it. Then test `#hold-off` and pushing another commit. Do not require the
production checks in the fork. With no required checks configured, sign-off remains blocked.

Run the workflow's local tests with Node.js 24 or later:

```powershell
node --test .github\scripts\sign-off.test.cjs
```

<!-- link references -->

[azps-docs]: https://learn.microsoft.com/powershell/azure/
[code-of-conduct]: CODE_OF_CONDUCT.md
[azps-source-repo]: https://github.com/azure/azure-powershell
[cla]: https://cla.microsoft.com/
