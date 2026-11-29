param(
  [Parameter(Mandatory=$true)][ValidateSet('shot','focus','paste','enter','send','rect','max','click')][string]$Action,
  [int]$X = 0,
  [int]$Y = 0,
  [string]$Text = '',
  [string]$Out = 'shots\wb.png',
  [int]$WaitMs = 800
)

Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type @'
using System;
using System.Runtime.InteropServices;
public class W {
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern IntPtr SetFocus(IntPtr h);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint dx, uint dy, uint d, IntPtr e);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
}
'@

$p = Get-Process WorkBuddy -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
if (-not $p) { throw "WorkBuddy window not found" }
$h = $p.MainWindowHandle

function Get-Rect {
  $r = New-Object W+RECT
  [void][W]::GetWindowRect($h, [ref]$r)
  return $r
}

switch ($Action) {
  'rect' {
    $r = Get-Rect
    "hwnd=$h title=$($p.MainWindowTitle) rect=$($r.Left),$($r.Top),$($r.Right),$($r.Bottom) size=$($r.Right-$r.Left)x$($r.Bottom-$r.Top)"
  }
  'max' {
    [void][W]::ShowWindow($h, 3)
    [void][W]::BringWindowToTop($h)
    [void][W]::SetForegroundWindow($h)
    Start-Sleep -Milliseconds $WaitMs
    $r = Get-Rect
    "maximized rect=$($r.Left),$($r.Top),$($r.Right),$($r.Bottom)"
  }
  'focus' {
    [void][W]::ShowWindow($h, 9)
    [void][W]::BringWindowToTop($h)
    [void][W]::SetForegroundWindow($h)
    Start-Sleep -Milliseconds $WaitMs
    "focused hwnd=$h"
  }
  'paste' {
    Set-Clipboard -Value $Text
    [void][W]::SetForegroundWindow($h)
    Start-Sleep -Milliseconds 200
    [System.Windows.Forms.SendKeys]::SendWait('^v')
    Start-Sleep -Milliseconds $WaitMs
    "pasted $($Text.Length) chars"
  }
  'enter' {
    [void][W]::SetForegroundWindow($h)
    Start-Sleep -Milliseconds 150
    [System.Windows.Forms.SendKeys]::SendWait('{ENTER}')
    Start-Sleep -Milliseconds $WaitMs
    "enter sent"
  }
  'send' {
    [void][W]::ShowWindow($h, 9)
    [void][W]::BringWindowToTop($h)
    [void][W]::SetForegroundWindow($h)
    Start-Sleep -Milliseconds 300
    Set-Clipboard -Value $Text
    [System.Windows.Forms.SendKeys]::SendWait('^v')
    Start-Sleep -Milliseconds 400
    [System.Windows.Forms.SendKeys]::SendWait('{ENTER}')
    "sent $($Text.Length) chars"
  }
  'click' {
    $r = Get-Rect
    $absX = $r.Left + $X; $absY = $r.Top + $Y
    [void][W]::ShowWindow($h, 9)
    [void][W]::SetForegroundWindow($h)
    Start-Sleep -Milliseconds 250
    [void][W]::SetCursorPos($absX, $absY)
    Start-Sleep -Milliseconds 120
    [W]::mouse_event(0x0002, 0, 0, 0, [IntPtr]::Zero)
    [W]::mouse_event(0x0004, 0, 0, 0, [IntPtr]::Zero)
    Start-Sleep -Milliseconds 400
    "clicked window($X,$Y) -> screen($absX,$absY)"
  }
  'shot' {
    $r = Get-Rect
    $w = $r.Right - $r.Left; $hh = $r.Bottom - $r.Top
    $bmp = New-Object System.Drawing.Bitmap($w, $hh)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.CopyFromScreen($r.Left, $r.Top, 0, 0, $bmp.Size)
    $dir = Split-Path -Parent $Out
    if ($dir -and -not (Test-Path $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
    $full = Join-Path (Get-Location) $Out
    $bmp.Save($full, [System.Drawing.Imaging.ImageFormat]::Png)
    $g.Dispose(); $bmp.Dispose()
    "saved $full ($w x $hh)"
  }
}
