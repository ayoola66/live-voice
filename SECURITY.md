# StreamSay security

Download StreamSay from [ayoola66/streamsay on main](https://github.com/ayoola66/streamsay/tree/main). Forks are independent copies. Check the owner and the latest [workflow results](https://github.com/ayoola66/streamsay/actions/workflows/quality.yml) before installing. A direct push updates the branch immediately, even while checks are running. For a reproducible download, open a specific checked commit and download its ZIP.

StreamSay runs on the local computer. Keep config.json, settings.json, logs and personal sounds private. API keys are stored in plaintext on disk. Anyone who can read that file can use those keys. Never paste a key into an issue or pull request. If exposed, replace it with the provider.

## Checks

The workflow runs tests and checks dependency integrity on updates to main and on proposed changes. It reports existing high-severity advisories in the optional Kokoro dependency tree (tar 7.5.24 and sharp 0.34.5). The exact advisory IDs are listed in the quality check. New high and all critical findings fail that job. A successful job does not mean the application is free of known issues.

## Reporting

Use [GitHub private vulnerability reporting](https://github.com/ayoola66/streamsay/security/advisories/new) when available. Include the version, operating system and impact. Remove credentials and personal information from examples.
