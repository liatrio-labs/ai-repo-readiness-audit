import { test } from "node:test";
import assert from "node:assert/strict";
import { makeRepo, gatherInProcess } from "./helpers.mjs";

const cases = [
  [
    "gitlab plain",
    {
      ".gitlab-ci.yml":
        "stages: [test]\ntest:\n  stage: test\n  script:\n    - npm test\n",
    },
    "Pass",
  ],
  [
    "gitlab only main",
    {
      ".gitlab-ci.yml":
        "stages: [test]\ntest:\n  stage: test\n  script:\n    - npm test\n  only:\n    - main\n",
    },
    "Partial",
  ],
  [
    "gitlab rules main",
    {
      ".gitlab-ci.yml":
        'workflow:\n  rules:\n    - if: $CI_COMMIT_BRANCH == "main"\nstages: [test]\ntest:\n  stage: test\n  script:\n    - npm test\n',
    },
    "Partial",
  ],
  [
    "gitlab only branches",
    {
      ".gitlab-ci.yml":
        "stages: [test]\ntest:\n  stage: test\n  script:\n    - npm test\n  only:\n    - branches\n",
    },
    "Pass",
  ],
  [
    "circle only main",
    {
      ".circleci/config.yml":
        "version: 2.1\njobs:\n  t:\n    docker:\n      - image: node\n    steps:\n      - run: npm test\nworkflows:\n  w:\n    jobs:\n      - t:\n          filters:\n            branches:\n              only: main\n",
    },
    "Partial",
  ],
  [
    "circle plain",
    {
      ".circleci/config.yml":
        "version: 2.1\njobs:\n  t:\n    docker:\n      - image: node\n    steps:\n      - run: npm test\nworkflows:\n  w:\n    jobs:\n      - t\n",
    },
    "Pass",
  ],
  [
    "azure trigger main",
    {
      "azure-pipelines.yml":
        "trigger:\n  - main\npool:\n  vmImage: ubuntu-latest\nsteps:\n  - script: npm test\n",
    },
    "Partial",
  ],
  [
    "azure pr none",
    {
      "azure-pipelines.yml":
        "trigger:\n  - main\npr: none\npool:\n  vmImage: ubuntu-latest\nsteps:\n  - script: npm test\n",
    },
    "Partial",
  ],
  [
    "azure pr",
    {
      "azure-pipelines.yml":
        "trigger:\n  - main\npr:\n  - main\npool:\n  vmImage: ubuntu-latest\nsteps:\n  - script: npm test\n",
    },
    "Pass",
  ],
  [
    "bitbucket branches main",
    {
      "bitbucket-pipelines.yml":
        "pipelines:\n  branches:\n    main:\n      - step:\n          script:\n            - npm test\n",
    },
    "Partial",
  ],
  [
    "gitlab test + deploy only main",
    {
      ".gitlab-ci.yml":
        "stages: [test, deploy]\ntest:\n  stage: test\n  script:\n    - npm test\ndeploy:\n  stage: deploy\n  script:\n    - ./deploy\n  only:\n    - main\n",
    },
    "Pass",
  ],
  [
    "gitlab test + deploy rules default branch",
    {
      ".gitlab-ci.yml":
        "test:\n  script:\n    - npm test\ndeploy:\n  script:\n    - ./deploy\n  rules:\n    - if: $CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH\n",
    },
    "Pass",
  ],
  [
    "gitlab deploy only main alone",
    {
      ".gitlab-ci.yml":
        ".tpl:\n  image: node\ndeploy:\n  script:\n    - ./deploy\n  only:\n    - main\n",
    },
    "Partial",
  ],
  [
    "gitlab workflow rules main",
    {
      ".gitlab-ci.yml":
        'workflow:\n  rules:\n    - if: $CI_COMMIT_BRANCH == "main"\ntest:\n  script:\n    - npm test\n',
    },
    "Partial",
  ],
  [
    "circle test + deploy only main",
    {
      ".circleci/config.yml":
        "version: 2.1\njobs:\n  t:\n    docker:\n      - image: node\n    steps:\n      - run: npm test\n  d:\n    docker:\n      - image: node\n    steps:\n      - run: ./deploy\nworkflows:\n  w:\n    jobs:\n      - t\n      - d:\n          requires:\n            - t\n          filters:\n            branches:\n              only: main\n",
    },
    "Pass",
  ],
  [
    "gitlab spaced job key",
    {
      ".gitlab-ci.yml":
        "deploy:\n  script:\n    - ./deploy\n  only:\n    - main\nunit tests:\n  script:\n    - npm test\n",
    },
    "Pass",
  ],
  [
    "gitlab quoted job key",
    {
      ".gitlab-ci.yml":
        'deploy:\n  script:\n    - ./deploy\n  only:\n    - main\n"build app":\n  script:\n    - npm run build\n',
    },
    "Pass",
  ],
  [
    "circle orb job",
    {
      ".circleci/config.yml":
        "version: 2.1\norbs:\n  node: circleci/node@5\njobs:\n  d:\n    docker:\n      - image: node\n    steps:\n      - run: ./deploy\nworkflows:\n  w:\n    jobs:\n      - node/test\n      - d:\n          filters:\n            branches:\n              only: main\n",
    },
    "Pass",
  ],
  [
    "gitlab extends main-only template",
    {
      ".gitlab-ci.yml":
        ".main_only:\n  only:\n    - main\ntest:\n  extends: .main_only\n  script:\n    - npm test\n",
    },
    "Partial",
  ],
  [
    "gitlab extends with own rules",
    {
      ".gitlab-ci.yml":
        ".main_only:\n  only:\n    - main\ntest:\n  extends: .main_only\n  only:\n    - branches\n  script:\n    - npm test\n",
    },
    "Pass",
  ],
  [
    "gitlab extends two levels",
    {
      ".gitlab-ci.yml":
        ".main_only:\n  rules:\n    - if: $CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH\n.base:\n  extends: .main_only\n  image: node\ntest:\n  extends: .base\n  script:\n    - npm test\n",
    },
    "Partial",
  ],
  [
    "bitbucket default",
    {
      "bitbucket-pipelines.yml":
        "pipelines:\n  default:\n    - step:\n        script:\n          - npm test\n",
    },
    "Pass",
  ],
  [
    "gitlab test + tag release job",
    {
      ".gitlab-ci.yml":
        "test:\n  script:\n    - npm test\nrelease:\n  script:\n    - ./release\n  rules:\n    - if: $CI_COMMIT_TAG\n",
    },
    "Pass",
  ],
  [
    "gitlab test + nightly schedule",
    {
      ".gitlab-ci.yml":
        'test:\n  script:\n    - npm test\nnightly:\n  script:\n    - ./nightly\n  rules:\n    - if: $CI_PIPELINE_SOURCE == "schedule"\n',
    },
    "Pass",
  ],
  [
    "gitlab deploy-web job",
    {
      ".gitlab-ci.yml":
        "test:\n  script:\n    - npm test\ndeploy-web:\n  script:\n    - ./deploy\n",
    },
    "Pass",
  ],
  [
    "gitlab workflow schedule only",
    {
      ".gitlab-ci.yml":
        'workflow:\n  rules:\n    - if: $CI_PIPELINE_SOURCE == "schedule"\ntest:\n  script:\n    - npm test\n',
    },
    "Partial",
  ],
  [
    "gitlab workflow never push first",
    {
      ".gitlab-ci.yml":
        'workflow:\n  rules:\n    - if: $CI_PIPELINE_SOURCE == "push"\n      when: never\n    - when: always\ntest:\n  script:\n    - npm test\n',
    },
    "Partial",
  ],
  [
    "gitlab workflow schedule only, commented",
    {
      ".gitlab-ci.yml":
        'workflow:  # nightly only\n  rules:\n    - if: $CI_PIPELINE_SOURCE == "schedule"  # cron\ntest:\n  script:\n    - npm test  # push\n',
    },
    "Partial",
  ],
  [
    "gitlab except branches",
    {
      ".gitlab-ci.yml":
        "test:\n  script:\n    - npm test\n  except: [branches]\n",
    },
    "Partial",
  ],
  [
    "gitlab except pushes",
    {
      ".gitlab-ci.yml":
        "test:\n  script:\n    - npm test\n  except:\n    - pushes\n",
    },
    "Partial",
  ],
  [
    "gitlab except main",
    {
      ".gitlab-ci.yml":
        "test:\n  script:\n    - npm test\n  except:\n    - main\n",
    },
    "Pass",
  ],
  [
    "gitlab workflow branch pipelines",
    {
      ".gitlab-ci.yml":
        "workflow:\n  rules:\n    - if: $CI_COMMIT_BRANCH && $CI_OPEN_MERGE_REQUESTS\n      when: never\n    - if: $CI_COMMIT_BRANCH\ntest:\n  script:\n    - npm test\n",
    },
    "Pass",
  ],
  [
    "azure trigger exclude only",
    {
      "azure-pipelines.yml":
        "trigger:\n  branches:\n    exclude:\n      - releases/*\npool:\n  vmImage: ubuntu-latest\nsteps:\n  - script: npm test\n",
    },
    "Pass",
  ],
  [
    "azure trigger include main",
    {
      "azure-pipelines.yml":
        "trigger:\n  branches:\n    include:\n      - main\n    exclude:\n      - releases/*\npool:\n  vmImage: ubuntu-latest\nsteps:\n  - script: npm test\n",
    },
    "Partial",
  ],
  [
    "azure paths include beside every branch",
    {
      "azure-pipelines.yml":
        "trigger:\n  branches:\n    include:\n      - '*'\n  paths:\n    include:\n      - src\npool:\n  vmImage: ubuntu-latest\nsteps:\n  - script: npm test\n",
    },
    "Pass",
  ],
  [
    "circle tag-only job",
    {
      ".circleci/config.yml":
        "version: 2.1\njobs:\n  t:\n    docker:\n      - image: node\n    steps:\n      - run: npm test\nworkflows:\n  w:\n    jobs:\n      - t:\n          filters:\n            tags:\n              only: /^v.*/\n            branches:\n              ignore: /.*/\n",
    },
    "Partial",
  ],
  [
    "circle ignore main",
    {
      ".circleci/config.yml":
        "version: 2.1\njobs:\n  t:\n    docker:\n      - image: node\n    steps:\n      - run: npm test\nworkflows:\n  w:\n    jobs:\n      - t:\n          filters:\n            branches:\n              ignore: main\n",
    },
    "Pass",
  ],
];

test("ci-on-git-lifecycle: pull or merge requests are checked per provider; branch-limited pipelines aren't", (t) => {
  for (const [name, files, want] of cases) {
    const r = makeRepo({ files });
    t.after(r.cleanup);
    assert.equal(
      gatherInProcess(r.root).verdicts["ci-on-git-lifecycle"].status,
      want,
      name,
    );
  }
});

test("ci-on-git-lifecycle: include:, anchors or an unknown extends make the verdict a candidate", (t) => {
  for (const [name, yml, want] of [
    [
      "include",
      "include:\n  - local: ci/jobs.yml\ntest:\n  script:\n    - npm test\n",
      "Pass",
    ],
    [
      "unknown extends",
      "test:\n  extends: .from_include\n  script:\n    - npm test\n",
      "Pass",
    ],
    [
      "anchor",
      ".defaults: &defaults\n  only:\n    - main\ntest:\n  <<: *defaults\n  script:\n    - npm test\n",
      "Pass",
    ],
  ]) {
    const r = makeRepo({ files: { ".gitlab-ci.yml": yml } });
    t.after(r.cleanup);
    const v = gatherInProcess(r.root).verdicts["ci-on-git-lifecycle"];
    assert.deepEqual([v.status, v.confidence], [want, "candidate"], name);
    assert.match(
      v.evidence,
      /Confirm \.gitlab-ci\.yml: its jobs' branch filters weren't all readable\.$/,
      name,
    );
  }
  const r = makeRepo({
    files: { ".gitlab-ci.yml": "test:\n  script:\n    - npm test\n" },
  });
  t.after(r.cleanup);
  assert.equal(
    gatherInProcess(r.root).verdicts["ci-on-git-lifecycle"].confidence,
    "final",
  );
});

test("ci-on-git-lifecycle: unparsed triggers give a candidate; Azure without trigger: runs on every push", (t) => {
  const audit = (files) => {
    const r = makeRepo({ files });
    t.after(r.cleanup);
    return gatherInProcess(r.root).verdicts["ci-on-git-lifecycle"];
  };
  const jenkins = audit({
    Jenkinsfile:
      "pipeline {\n  agent any\n  stages {\n    stage('test') { steps { sh 'npm test' } }\n  }\n}\n",
  });
  assert.deepEqual(
    [jenkins.status, jenkins.confidence],
    ["Partial", "candidate"],
  );
  assert.match(
    jenkins.evidence,
    /Confirm in Jenkinsfile: its triggers weren't parsed; Pass if CI runs on every pull request\.$/,
  );
  const azure = audit({
    "azure-pipelines.yml":
      "pool:\n  vmImage: ubuntu-latest\nsteps:\n  - script: npm test\n",
  });
  assert.deepEqual([azure.status, azure.confidence], ["Pass", "final"]);
  assert.match(
    azure.evidence,
    /azure-pipelines\.yml runs on every branch push/,
  );
  const none = audit({
    "azure-pipelines.yml":
      "trigger: none\npr: none\npool:\n  vmImage: ubuntu-latest\nsteps:\n  - script: npm test\n",
  });
  assert.equal(none.status, "Partial");
});

test("ci-on-git-lifecycle: a regex branch ref may name merge request branches, so the verdict is a candidate", (t) => {
  for (const [name, files] of [
    [
      "gitlab",
      {
        ".gitlab-ci.yml":
          "test:\n  script:\n    - npm test\n  only: [/^(feature|fix)\\/.*$/, main]\n",
      },
    ],
    [
      "circle",
      {
        ".circleci/config.yml":
          "version: 2.1\njobs:\n  t:\n    docker:\n      - image: node\n    steps:\n      - run: npm test\nworkflows:\n  w:\n    jobs:\n      - t:\n          filters:\n            branches:\n              only: /^feature\\/.*/\n",
      },
    ],
  ]) {
    const r = makeRepo({ files });
    t.after(r.cleanup);
    const v = gatherInProcess(r.root).verdicts["ci-on-git-lifecycle"];
    assert.deepEqual([v.status, v.confidence], ["Partial", "candidate"], name);
  }
});

test("ci-on-git-lifecycle: a GitLab job's only, except and rules come through extends", (t) => {
  const audit = (yml) => {
    const r = makeRepo({ files: { ".gitlab-ci.yml": yml } });
    t.after(r.cleanup);
    const v = gatherInProcess(r.root).verdicts["ci-on-git-lifecycle"];
    return [v.status, v.confidence];
  };
  const direct = audit("test:\n  only:\n    - tags\n  script: make test\n");
  for (const [name, yml] of [
    [
      "hidden template",
      ".base:\n  only:\n    - tags\ntest:\n  extends: .base\n  script: make test\n",
    ],
    [
      "chained",
      ".tags:\n  only:\n    - tags\n.base:\n  extends: .tags\n  image: node\ntest:\n  extends: .base\n  script: make test\n",
    ],
    [
      "list, last wins",
      ".img:\n  image: node\n.tags:\n  only: [tags]\ntest:\n  extends: [.img, .tags]\n  script: make test\n",
    ],
    [
      "except through a template",
      ".base:\n  except:\n    - branches\ntest:\n  extends: .base\n  script: make test\n",
    ],
  ]) {
    assert.deepEqual(audit(yml), direct, name);
  }
  assert.deepEqual(
    audit(
      ".tags:\n  only: [tags]\n.all:\n  only: [branches]\ntest:\n  extends: [.tags, .all]\n  script: make test\n",
    ),
    ["Pass", "final"],
  );
  assert.deepEqual(
    audit(
      ".base:\n  only: [tags]\ntest:\n  extends: .base\n  only: [branches]\n  script: make test\n",
    ),
    ["Pass", "final"],
  );
  assert.deepEqual(
    audit("test:\n  extends: .from_include\n  script: make test\n"),
    ["Pass", "candidate"],
  );
});

test("ci-on-git-lifecycle: under GitLab only:, a plain list or refs: names branches; changes: doesn't", (t) => {
  const job = "test:\n  script:\n    - npm test\n";
  for (const [name, only, want] of [
    ["changes", "  only:\n    changes:\n      - src/**\n", ["Pass", "final"]],
    ["refs main", "  only:\n    refs:\n      - main\n", ["Partial", "final"]],
    ["inline refs main", "  only:\n    refs: [main]\n", ["Partial", "final"]],
    ["flow refs main", "  only: { refs: [main] }\n", ["Partial", "final"]],
    [
      "refs branches + changes",
      "  only:\n    refs: [branches]\n    changes:\n      - src/**\n",
      ["Pass", "final"],
    ],
    [
      "refs main + changes",
      "  only:\n    refs: [main]\n    changes:\n      - src/**\n",
      ["Partial", "final"],
    ],
    ["flow changes", "  only: { changes: [src/**] }\n", ["Pass", "final"]],
    [
      "commented refs",
      '  only:  # main only\n    refs:  # list\n      - "main"  # x\n',
      ["Partial", "final"],
    ],
    [
      "variables",
      '  only:\n    variables:\n      - $RELEASE == "yes"\n',
      ["Pass", "candidate"],
    ],
    ["kubernetes", "  only:\n    kubernetes: active\n", ["Pass", "candidate"]],
  ]) {
    const r = makeRepo({ files: { ".gitlab-ci.yml": job + only } });
    t.after(r.cleanup);
    const v = gatherInProcess(r.root).verdicts["ci-on-git-lifecycle"];
    assert.deepEqual([v.status, v.confidence], want, name);
  }
});

test("ci-on-git-lifecycle: Jenkins triggers are read loosely, so they never make a final verdict", (t) => {
  const audit = (files) => {
    const r = makeRepo({ files });
    t.after(r.cleanup);
    return gatherInProcess(r.root).verdicts["ci-on-git-lifecycle"];
  };
  const pipeline = (trigger) =>
    `pipeline {\n  agent any\n  triggers { ${trigger} }\n  stages {\n    stage('test') { steps { sh 'npm test' } }\n  }\n}\n`;
  for (const [name, trigger] of [
    ["pollSCM", "pollSCM('H/5 * * * *')"],
    ["githubPush", "githubPush()"],
    ["pull request", "githubPullRequests()"],
  ]) {
    const v = audit({ Jenkinsfile: pipeline(trigger) });
    assert.deepEqual([v.status, v.confidence], ["Partial", "candidate"], name);
    assert.match(
      v.evidence,
      /Confirm in Jenkinsfile: its triggers weren't parsed; Pass if CI runs on every pull request\.$/,
      name,
    );
  }
  const gha = (on) => ({
    ".github/workflows/ci.yml": `on: ${on}\njobs:\n  t:\n    runs-on: ubuntu-latest\n    steps:\n      - run: npm test\n`,
  });
  const both = audit({
    ...gha("[pull_request]"),
    Jenkinsfile: pipeline("cron('H 2 * * *')"),
  });
  assert.deepEqual([both.status, both.confidence], ["Pass", "final"]);
  const scheduled = audit({
    ...gha("\n  schedule:\n    - cron: '0 2 * * *'"),
    Jenkinsfile: pipeline("pollSCM('H/5 * * * *')"),
  });
  assert.deepEqual(
    [scheduled.status, scheduled.confidence],
    ["Partial", "candidate"],
  );
});

test("ci-on-git-lifecycle: a GitLab template's only: refs: limits the jobs that extend it", (t) => {
  const r = makeRepo({
    files: {
      ".gitlab-ci.yml":
        ".main:\n  only:\n    refs: [main]\ntest:\n  extends: .main\n  script:\n    - npm test\n",
    },
  });
  t.after(r.cleanup);
  const v = gatherInProcess(r.root).verdicts["ci-on-git-lifecycle"];
  assert.deepEqual([v.status, v.confidence], ["Partial", "final"]);
});

test("ci-on-git-lifecycle: a YAML list may sit at its key's own indent", (t) => {
  for (const [name, files, want] of [
    [
      "gitlab only main",
      { ".gitlab-ci.yml": "test:\n  script: [make test]\n  only:\n  - main\n" },
      ["Partial", "final"],
    ],
    [
      "gitlab except branches",
      {
        ".gitlab-ci.yml":
          "test:\n  script: [make test]\n  except:\n  - branches\n",
      },
      ["Partial", "candidate"],
    ],
    [
      "gitlab refs main",
      {
        ".gitlab-ci.yml":
          "test:\n  script: [make test]\n  only:\n    refs:\n    - main\n",
      },
      ["Partial", "final"],
    ],
    [
      "gitlab comment before list",
      {
        ".gitlab-ci.yml":
          "test:\n  only:\n  # release only\n  - main\n  script: [make test]\n",
      },
      ["Partial", "final"],
    ],
    [
      "gitlab comment at col 0",
      {
        ".gitlab-ci.yml":
          "test:\n  only:\n# release only\n    - main\n  script: [make test]\n",
      },
      ["Partial", "final"],
    ],
    [
      "azure comment before list",
      {
        "azure-pipelines.yml":
          "trigger:\n# release\n- main\npool:\n  vmImage: ubuntu-latest\nsteps:\n- script: npm test\n",
      },
      ["Partial", "final"],
    ],
    [
      "gitlab rules always",
      {
        ".gitlab-ci.yml":
          "test:\n  script: [make test]\n  rules:\n  - when: always\n",
      },
      ["Pass", "final"],
    ],
    [
      "gitlab extends list",
      {
        ".gitlab-ci.yml":
          "test:\n  extends:\n  - .main\n  script: [make test]\n.main:\n  only:\n  - main\n",
      },
      ["Partial", "final"],
    ],
    [
      "azure trigger main",
      {
        "azure-pipelines.yml":
          "trigger:\n- main\npool:\n  vmImage: ubuntu-latest\nsteps:\n- script: npm test\n",
      },
      ["Partial", "final"],
    ],
    [
      "azure branches include main",
      {
        "azure-pipelines.yml":
          "trigger:\n  branches:\n    include:\n    - main\npool:\n  vmImage: ubuntu-latest\nsteps:\n- script: npm test\n",
      },
      ["Partial", "final"],
    ],
  ]) {
    const r = makeRepo({ files });
    t.after(r.cleanup);
    const v = gatherInProcess(r.root).verdicts["ci-on-git-lifecycle"];
    assert.deepEqual([v.status, v.confidence], want, name);
  }
});

test("ci-on-git-lifecycle: a GitLab job that never runs on a feature-branch push is limited", (t) => {
  const job = (name, filter) => `${name}:\n  script: [make ${name}]\n${filter}`;
  for (const [name, yml, want] of [
    [
      "only main + only tags",
      job("test", "  only: [main]\n") + job("deploy", "  only: [tags]\n"),
      ["Partial", "final"],
    ],
    [
      "rules main + rules tag",
      job("test", '  rules:\n    - if: $CI_COMMIT_BRANCH == "main"\n') +
        job("deploy", "  rules:\n    - if: $CI_COMMIT_TAG\n"),
      ["Partial", "final"],
    ],
    [
      "only schedules + only web",
      job("nightly", "  only: [schedules]\n") +
        job("manual", "  only: [web]\n") +
        job("test", "  only: [main]\n"),
      ["Partial", "final"],
    ],
    [
      "only main and branches",
      job("test", "  only: [main, branches]\n"),
      ["Pass", "final"],
    ],
    [
      "except branches + only main",
      job("test", "  except: [branches]\n") + job("lint", "  only: [main]\n"),
      ["Partial", "final"],
    ],
    [
      "rules any branch",
      job("test", "  rules:\n    - if: $CI_COMMIT_BRANCH\n"),
      ["Pass", "final"],
    ],
    [
      "rules never on main, then always",
      job(
        "test",
        '  rules:\n    - if: $CI_COMMIT_BRANCH == "main"\n      when: never\n    - when: always\n',
      ),
      ["Pass", "final"],
    ],
    [
      "rules custom variable",
      job("test", '  rules:\n    - if: $RUN_TESTS == "yes"\n') +
        job("lint", "  only: [main]\n"),
      ["Pass", "candidate"],
    ],
  ]) {
    const r = makeRepo({ files: { ".gitlab-ci.yml": yml } });
    t.after(r.cleanup);
    const v = gatherInProcess(r.root).verdicts["ci-on-git-lifecycle"];
    assert.deepEqual([v.status, v.confidence], want, name);
  }
});
