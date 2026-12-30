# FlakeTrack

A GitHub Action that tracks your test results across CI runs and tells you which failures are **flaky** rather than real.

> **Status: v0.** FlakeTrack reads JUnit reports, keeps a history of every run on a `flaketrack-data` branch in your repo, and flags flaky tests. Pull request comments and the optional dashboard are next.

## Why

A flaky test passes and fails on the same code. Flaky tests waste CI time, teach people to hit "re-run" without looking, and hide real bugs. The good tools for this are paid and built for large companies. FlakeTrack is free, works with any language that can produce a JUnit XML report, and needs no server or account.

## Usage

```yaml
permissions:
  contents: write # lets FlakeTrack save run history to the flaketrack-data branch

jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4

      - name: Run tests
        run: pytest --junitxml=reports/junit.xml

      - name: FlakeTrack
        if: always() # run even when tests fail
        uses: Precious-466/flaketrack@v0
        with:
          report-paths: reports/*.xml
```

That's all the setup. There is no server or account: history is stored as small JSON files on a `flaketrack-data` branch in your own repo, created automatically on the first run. Without `contents: write`, FlakeTrack still checks the current run and warns that it couldn't save history; it never fails your build because of storage.

### Producing a JUnit report

| Framework              | How                                                                                                                        |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| pytest                 | `pytest --junitxml=reports/junit.xml`                                                                                      |
| Jest                   | add [`jest-junit`](https://github.com/jest-community/jest-junit) and run `jest --reporters=default --reporters=jest-junit` |
| Go                     | `go test -v ./... 2>&1 \| go-junit-report > reports/junit.xml`                                                             |
| JUnit / Gradle / Maven | written by default to `build/test-results/` or `target/surefire-reports/`                                                  |

### Inputs

| Name              | Default               | Description                                                                         |
| ----------------- | --------------------- | ----------------------------------------------------------------------------------- |
| `report-paths`    | `**/junit*.xml`       | Glob pattern(s) for JUnit XML reports, one per line.                                |
| `github-token`    | `${{ github.token }}` | Token used to read and write the `flaketrack-data` branch.                          |
| `save-history`    | `true`                | Set to `false` to check only the current run without reading or saving history.     |
| `history-limit`   | `200`                 | How many runs to keep. Older runs are deleted in the same commit as a new one.      |
| `flaky-threshold` | `0.3`                 | Flip rate (0 to 1) at which a test counts as flaky, once it has 5+ runs of history. |
| `slow-factor`     | `2`                   | Report a passing test that takes this many times its usual duration. `0` = off.     |

### Outputs

| Name             | Description                                 |
| ---------------- | ------------------------------------------- |
| `total`          | Number of test cases found.                 |
| `failed`         | Number of failed or errored test cases.     |
| `new-failures`   | Failing tests with no sign of flakiness.    |
| `flaky-failures` | Failing tests that are known to be flaky.   |
| `flaky-tests`    | Number of tests currently considered flaky. |
| `slow-tests`     | Passing tests much slower than usual.       |

## How flaky tests are detected

FlakeTrack uses two rules, both computed from the run history:

1. **Same commit, different result.** If a test both passed and failed on the same commit (for example, a job that failed and then passed when you clicked "Re-run"), the code didn't change, so the test is flaky.
2. **Flip rate.** For each test, FlakeTrack counts how often its result changes between consecutive runs. A real bug makes a test flip once (pass → fail) and stay failed; a flaky test keeps flipping. Once a test has at least 5 runs of history, a flip rate at or above `flaky-threshold` marks it as flaky.

Each run's job summary splits failures into **new failures** (look at these first) and **failures from known flaky tests**, and lists the flakiest tests with their flip rate.

## How slow tests are detected

FlakeTrack compares each passing test with its **median duration** over earlier passing runs of the same workflow. A test is listed as "slower than usual" when it takes at least `slow-factor` times that long and at least 0.5 seconds more. It needs 5 earlier passing runs first. Slow tests are only reported; they never fail your build.

## How tests are identified

Every test gets an ID of the form `<suite>::<name>`, for example `tests.test_auth::test_login_ok`. That ID is how FlakeTrack recognises the same test across different runs. The parser normalises the differences between frameworks: Jest repeats the full title in `classname`, Go puts subtests in the name (`TestRefund/partial`), and some tools nest suites.

## Run history format

Each CI run is stored as one `RunRecord` (see `src/record.ts`): the repo, commit SHA, run ID, attempt number, branch, workflow name, timestamp, and a compact list of `{ id, status, durationMs }` for every test. The attempt number is part of the record so that a re-run of the same run ID is kept next to the first try instead of overwriting it, which is exactly the evidence needed to spot a flaky test.

The same shape is used for the data branch and, later, for the dashboard API. On the data branch each run is saved as `runs/<runId>-<attempt>.json`. If two jobs save at the same moment, the second one's update is rejected because the branch moved, so it re-reads the branch and tries again.

## Development

```bash
npm install
npm test          # parser tests against sample reports in test/fixtures
npm run typecheck
npm run build     # bundles to dist/ — commit dist/, GitHub runs it directly
```

To try the Action locally on the sample reports:

```bash
npm run build
env 'INPUT_REPORT-PATHS=test/fixtures/*.xml' node dist/index.js
```

## License

MIT
