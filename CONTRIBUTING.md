# Contributing to finaci-trading-bot

Thanks for wanting to help. Bug reports, ideas and pull requests are all welcome.
By taking part you agree to follow the [Code of Conduct](CODE_OF_CONDUCT.md).

## Report a bug or suggest an idea
Open an [issue](https://github.com/alfandysurya/finaci-trading-bot/issues/new/choose) and pick the bug report or feature request form.
For a security problem, don't open an issue: see [SECURITY.md](SECURITY.md).

## Set up
```sh
uv sync           # creates .venv with the locked dependencies
```

## Before you open a pull request
Run the checks:
```sh
uv run pytest -q   # runs offline
```

- Tests must run offline: mock network calls (prices, news, Google APIs).
- Never commit API keys, tokens or a real `holdings.yaml`; use `holdings.example.yaml` as the template.
- `reports/`, `data/` and `scanner_state/` are written by the scheduled scanner workflows. Don't edit them by hand in a pull request.
- Add a line under **Unreleased** in [CHANGELOG.md](CHANGELOG.md) for anything a user would notice.

## Pull requests
1. Fork the repository and create a branch from `main`.
2. Keep each pull request to one change, and explain what it does and why.
3. `main` is protected: every change goes through a pull request, and the checks must pass before it is merged.

## Versioning
The project uses [semantic versioning](https://semver.org). The maintainer picks the version number when releasing,
moves the **Unreleased** entries in CHANGELOG.md under it, and publishes a GitHub release.

## License
By contributing, you agree that your contributions are licensed under the [MIT License](LICENSE).
