const assert = require('node:assert/strict');
const { test } = require('node:test');
const { run, inspectRequiredChecks, blockers } = require('./sign-off.cjs');

const required = [
  { name: 'license/cla', appId: null },
  { name: 'OpenPublishing.Build', appId: null },
  { name: 'PoliCheck Scan', appId: null },
];
const passing = () => [
  {
    __typename: 'CheckRun', name: 'license/cla', status: 'COMPLETED',
    conclusion: 'SUCCESS', databaseId: 1, checkSuite: { app: { databaseId: 2 } },
  },
  ...required.slice(1).map(check => ({
    __typename: 'StatusContext', context: check.name, state: 'SUCCESS',
  })),
];

function fixture() {
  const state = {
    pr: {
      number: 42, state: 'open', draft: false, user: { login: 'author' },
      head: { sha: 'head' }, base: { ref: 'main', sha: 'base' }, labels: [],
    },
    head: passing(), merge: [], rules: [{
      type: 'required_status_checks',
      parameters: { required_status_checks: required.map(check => ({ context: check.name })) },
    }],
    comments: [], errors: [], permission: 'read', snapshots: 0,
  };
  const context = {
    eventName: 'issue_comment', repo: { owner: 'MicrosoftDocs', repo: 'azure-docs-powershell' },
    payload: {
      issue: { number: 42, pull_request: {} },
      comment: { body: '#sign-off', user: { login: 'author', type: 'User' } },
    },
  };
  const github = {
    paginate: async () => state.rules,
    graphql: async (query, variables) => {
      if (query.includes('potentialMergeCommit')) {
        return { repository: { pullRequest: {
          headRefOid: 'head', mergeable: 'MERGEABLE', potentialMergeCommit: { oid: 'merge' },
        } } };
      }
      return { repository: { object: { statusCheckRollup: { contexts: {
        nodes: variables.oid === 'head' ? state.head : state.merge,
        pageInfo: { hasNextPage: false, endCursor: null },
      } } } } };
    },
    rest: {
      apps: { getBySlug: async () => ({ data: { id: 237442 } }) },
      pulls: { get: async () => {
        state.snapshots++;
        if (state.changeAt === state.snapshots) state.pr.head.sha = 'new-head';
        return { data: structuredClone(state.pr) };
      } },
      repos: {
        getBranch: async () => ({ data: {
          name: 'main', protected: true,
          protection: { required_status_checks: { checks: state.protection ?? [] } },
        } }),
        getCollaboratorPermissionLevel: async () => ({
          data: { permission: state.permission },
        }),
      },
      issues: {
        createComment: async ({ body }) => { state.comments.push(body); },
        addLabels: async () => { state.pr.labels.push({ name: 'ready-to-merge' }); },
        removeLabel: async () => { state.pr.labels = []; },
      },
    },
  };
  return { state, context, github, core: { error: message => state.errors.push(message) } };
}

test('successful sign-off labels and mentions the team only once', async () => {
  const f = fixture();
  await run(f);
  await run(f);
  assert.equal(f.state.pr.labels[0].name, 'ready-to-merge');
  assert.equal(f.state.comments.length, 1);
  assert.match(f.state.comments[0], /@MicrosoftDocs\/azure-deployment-docs-write/);
});

test('fork sign-off uses its own required check and mentions only the fork owner', async () => {
  const f = fixture();
  f.context.repo.owner = 'kgremban';
  f.state.rules = [{
    type: 'required_status_checks',
    parameters: { required_status_checks: [{ context: 'signoff-test' }] },
  }];
  f.state.head = [{
    __typename: 'StatusContext', context: 'signoff-test', state: 'SUCCESS',
  }];
  await run(f);
  assert.equal(f.state.pr.labels.length, 1);
  assert.match(f.state.comments[0], /^@kgremban /);
  assert.doesNotMatch(f.state.comments[0], /@MicrosoftDocs/);
});

for (const state of ['PENDING', 'FAILURE', 'ERROR']) {
  test(`a ${state} required status blocks sign-off and explains retry`, async () => {
    const f = fixture();
    f.state.head[1].state = state;
    await run(f);
    assert.deepEqual(f.state.pr.labels, []);
    assert.match(f.state.comments[0], /OpenPublishing.Build/);
    assert.match(f.state.comments[0], /add a new `#sign-off`/);
    assert.doesNotMatch(f.state.comments[0], /@MicrosoftDocs/);
  });
}

test('a missing required check blocks even when all reported checks pass', async () => {
  const f = fixture();
  f.state.head = f.state.head.slice(1);
  await run(f);
  assert.match(f.state.comments[0], /license\/cla: missing/);
  assert.deepEqual(f.state.pr.labels, []);
});

test('optional failures do not block sign-off', async () => {
  const f = fixture();
  f.state.head.push({ __typename: 'StatusContext', context: 'optional', state: 'FAILURE' });
  await run(f);
  assert.equal(f.state.pr.labels.length, 1);
});

test('pending, failed, skipped, and neutral required check runs block', () => {
  for (const [status, conclusion] of [
    ['IN_PROGRESS', null], ['QUEUED', null], ['COMPLETED', 'FAILURE'],
    ['COMPLETED', 'SKIPPED'], ['COMPLETED', 'NEUTRAL'],
  ]) {
    const checks = passing();
    Object.assign(checks[0], { status, conclusion });
    assert.match(blockers(required, checks, [])[0], /license\/cla/);
  }
});

test('a failing test-merge result takes precedence over a passing head result', () => {
  assert.match(blockers(required, passing(), [{
    __typename: 'StatusContext', context: 'OpenPublishing.Build', state: 'FAILURE',
  }])[0], /OpenPublishing.Build: FAILURE/);
});

test('a rerun supersedes the older result from the same app', () => {
  const checks = passing();
  checks.unshift({ ...checks[0], databaseId: 0, conclusion: 'FAILURE' });
  assert.deepEqual(blockers(required, checks, []), []);
});

test('an app-bound check cannot be satisfied by another app', () => {
  assert.match(blockers([{ name: 'license/cla', appId: 99 }], passing(), [])[0], /missing/);
});

test('classic protection and ruleset checks are both enforced', async () => {
  const f = fixture();
  f.state.protection = [{ context: 'extra', app_id: null }];
  assert.match((await inspectRequiredChecks(f.github, f.context.repo, f.state.pr))[0], /extra: missing/);
});

test('a legacy status from the required GitHub App satisfies classic protection', async () => {
  const f = fixture();
  f.state.protection = [{ context: 'OpenPublishing.Build', app_id: 237442 }];
  f.state.head[1].creator = { __typename: 'Bot', login: 'learn-build-service-prod' };
  await run(f);
  assert.equal(f.state.pr.labels.length, 1);
});

test('a legacy status from the wrong source cannot satisfy app-bound protection', async () => {
  const f = fixture();
  f.state.protection = [{ context: 'OpenPublishing.Build', app_id: 999 }];
  f.state.head[1].creator = { __typename: 'Bot', login: 'learn-build-service-prod' };
  await run(f);
  assert.deepEqual(f.state.pr.labels, []);
  assert.match(f.state.comments[0], /OpenPublishing.Build: missing/);
});

test('all pages of check contexts are inspected', async () => {
  const f = fixture();
  const graphql = f.github.graphql;
  f.github.graphql = async (query, variables) => {
    if (!query.includes('object(oid:')) return graphql(query, variables);
    return { repository: { object: { statusCheckRollup: { contexts: {
      nodes: variables.cursor ? passing().slice(1) : passing().slice(0, 1),
      pageInfo: { hasNextPage: !variables.cursor, endCursor: 'next' },
    } } } } };
  };
  await run(f);
  assert.equal(f.state.pr.labels.length, 1);
});

test('a rules API failure fails closed, removes readiness, and notifies the contributor', async () => {
  const f = fixture();
  f.state.pr.labels = [{ name: 'ready-to-merge' }];
  f.github.paginate = async () => { throw new Error('API unavailable'); };
  await assert.rejects(run(f), /API unavailable/);
  assert.deepEqual(f.state.pr.labels, []);
  assert.match(f.state.comments[0], /could not be completed/);
  assert.deepEqual(f.state.errors, ['API unavailable']);
});

test('an absent required-check policy fails closed', async () => {
  const f = fixture();
  f.state.rules = [];
  await assert.rejects(run(f), /No required status checks/);
  assert.deepEqual(f.state.pr.labels, []);
});

test('only the author or a writer can sign off', async () => {
  const f = fixture();
  f.context.payload.comment.user.login = 'other';
  await run(f);
  assert.deepEqual(f.state.pr.labels, []);
  assert.match(f.state.comments[0], /Only the PR author/);
  f.state.permission = 'write';
  await run(f);
  assert.equal(f.state.pr.labels.length, 1);
});

test('hold-off removes readiness without mentioning the team', async () => {
  const f = fixture();
  f.context.payload.comment.body = '#hold-off';
  f.state.pr.labels = [{ name: 'ready-to-merge' }];
  await run(f);
  assert.deepEqual(f.state.pr.labels, []);
  assert.doesNotMatch(f.state.comments[0], /@MicrosoftDocs/);
});

test('new commits remove readiness and request a new sign-off', async () => {
  const f = fixture();
  f.context.eventName = 'pull_request_target';
  f.context.payload = { action: 'synchronize', pull_request: { number: 42 } };
  f.state.pr.labels = [{ name: 'ready-to-merge' }];
  await run(f);
  assert.deepEqual(f.state.pr.labels, []);
  assert.match(f.state.comments[0], /add a new `#sign-off`/);
});

test('retargeting a labeled PR away from main removes readiness', async () => {
  const f = fixture();
  f.context.eventName = 'pull_request_target';
  f.context.payload = {
    action: 'edited', changes: { base: { ref: { from: 'main' } } },
    pull_request: { number: 42 },
  };
  f.state.pr.base.ref = 'live';
  f.state.pr.labels = [{ name: 'ready-to-merge' }];
  await run(f);
  assert.deepEqual(f.state.pr.labels, []);
});

test('a push during labeling rolls the label back before notifying the team', async () => {
  const f = fixture();
  f.state.changeAt = 3;
  await assert.rejects(run(f), /changed while applying/);
  assert.deepEqual(f.state.pr.labels, []);
  assert.doesNotMatch(f.state.comments[0], /@MicrosoftDocs/);
});

test('drafts, ordinary comments, bot comments, and non-main PRs never get readiness', async () => {
  for (const change of [
    f => { f.state.pr.draft = true; },
    f => { f.context.payload.comment.body = 'Example: #sign-off'; },
    f => { f.context.payload.comment.user.type = 'Bot'; },
    f => { f.state.pr.base.ref = 'live'; },
  ]) {
    const f = fixture();
    change(f);
    await run(f);
    assert.deepEqual(f.state.pr.labels, []);
    assert.ok(f.state.comments.every(comment => !comment.includes('@MicrosoftDocs/')));
  }
});
