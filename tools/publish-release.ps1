# 兼容旧入口。所有参数交由统一的 Node 脚本校验。
$ErrorActionPreference = 'Stop'
& node (Join-Path $PSScriptRoot 'publish-release.mjs') @args
exit $LASTEXITCODE
