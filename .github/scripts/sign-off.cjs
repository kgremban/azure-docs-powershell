const LABEL = 'ready-to-merge';
const TEAM = '@MicrosoftDocs/azure-deployment-docs-write';

async function requiredChecks(github, repo, branch) {
  const [rules, { data: target }] = await Promise.all([
    github.paginate('GET /repos/{owner}/{repo}/rules/branches/{branch}', {
      ...repo, branch, per_page: 100,
    }),
    github.rest.repos.getBranch({ ...repo, branch }),
  ]);
  if (!target.name || (target.protected && !target.protection)) {
    throw new Error('The target branch could not be inspected.');
  }
  if (rules.some(rule => rule.type === 'workflows')) {
    throw new Error('Required workflow rules need separate verification; sign-off is disabled.');
  }
  const protection = target.protection?.required_status_checks;
  const checks = (protection?.checks ??
    protection?.contexts?.map(context => ({ context })) ?? []).map(check => ({
    name: check.context, appId: check.app_id ?? null,
  }));
  for (const rule of rules.filter(rule => rule.type === 'required_status_checks')) {
    for (const check of rule.parameters.required_status_checks) {
      checks.push({ name: check.context, appId: check.integration_id ?? null });
    }
  }
  if (checks.length === 0) {
    throw new Error('No required status checks are configured for the target branch.');
  }
  return checks;
}

async function checkContexts(github, repo, number, oid) {
  const contexts = [];
  let cursor = null;
  do {
    const data = await github.graphql(`
      query($owner: String!, $repo: String!, $number: Int!, $oid: GitObjectID!, $cursor: String) {
        repository(owner: $owner, name: $repo) {
          object(oid: $oid) {
            ... on Commit {
              statusCheckRollup {
                contexts(first: 100, after: $cursor) {
                  nodes {
                    __typename
                    ... on CheckRun {
                      databaseId name status conclusion
                      isRequired(pullRequestNumber: $number)
                      checkSuite { app { databaseId } }
                    }
                    ... on StatusContext {
                      context state isRequired(pullRequestNumber: $number)
                      creator { __typename login }
                    }
                  }
                  pageInfo { hasNextPage endCursor }
                }
              }
            }
          }
        }
      }`, { ...repo, number, oid, cursor });
    const commit = data.repository?.object;
    if (!commit) {
      throw new Error('The PR commit could not be inspected.');
    }
    const page = commit.statusCheckRollup?.contexts;
    contexts.push(...(page?.nodes ?? []));
    cursor = page?.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
  } while (cursor);
  return contexts;
}

function blockers(required, head, merge) {
  const results = [];
  for (const check of required) {
    const matches = contexts => contexts.filter(item => {
      const name = item.__typename === 'CheckRun' ? item.name : item.context;
      if (name !== check.name) return false;
      if (check.appId === null || check.appId === -1) return true;
      const appId = item.__typename === 'CheckRun'
        ? item.checkSuite?.app?.databaseId : item.appId;
      return appId === check.appId;
    });
    // GitHub uses a test-merge result when one exists, otherwise the head result.
    const candidates = matches(merge).length ? matches(merge) : matches(head);
    if (candidates.length === 0) {
      results.push(`${check.name}: missing (waiting for a result)`);
      continue;
    }
    const latest = new Map();
    for (const item of candidates) {
      const key = item.__typename === 'CheckRun'
        ? `check:${item.checkSuite?.app?.databaseId}` : 'status';
      if (!latest.has(key) || item.databaseId > latest.get(key).databaseId) {
        latest.set(key, item);
      }
    }
    for (const item of latest.values()) {
      const state = item.__typename === 'CheckRun'
        ? (item.status === 'COMPLETED' ? item.conclusion : item.status)
        : item.state;
      if (state !== 'SUCCESS') {
        results.push(`${check.name}: ${state ?? 'unknown'}`);
      }
    }
  }
  return [...new Set(results)];
}

async function inspectRequiredChecks(github, repo, pr) {
  const required = await requiredChecks(github, repo, pr.base.ref);
  const snapshot = await github.graphql(`
    query($owner: String!, $repo: String!, $number: Int!) {
      repository(owner: $owner, name: $repo) {
        pullRequest(number: $number) {
          headRefOid mergeable potentialMergeCommit { oid }
        }
      }
    }`, { ...repo, number: pr.number });
  const current = snapshot.repository?.pullRequest;
  if (!current || current.headRefOid !== pr.head.sha) {
    throw new Error('The PR changed while its checks were being inspected.');
  }
  if (current.mergeable !== 'MERGEABLE') {
    return ['Mergeability is conflicting or has not yet been determined'];
  }
  const [head, merge] = await Promise.all([
    checkContexts(github, repo, pr.number, pr.head.sha),
    current.potentialMergeCommit
      ? checkContexts(github, repo, pr.number, current.potentialMergeCommit.oid)
      : Promise.resolve([]),
  ]);
  const apps = new Map();
  for (const item of [...head, ...merge]) {
    if (item.__typename !== 'StatusContext' || item.creator?.__typename !== 'Bot' ||
        !required.some(check => check.name === item.context && check.appId !== null &&
          check.appId !== -1)) continue;
    const slug = item.creator.login.replace(/\[bot\]$/, '');
    if (!apps.has(slug)) {
      const { data: app } = await github.rest.apps.getBySlug({ app_slug: slug });
      apps.set(slug, app.id);
    }
    item.appId = apps.get(slug);
  }
  for (const item of [...head, ...merge].filter(item => item.isRequired)) {
    const name = item.__typename === 'CheckRun' ? item.name : item.context;
    if (!required.some(check => check.name === name)) {
      required.push({ name, appId: null });
    }
  }
  return blockers(required, head, merge);
}

async function run({ github, context, core }) {
  const number = context.payload.issue?.number ?? context.payload.pull_request?.number;
  const command = context.payload.comment?.body.trim();
  if (context.eventName === 'issue_comment' &&
      (!context.payload.issue?.pull_request ||
       context.payload.comment.user.type === 'Bot' ||
       !['#sign-off', '#hold-off'].includes(command))) return;
  const repo = context.repo;
  const issue = { ...repo, issue_number: number };
  const getPr = async () => (await github.rest.pulls.get({ ...repo, pull_number: number })).data;
  const comment = body => github.rest.issues.createComment({ ...issue, body });
  const removeLabel = async () => {
    const pr = await getPr();
    if (!pr.labels.some(label => label.name === LABEL)) return false;
    await github.rest.issues.removeLabel({ ...issue, name: LABEL });
    return true;
  };
  const pr = await getPr();
  if (context.eventName === 'pull_request_target') {
    if (pr.base.ref !== 'main' && !pr.labels.some(label => label.name === LABEL)) return;
    if (context.payload.action === 'edited' && !context.payload.changes?.base) return;
    if (await removeLabel() && pr.state === 'open') {
      await comment('Removed `ready-to-merge` because this PR changed or was reopened. ' +
        'When it is ready for review and all required checks pass, add a new `#sign-off` comment.');
    }
    return;
  }
  if (pr.base.ref !== 'main' || pr.state !== 'open') return;
  const actor = context.payload.comment.user.login;
  if (actor !== pr.user.login) {
    const { data } = await github.rest.repos.getCollaboratorPermissionLevel({
      ...repo, username: actor,
    });
    if (!['admin', 'maintain', 'write'].includes(data.permission) &&
        data.user?.permissions?.push !== true) {
      await comment('Only the PR author or someone with repository write access can use ' +
        '`#sign-off` or `#hold-off`.');
      return;
    }
  }
  if (command === '#hold-off') {
    if (await removeLabel()) {
      await comment('Removed `ready-to-merge`. Add a new `#sign-off` when the PR is ready.');
    }
    return;
  }
  try {
    const failures = pr.draft ? ['This PR is still a draft']
      : await inspectRequiredChecks(github, repo, pr);
    if (failures.length) {
      await removeLabel();
      await comment('Sign-off was not accepted. `ready-to-merge` can only be applied when ' +
        'the PR is ready for review and every required check has passed.\n\n' +
        failures.map(failure => `- ${failure.replace(/[`<>]/g, '')}`).join('\n') +
        '\n\nResolve the blockers, wait for the required checks to pass, and add a new ' +
        '`#sign-off` comment. Sign-off will not resume automatically.');
      return;
    }
    const unchanged = current => current.state === 'open' && !current.draft &&
      current.head.sha === pr.head.sha && current.base.sha === pr.base.sha &&
      current.base.ref === pr.base.ref;
    const before = await getPr();
    if (!unchanged(before)) throw new Error('The PR changed during sign-off.');
    if (before.labels.some(label => label.name === LABEL)) return;
    await github.rest.issues.addLabels({ ...issue, labels: [LABEL] });
    if (!unchanged(await getPr())) throw new Error('The PR changed while applying the label.');
    const recipient = repo.owner === 'kgremban' ? '@kgremban' : TEAM;
    await comment(`${recipient} This PR is ready for review and merge. ` +
      `All required checks passed for commit \`${pr.head.sha}\`.\n\n` +
      'Merging remains manual and subject to repository rules.');
  } catch (error) {
    core.error(error.message);
    await removeLabel();
    await comment('Sign-off could not be completed, so `ready-to-merge` has not been kept. ' +
      'A maintainer must inspect the failed **PR sign-off** workflow run. ' +
      'After the problem is resolved and required checks pass, add a new `#sign-off` comment.');
    throw error;
  }
}

module.exports = { run, inspectRequiredChecks, blockers };
