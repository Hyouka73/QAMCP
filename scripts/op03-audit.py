"""Compare two Vitest reports by identity or run the local OP-03 Stdio benchmark.

Run from the repository root after the sequential build. Python 3.12+ on Windows.
"""
from collections import Counter
from pathlib import Path
import csv
import io
import json
import os
import subprocess
import sys
import tarfile
import tempfile

BASE = "170aa14309ac6909286cd73a4c599ffc67e5b3c1"
MCP = Path("packages/mcp").resolve()


def identities(report):
    data = json.loads(Path(report).read_text(encoding="utf-8-sig"))
    records = {}
    for suite in data["testResults"]:
        file = suite["name"].replace("\\", "/").split("/packages/")[-1]
        occurrences = Counter()
        if not suite["assertionResults"]:
            raise ValueError(f"Empty suite {file}")
        for test in suite["assertionResults"]:
            name = test["fullName"]
            occurrences[name] += 1
            key = (file, name, occurrences[name])
            if key in records:
                raise ValueError(key)
            records[key] = test["status"]
    if len(records) != data["numTotalTests"]:
        raise ValueError("Incomplete report")
    return records


def compare(before, after, output):
    a, b = identities(before), identities(after)
    rows = [(*key, a.get(key, "-"), b.get(key, "-")) for key in sorted(a.keys() | b.keys())]
    with Path(output).open("x", newline="", encoding="utf-8") as stream:
        writer = csv.writer(stream)
        writer.writerow(["file", "test", "occurrence", "before", "after"])
        writer.writerows(rows)
    print(Counter(row[-2:] for row in rows))
    return int(any(old == "passed" and new != old for *_, old, new in rows))


def benchmark():
    if not (MCP / "dist/server.js").is_file():
        raise SystemExit("Build MCP first")
    output = Path(tempfile.mkdtemp(prefix="op03-results-"))
    print(output, flush=True)
    archive = subprocess.check_output(["git", "archive", BASE, "packages/mcp/src"])
    reference = MCP / "dist/op03-reference"
    reference.mkdir(exist_ok=False)
    with tempfile.TemporaryDirectory(dir=reference) as src:
        with tarfile.open(fileobj=io.BytesIO(archive)) as tar:
            tar.extractall(src, filter="data")
        subprocess.run(["node", "-e", """
const local = require('node:module').createRequire(require.resolve('tsup'));
local('esbuild').buildSync({entryPoints:[process.argv[1]], outfile:'dist/op03-reference/server.js',
  bundle:true, platform:'node', target:'node22', format:'esm', packages:'external',
  banner:{js:"import {createRequire as __create} from 'node:module'; const require=__create(import.meta.url);"}});
""", str(Path(src) / "packages/mcp/src/server.ts")], cwd=MCP, check=True)
    for label in ("base", "current"):
        home = output / label
        for name in ("local", "app", "temp", ".qap", "cache"):
            (home / name).mkdir(parents=True)
        env = {k: v for k, v in os.environ.items() if not k.upper().startswith(
            ("QAP", "GIT_", "NODE_OPTIONS", "NPM_CONFIG_", "PLAYWRIGHT_", "OP03_"))}
        env.update(HOME=str(home), USERPROFILE=str(home), HOMEDRIVE=home.drive,
                   HOMEPATH=str(home)[2:], APPDATA=str(home / "app"), LOCALAPPDATA=str(home / "local"),
                   TEMP=str(home / "temp"), TMP=str(home / "temp"), TMPDIR=str(home / "temp"),
                   PLAYWRIGHT_BROWSERS_PATH=str(Path(os.environ["LOCALAPPDATA"]) / "ms-playwright"),
                   npm_config_offline="true", npm_config_ignore_scripts="true",
                   QAP_DISABLE_INTERACTIVE_AUTH="1", OP03_COMPARE=label)
        subprocess.run(["node", "node_modules/vitest/vitest.mjs", "run", "test/op03.test.ts",
                        "-t", "interruption.false", "--maxWorkers", "1", "--no-file-parallelism",
                        "--reporter=json", "--outputFile=" + str(home / "vitest.json")],
                       cwd=MCP, env=env, check=True)
        print(label, (home / "temp/op03-metrics.json").read_text(encoding="utf-8"))


if __name__ == "__main__":
    if sys.argv[1:] == ["benchmark"]:
        benchmark()
    elif len(sys.argv) == 5 and sys.argv[1] == "compare":
        raise SystemExit(compare(*sys.argv[2:]))
    else:
        raise SystemExit("op03-audit.py benchmark | compare before.json after.json output.csv")
