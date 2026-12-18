# pytest-flakemetry

Report pytest runs to [Flakemetry](https://akogut.github.io/flakemetry/) — OpenTelemetry-native
test intelligence with explainable flaky detection and AI root-cause analysis.

This is the native pytest plugin. It records richer detail than the
[JUnit XML path](https://akogut.github.io/flakemetry/guide/junit): parameter values travel as
structured params rather than being baked into the test name, and retries are recognised as
retries, so a test that passes on rerun is reported as **flaky** rather than as a pass.

## Install

Not on PyPI yet — `pip install pytest-flakemetry` will not resolve. Install from the
repository until [RELEASING.md](RELEASING.md) has been carried out:

```bash
pip install "git+https://github.com/AKogut/flakemetry@main#subdirectory=packages/pytest-flakemetry"
```

The plugin registers itself; there is nothing to add to `conftest.py`.

## Use

```bash
export FLAKEMETRY_ENDPOINT=https://ingest.flakemetry.example.com
export FLAKEMETRY_TOKEN=fmk_...
pytest
```

Or pass them explicitly, and write the batch to a file instead of uploading it:

```bash
pytest --flakemetry-endpoint "$ENDPOINT" --flakemetry-token "$TOKEN"
pytest --flakemetry-output=flakemetry-results.json
```

| Option | Environment | Purpose |
| --- | --- | --- |
| `--flakemetry-endpoint` | `FLAKEMETRY_ENDPOINT` | Ingestion API base URL |
| `--flakemetry-token` | `FLAKEMETRY_TOKEN` | Per-project ingest token |
| `--flakemetry-output` | `FLAKEMETRY_OUTPUT_FILE` | Write the run batch to this file |

Run context is read from the environment the same way the JavaScript reporters read it:
`GITHUB_SHA`, `GITHUB_REF_NAME`, `GITHUB_RUN_ID` and friends on GitHub Actions, with
`FLAKEMETRY_COMMIT_SHA`, `FLAKEMETRY_BRANCH` and `FLAKEMETRY_IDEMPOTENCY_KEY` as overrides
anywhere else.

## Flaky detection

Install [`pytest-rerunfailures`](https://pypi.org/project/pytest-rerunfailures/) and run with
`--reruns`. A test that fails and then passes on a retry is reported as `flaky`, which is the
strongest single signal the scoring model consumes.

```bash
pip install pytest-rerunfailures
pytest --reruns 2
```

## Parallel runs

[`pytest-xdist`](https://pypi.org/project/pytest-xdist/) works as it is. The run is sent once, by the
process that started the workers, with the tests of all of them. A test that kills its worker is a
failure of that test.

Two jobs of one CI run, such as a matrix over Python versions, are stored as two runs. Set
`FLAKEMETRY_VARIANT` in each job to score a test separately in each of them.

## What identifies a test

- **Its path from pytest's root directory**, from whichever directory you start pytest. A config file
  fixes the root: `pytest.ini`, `pyproject.toml` with `[tool.pytest.ini_options]`, `tox.ini` or
  `setup.cfg`. Without one the root depends on where you start and on the paths you pass, and the same
  test can be stored twice. Write `--flakemetry-output=file` with the `=`, because pytest takes a file
  given after a space for one of those paths.
- **Its parameters.** A string, a number, a boolean or `None` is stored as its text. Any other value
  is stored as the id pytest gives the case, so it does not change between runs. Pass `ids=` to name
  such cases yourself. An id that pytest makes up, like `user0`, moves when a case is added above it.

## What fails a run

The run is passed or failed as pytest's exit code says. A run whose only failures passed on a rerun
is passed, and an interrupted one is failed.

A file that cannot be imported is recorded as a failed execution called `(failed to load)`, with its
error, even when no test ran. An internal error of pytest is called `(error outside the tests)`. A
broken `conftest.py` in the root or in its `tests` directory stops pytest before any plugin can
report, so nothing is sent.

## Large runs

The server takes up to 8 MB and 5,000 executions in one request. A larger run is sent in parts that
share one CI run id. Only when one test alone is over 8 MB is its error text cut, and one line on
stderr says so. The file from `--flakemetry-output` always holds the whole run.

## Delivery never fails your build

Upload problems — an unreachable endpoint, a rejected token, a timeout — are written to stderr
and swallowed. A Flakemetry outage cannot turn a green test run red.

When the server refuses the run, the line has the status, the error and the first field that is wrong.
Your token is never in it.

## Development

```bash
python -m venv .venv && .venv/bin/pip install -e ".[dev]"
.venv/bin/pytest
```
