$ErrorActionPreference = 'Stop'
$pkg = Split-Path $PSScriptRoot -Parent
$local = Join-Path $PSScriptRoot 'local'
if (Test-Path -LiteralPath $local) { throw 'Ya existe demo/local. Usa la sesión preparada.' }
$server = (Resolve-Path -LiteralPath "$pkg/dist/server.js").Path.Replace('\','/')
$data = "$local/data".Replace('\','/')
foreach ($h in '.agents','.claude') {
    New-Item -ItemType Directory -Path "$local/$h/skills" -Force | Out-Null
    Copy-Item -LiteralPath "$pkg/skills/qap-memory" -Destination "$local/$h/skills/" -Recurse
}
foreach ($f in 'AGENTS.md','CLAUDE.md') {
    Copy-Item -LiteralPath "$pkg/skills/qap-memory/$f" -Destination "$local/$f"
}
New-Item -ItemType Directory -Path "$local/.codex" | Out-Null
@"
[mcp_servers.qap_memory]
command = "node"
args = ["$server"]
env = { QAP_MEMORY_DIR = "$data" }
"@ | Set-Content -Encoding utf8NoBOM "$local/.codex/config.toml"
@{mcpServers=@{qap_memory=@{command='node';args=@($server);env=@{QAP_MEMORY_DIR=$data}}}} |
    ConvertTo-Json -Depth 6 | Set-Content -Encoding utf8NoBOM "$local/.mcp.json"
Write-Output $local
