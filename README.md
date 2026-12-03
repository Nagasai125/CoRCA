# CoRCA

CoRCA (Concurrent Root Cause Analysis) is a self-hosted investigation tool for
microservice incidents. It compares service metrics around an incident, uses
service dependencies to rank candidate causes, and shows the evidence that
remains unexplained.

The project combines a diagnosis engine, an interactive investigation console,
and reproducible evaluation tools. It supports a shared team workspace served
by a single application instance. Ranked candidates, supporting telemetry,
and recorded outcomes help reviewers assess each investigation.

For a guided review, start with the [reproducible walkthrough](#reproducible-review)
and the [committee review guide](docs/guides/defense.md).

## What it does

- **Investigate incidents:** run metric-based diagnoses and review saved evidence.
- **Combine telemetry:** import metrics with OTLP logs and traces, inspect observed
  dependencies and model-based repair estimates, and assess candidate reliability
  from confirmed earlier outcomes. See [joint investigations](docs/guides/joint-diagnosis.md).
- **Receive alerts:** collect Alertmanager updates and link alerts to diagnoses.
- **Analyze log files:** find recurring patterns, explore counts over time, and
  download reports. Standalone uploads are processed in memory.
- **Review evaluations:** display published diagnosis, AI help, and software-check
  results with sample counts and provenance. Browse run history, compare matched
  evaluations, and inspect individual incidents.
- **Get help:** read the bundled guides or enable optional AI answers.

Monitoring adapters: **Prometheus, Grafana Cloud Metrics, Datadog, Dynatrace,
and New Relic**. OpenTelemetry can feed the connected metrics backend.

## Diagnosis method

CoRCA extends a single-cause ranking method through an iterative explain-away
process. The engine supports BARO and an adapted CIRCA PC/RHT baseline using
RCAEval components.

1. Rank candidate services from telemetry before and during the incident.
2. Select the leading candidate and use the service dependency graph to identify
   the symptoms it explains.
3. Remove those symptoms while preserving callers' resource metrics as evidence
   for additional faults.
4. Repeat while residual anomaly evidence exceeds the configured threshold,
   within the round and execution-time limits.

Each result records the selected services, explained symptoms, and residual
evidence. The [research workflow](docs/research/workflow.md) describes threshold
calibration, baseline construction, and evaluation policies.

## Quick start

Requires Git and a running Docker daemon with Docker Compose.

```sh
git clone https://github.com/Nagasai125/CoRCA.git
cd CoRCA
docker compose up -d --build --wait
```

Open [CoRCA](http://localhost:8000/app). Workspace data persists in a Docker volume.
The Compose configuration starts the application as a standalone local service.

A fresh installation uses shared administrator access and binds to localhost.
[Create named accounts](docs/guides/operations.md#individual-access) before sharing
access; use HTTPS for remote deployments.

```sh
docker compose logs -f corca  # Follow backend logs; Ctrl+C stops following.
docker compose down           # Stop the app and preserve workspace data.
```

`docker compose down -v` deletes the workspace volume.

### Run the GitHub container image

Successful default-branch builds publish a Linux x86-64 image to
[GitHub Container Registry](https://github.com/Nagasai125/CoRCA/pkgs/container/corca),
tagged with the source commit. From a checkout of that commit, start it with:

```sh
CORCA_IMAGE=ghcr.io/nagasai125/corca:$(git rev-parse HEAD) \
  docker compose up -d --no-build --wait
```

Use the source build above for a native ARM image. The same Compose volume and
[deployment settings](docs/guides/operations.md) apply to both builds.

## First investigation

1. Open **Settings → Connect & verify**, choose a provider, and verify its connection.
2. Open **Settings → Services & sensitivity**, discover services, select the scope, and save
   caller → dependency relationships. Confirm an empty graph for independent services.
3. Set investigation sensitivity for BARO, or load compatible calibration.
4. Choose **Start a diagnosis**, enter the incident start time, and review results.

For logs only, open **Log analysis** and upload a UTF-8 `.log`, `.txt`, `.jsonl`,
or `.ndjson` file up to **2 MiB**. Download the report to keep it.

See [telemetry setup](docs/guides/telemetry.md) for credentials, queries, and custom
hosts. Inside Docker, `localhost` is the container; host monitoring typically uses
`host.docker.internal`, allowed through `CORCA_ALLOWED_SOURCE_HOSTS`.

## Architecture

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/architecture/corca-stack-dark.png">
  <img src="docs/architecture/corca-stack.png" alt="CoRCA architecture: browser frontend calls FastAPI; SQLite persists jobs; a background worker queries the connected monitoring provider and runs the CoRCA engine. Alertmanager sends webhooks and CI pipelines publish evaluation summaries.">
</picture>

FastAPI serves the frontend and API. Jobs persist in SQLite before the worker
claims them; the worker, provider adapters, and ranking engine run in one service.
Research and lab tools run separately. [Diagram source](docs/architecture/corca-stack-diagram.html).

## Repository layout

| Path | Responsibility |
| --- | --- |
| `frontend/` | Console, landing page, styles, JavaScript, fonts, and help content |
| `backend/` | FastAPI endpoints, authentication, adapters, storage, and operator commands |
| `corca/` | Shared diagnosis and ranking engine |
| `tests/` | Python and Node regression checks; application tests in `tests/backend/` |
| `e2e/` | Browser acceptance checks and synthetic provider fixtures |
| `lab/` | Isolated Kubernetes testbed and fault-collection tools |
| `scripts/` | Research experiments, benchmarks, calibration, and reporting |
| `docs/` | Current guides, API reference, architecture, and research procedures |

The application package contains `frontend/`, `backend/`, and `corca/`.
The checkout also provides the lab, research, and test tools used for evaluation.

## Local development

Requires **Python 3.12**, **uv**, and **Node.js 22+** for console tests.

```sh
uv sync --frozen --extra dev --extra server
uv pip install --no-deps --require-hashes -r backend/rcaeval.lock
uv run --no-sync corca-serve
```

Open [the local console](http://localhost:8000/app). FastAPI serves the frontend
assets directly. Run the Python and frontend checks with:

```sh
OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=1 uv run --no-sync python -m pytest -q
node --test tests/*.test.cjs
```

## Reproducible review

After installing the Python dependencies above, run the bundled **synthetic**
walkthrough. It exercises the API, diagnosis queue, worker, outcome review,
and evaluation publication using a healthy case and a concurrent-fault case
with metrics, logs, and traces.

Use a new output directory for each run:

```sh
uv run --no-sync python -m scripts.defense demo --out results/defense-demo
uv run --no-sync python -m scripts.defense verify --out results/defense-demo
uv run --no-sync python -m scripts.defense serve --out results/defense-demo
```

Open [the review workspace](http://localhost:8048/app?view=quality) to inspect
evaluations and saved diagnoses. The generated `committee-review.zip` includes
the source snapshot, demonstration inputs, results, and review workspace.
Verify the package before serving it, and retain the original ZIP as the
reproducibility record.

For recorded-data research evaluation, follow the
[committee review guide](docs/guides/defense.md) with the RCAEval Online Boutique
dataset and separately collected calibration and held-out incidents. Reports
include cause-set precision, recall, F1, complete matches, baseline comparisons,
and per-case execution status. The [evaluation runbook](docs/research/evaluation.md)
describes the ablation, sensitivity, and incident-level comparison procedures.

## Contributing

For bugs, include reproduction steps and expected/actual behavior. For pull
requests, keep the scope focused, explain the user impact, list checks run, and
update affected docs. Keep credentials, customer logs, databases, and local
experiment outputs in private, ignored storage.

[CONTRIBUTING.md](CONTRIBUTING.md) covers setup, review expectations, browser and
package checks, and the separation between application and research work.

## Documentation

- [Documentation index](docs/README.md) — find the guide for your task.
- [API reference](docs/api/README.md) and [OpenAPI schema](docs/api/openapi.json).
- [Operations](docs/guides/operations.md) — accounts, alerts, backups, and deployment.
- [Customer pilot checklist](docs/guides/pilot.md) — validate your target environment.
- [Changelog](CHANGELOG.md) — release and behavior changes.

## License

CoRCA's original code is licensed under the [MIT License](LICENSE). Bundled
fonts retain their [separate licenses](frontend/fonts/README.md).
