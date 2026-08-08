$ErrorActionPreference = "Stop"
[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms
Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class RemoteDeskNative {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint dx, uint dy, uint data, UIntPtr extraInfo);
  [DllImport("user32.dll")] public static extern void keybd_event(byte virtualKey, byte scanCode, uint flags, UIntPtr extraInfo);
}
"@

function Send-Result($payload) {
  [Console]::Out.WriteLine(($payload | ConvertTo-Json -Compress -Depth 5))
  [Console]::Out.Flush()
}

while (($line = [Console]::In.ReadLine()) -ne $null) {
  try {
    $request = $line | ConvertFrom-Json
    if ($request.action -eq "capture") {
      $bounds = [System.Windows.Forms.SystemInformation]::VirtualScreen
      $bitmap = [System.Drawing.Bitmap]::new($bounds.Width, $bounds.Height)
      $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
      $graphics.CopyFromScreen($bounds.X, $bounds.Y, 0, 0, $bounds.Size)
      $stream = [System.IO.MemoryStream]::new()
      $codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object MimeType -eq "image/jpeg"
      $parameters = [System.Drawing.Imaging.EncoderParameters]::new(1)
      $quality = [Math]::Max(20, [Math]::Min(90, [int]$request.quality))
      $parameters.Param[0] = [System.Drawing.Imaging.EncoderParameter]::new([System.Drawing.Imaging.Encoder]::Quality, [long]$quality)
      $bitmap.Save($stream, $codec, $parameters)
      Send-Result @{ id = $request.id; ok = $true; data = [Convert]::ToBase64String($stream.ToArray()) }
      $parameters.Dispose()
      $stream.Dispose()
      $graphics.Dispose()
      $bitmap.Dispose()
      continue
    }
    if ($request.action -eq "mouse_move") {
      $bounds = [System.Windows.Forms.SystemInformation]::VirtualScreen
      $x = $bounds.X + [Math]::Round([Math]::Max(0, [Math]::Min(1, [double]$request.x)) * ($bounds.Width - 1))
      $y = $bounds.Y + [Math]::Round([Math]::Max(0, [Math]::Min(1, [double]$request.y)) * ($bounds.Height - 1))
      [RemoteDeskNative]::SetCursorPos($x, $y) | Out-Null
      Send-Result @{ id = $request.id; ok = $true }
      continue
    }
    if ($request.action -eq "mouse_button") {
      $flags = @{ left_down = 2; left_up = 4; right_down = 8; right_up = 16; middle_down = 32; middle_up = 64 }
      $key = "$($request.button)_$($request.state)"
      if (-not $flags.ContainsKey($key)) { throw "Unsupported mouse button" }
      [RemoteDeskNative]::mouse_event([uint32]$flags[$key], 0, 0, 0, [UIntPtr]::Zero)
      Send-Result @{ id = $request.id; ok = $true }
      continue
    }
    if ($request.action -eq "key") {
      $flag = if ($request.state -eq "up") { 2 } else { 0 }
      [RemoteDeskNative]::keybd_event([byte]$request.vk, 0, [uint32]$flag, [UIntPtr]::Zero)
      Send-Result @{ id = $request.id; ok = $true }
      continue
    }
    throw "Unsupported native action"
  } catch {
    $requestId = if ($null -ne $request) { $request.id } else { $null }
    Send-Result @{ id = $requestId; ok = $false; error = $_.Exception.Message }
  }
}
