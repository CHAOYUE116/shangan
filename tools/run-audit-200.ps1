# 同一套 200 道题，顺序跑三个模型；每一步都写日志，便于外部轮询进度。
$ErrorActionPreference = 'Continue'
$root = 'D:\Projects\上岸APP\kaogong-shuati'
Set-Location $root
$log = Join-Path $root 'report\llm-audit\run200.log'
function Log($m) { $line = "[{0:HH:mm:ss}] {1}" -f (Get-Date), $m; Add-Content -Path $log -Value $line -Encoding UTF8 }

$set = 'report/llm-audit/set200.json'
$out = 'report/llm-audit/set200'
New-Item -ItemType Directory -Force -Path (Join-Path $root $out) | Out-Null
Remove-Item (Join-Path $root $set) -Force -ErrorAction SilentlyContinue

# C 盘模型服务：11434（14B / 35B-A3B）
$c = try { (Invoke-WebRequest 'http://127.0.0.1:11434/api/tags' -TimeoutSec 5 -UseBasicParsing).StatusCode } catch { 0 }
Log "C server(11434): $c"

Log '== 14B start'
& node tools/llm-audit.mjs --base http://127.0.0.1:11434/v1 --native --models qwen2.5:14b `
  --limit 200 --conc 4 --no-think --no-json --set $set --out $out 2>&1 |
  Select-String -Pattern '题集|调用成功' | ForEach-Object { Log $_.Line }
Log '== 14B done'

Log '== 35B-A3B start'
& node tools/llm-audit.mjs --base http://127.0.0.1:11434/v1 --native --models qwen3.6-35b-a3b:latest `
  --limit 200 --conc 2 --no-think --no-json --set $set --out $out 2>&1 |
  Select-String -Pattern '题集|调用成功' | ForEach-Object { Log $_.Line }
Log '== 35B-A3B done'

# D 盘模型服务：11435（27B）
$env:OLLAMA_MODELS = 'D:\AI\Models\ollama'
$env:OLLAMA_HOST = '127.0.0.1:11435'
Start-Process -FilePath (Join-Path $env:LOCALAPPDATA 'Programs\Ollama\ollama.exe') -ArgumentList 'serve' `
  -WindowStyle Hidden -RedirectStandardOutput "$env:TEMP\ollama-11435.log" -RedirectStandardError "$env:TEMP\ollama-11435.err"
Start-Sleep -Seconds 8
$d = try { (Invoke-WebRequest 'http://127.0.0.1:11435/api/tags' -TimeoutSec 6 -UseBasicParsing).StatusCode } catch { 0 }
Log "D server(11435): $d"

if ($d -eq 200) {
  Log '== 27B start'
  & node tools/llm-audit.mjs --base http://127.0.0.1:11435/v1 --native --models qwen3.6:27b-q4_K_M `
    --limit 200 --conc 2 --no-think --no-json --set $set --out $out 2>&1 |
    Select-String -Pattern '题集|调用成功' | ForEach-Object { Log $_.Line }
  Log '== 27B done'
} else {
  Log '== 27B skipped (D server down)'
}
Log 'ALL DONE'
