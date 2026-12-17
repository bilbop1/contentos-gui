param([switch]$Submit)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class DeskPresence {
    [StructLayout(LayoutKind.Sequential)] struct LastInput { public uint size, time; }
    [StructLayout(LayoutKind.Sequential)] struct Rect { public int left, top, right, bottom; }
    [StructLayout(LayoutKind.Sequential)] struct Monitor { public int size; public Rect bounds, work; public int flags; }
    [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LastInput input);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hwnd, out Rect rect);
    [DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr hwnd, uint flags);
    [DllImport("user32.dll")] static extern bool GetMonitorInfo(IntPtr monitor, ref Monitor info);
    [DllImport("shell32.dll")] static extern int SHQueryUserNotificationState(out int state);
    public static uint Idle() {
        var last = new LastInput { size = 8 };
        if (!GetLastInputInfo(ref last)) return uint.MaxValue;
        return unchecked((uint)Environment.TickCount - last.time) / 1000;
    }
    public static string Classify(int state, bool foreground, bool measured, bool covers) {
        if (!foreground) return "suppressed";
        if (state == 3 || state == 4) return "fullscreen";
        if ((state != 2 && state != 5) || !measured) return "suppressed";
        // Some borderless games still report ACCEPTS_NOTIFICATIONS.
        return covers ? "fullscreen" : "available";
    }
    public static string Status() {
        int state;
        if (SHQueryUserNotificationState(out state) != 0) return "suppressed";
        var window = GetForegroundWindow();
        var monitor = new Monitor { size = 40 };
        Rect r = new Rect();
        bool foreground = window != IntPtr.Zero;
        bool measured = foreground && GetWindowRect(window, out r) &&
            GetMonitorInfo(MonitorFromWindow(window, 2), ref monitor);
        var b = monitor.bounds;
        return Classify(state, foreground, measured,
            r.left <= b.left && r.top <= b.top && r.right >= b.right && r.bottom >= b.bottom);
    }
}
"@
$idle = [DeskPresence]::Idle()
$status = [DeskPresence]::Status()
if (!$Submit) {
    @{ idle = $idle; fullscreen = $status -eq 'fullscreen'; suppressed = $status -eq 'suppressed' } | ConvertTo-Json -Compress
    return
}
if ($status -ne 'available' -or $idle -ge 300) { exit 2 }
[Console]::InputEncoding = [Text.Encoding]::UTF8
$data = [Console]::In.ReadToEnd() | ConvertFrom-Json
$null = [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]
$null = [Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime]
$doc = New-Object Windows.Data.Xml.Dom.XmlDocument
$doc.LoadXml($data.xml)
$toast = [Windows.UI.Notifications.ToastNotification]::new($doc)
$toast.ExpirationTime = [DateTimeOffset]::Now.AddMinutes(2)
$toast.Tag = 'content-review'
$app = (Get-StartApps | Where-Object { $_.Name -eq 'Windows PowerShell' } | Select-Object -First 1).AppID
if (!$app) { throw 'No registered toast sender.' }
$notifier = [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($app)
if ($notifier.Setting.ToString() -ne 'Enabled') { exit 3 }
if ([DeskPresence]::Status() -ne 'available' -or [DeskPresence]::Idle() -ge 300) { exit 2 }
$notifier.Show($toast)
Write-Output 'submitted'
