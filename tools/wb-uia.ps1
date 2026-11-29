param([string]$Action = 'probe', [string]$Text = '')

Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes

$p = Get-Process WorkBuddy -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
if (-not $p) { throw "WorkBuddy window not found" }
$root = [System.Windows.Automation.AutomationElement]::FromHandle($p.MainWindowHandle)
"root=$($root.Current.Name) class=$($root.Current.ClassName) rect=$($root.Current.BoundingRectangle)"

$cond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::IsEnabledProperty, $true)
$all = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
"descendants=$($all.Count)"

$edits = @()
$buttons = @()
foreach ($e in $all) {
  $ct = $e.Current.ControlType.ProgrammaticName
  if ($ct -eq 'ControlType.Edit') { $edits += $e }
  if ($ct -eq 'ControlType.Button') { $buttons += $e }
}
"edits=$($edits.Count) buttons=$($buttons.Count)"
$i = 0
foreach ($e in $edits) {
  $i++
  "EDIT#$i name='$($e.Current.Name)' auto='$($e.Current.AutomationId)' rect=$($e.Current.BoundingRectangle)"
}
$j = 0
foreach ($e in $buttons) {
  $j++
  if ($j -le 25) { "BTN#$j name='$($e.Current.Name)' auto='$($e.Current.AutomationId)' rect=$($e.Current.BoundingRectangle)" }
}

if ($Action -eq 'type' -and $edits.Count -gt 0) {
  $target = $edits[0]
  $vp = $null
  if ($target.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$vp)) {
    $vp.SetValue($Text)
    "value set ($($Text.Length) chars)"
  } else {
    "ValuePattern not supported"
  }
}
