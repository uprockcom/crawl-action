# UpRock Crawl

A GitHub Action that loads web pages on real devices in the country you choose, saves them as markdown, and tells you which ones changed. It uses [UpRock](https://uprock.ai).

```yaml
name: Watch pages
on:
  schedule: [{ cron: "0 7 * * *" }]
  workflow_dispatch:
permissions:
  contents: write
jobs:
  watch:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: uprockcom/crawl-action@v1
        with:
          api-key: ${{ secrets.UPROCK_API_KEY }}
          country: DE
          urls: |
            https://example.com/pricing
            https://example.com/terms
      - name: Save the new versions
        if: ${{ !cancelled() && hashFiles('uprock-pages/**') != '' }}
        run: |
          git config user.name github-actions
          git config user.email github-actions@users.noreply.github.com
          git add uprock-pages
          git diff --cached --quiet || (git commit -m "Pages changed" && git push)
```

Create a key at [uprock.ai/app/api-keys](https://uprock.ai/app/api-keys) and save it as a repository secret named `UPROCK_API_KEY`. The commit shows exactly what changed on each page.

## Inputs

| Input | |
|---|---|
| `api-key` | Your UpRock key. Required. |
| `urls` | Pages to load, one per line. Lines starting with `#` are skipped. Required. |
| `country` | ISO code (`DE`) or region (`NA`, `EU`, `APAC`, `LATAM`, `MEA`). Default `US`. |
| `device` | `desktop` (default) or `mobile` |
| `output-dir` | Folder for the markdown files. Default `uprock-pages`. |
| `fail-on-change` | `true` fails the step when a page changed. Default `false`. |

The outputs `changed` and `failed` are JSON arrays of addresses.

A page that can't be loaded, or that comes back with an error status, fails the step and leaves its saved file alone. Some sites' error pages still come back as 200 and show up as a change, so read the diff before acting on it. The first run has nothing to compare with, so every page is `new`. Pages with a clock, ads or rotating content will show as changed on most runs.

Each page costs credits: [uprock.ai/pricing](https://uprock.ai/pricing). Questions: support@uprock.ai.
