// Soleth's small Windows helper (replaces a PowerShell process that used ~65 MB; this uses a few MB).
// Built at "npm run build" with the C# compiler that ships with Windows (.NET Framework 4).
//
// Tells Soleth which window is in front, the moment it changes (a Windows event, no polling for that),
// plus its title, app name, where it is on screen, and whether it is a real full-screen app.
// A slow check every 2 s catches title changes (a new browser tab) and full screen starting in the same window.
// Nothing is captured or saved. On request it also presses Ctrl+C (for "ask about selected text").
//
// Output (stdout), one JSON object per line:
//   {"type":"fg","title":"…","proc":"chrome","full":false,"x":0,"y":0,"w":1920,"h":1080}
//   {"type":"copied"}
// Input (stdin), one command per line: "now" (report the window in front again), "copy" (press Ctrl+C once
// the shortcut's keys are released). The helper exits when Soleth closes its stdin (so it never outlives Soleth).
//
// Also, as "glance-helper.exe hook RULES-FILE": Claude Code's PreToolUse hook in Spaces. It reads the step Claude Code
// is about to run (JSON on stdin) and, when the command matches one of Soleth's red rules (written by Soleth into
// RULES-FILE, one "flags<TAB>pattern<TAB>why" per line), tells Claude Code to ask the user first, even in auto mode.
// If it can't check (no rules, unreadable input), it asks too.
using System;
using System.Collections.Generic;
using System.IO;
using System.Text.RegularExpressions;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

static class GlanceHelper {
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr h, uint f);
  [DllImport("user32.dll")] static extern bool GetMonitorInfo(IntPtr m, ref MONITORINFO i);
  [DllImport("shell32.dll")] static extern int SHQueryUserNotificationState(out int state);
  [DllImport("user32.dll")] static extern IntPtr SetWinEventHook(uint min, uint max, IntPtr mod, WinEventProc proc, uint pid, uint tid, uint flags);
  [DllImport("user32.dll")] static extern int GetMessage(out MSG m, IntPtr h, uint min, uint max);
  [DllImport("user32.dll")] static extern bool TranslateMessage(ref MSG m);
  [DllImport("user32.dll")] static extern IntPtr DispatchMessage(ref MSG m);
  [DllImport("user32.dll")] static extern UIntPtr SetTimer(IntPtr h, UIntPtr id, uint ms, IntPtr fn);
  [DllImport("user32.dll")] static extern bool PostThreadMessage(uint tid, uint msg, UIntPtr w, IntPtr l);
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] static extern short GetAsyncKeyState(int vk);
  [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  [DllImport("kernel32.dll")] static extern bool SetProcessWorkingSetSize(IntPtr p, IntPtr min, IntPtr max);
  delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h, int i);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int a, out RECT r, int size);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int a, out int v, int size);
  [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr v);
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();

  [StructLayout(LayoutKind.Sequential)] struct RECT { public int L, T, R, B; }
  [StructLayout(LayoutKind.Sequential)] struct MONITORINFO { public int cbSize; public RECT rcMonitor; public RECT rcWork; public uint dwFlags; }
  [StructLayout(LayoutKind.Sequential)] struct MSG { public IntPtr hwnd; public uint message; public UIntPtr wParam; public IntPtr lParam; public uint time; public int x, y; }
  delegate void WinEventProc(IntPtr hook, uint ev, IntPtr hwnd, int obj, int child, uint thread, uint time);

  const uint EVENT_SYSTEM_FOREGROUND = 3, WINEVENT_OUTOFCONTEXT = 0, WM_TIMER = 0x113, WM_APP = 0x8000;
  static readonly object outLock = new object();
  static string last = "";
  static uint mainThread;
  static WinEventProc hookProc; // kept alive so the garbage collector never frees the callback

  static void Send(string json) {
    lock (outLock) { Console.Out.Write(json + "\n"); Console.Out.Flush(); }
  }
  static string Esc(string s) {
    var b = new StringBuilder(s.Length + 8);
    foreach (char c in s) {
      if (c == '"' || c == '\\') { b.Append('\\').Append(c); }
      else if (c < 0x20) { b.Append("\\u").Append(((int)c).ToString("x4")); }
      else b.Append(c);
    }
    return b.ToString();
  }

  // The window in front, as one JSON line. force = report even if nothing changed.
  static void Report(bool force, string via) {
    try {
      IntPtr h = GetForegroundWindow();
      var sb = new StringBuilder(512);
      GetWindowText(h, sb, 512);
      uint pid; GetWindowThreadProcessId(h, out pid);
      string name = "";
      try { using (var p = Process.GetProcessById((int)pid)) name = p.ProcessName; } catch { }
      RECT r; GetWindowRect(h, out r);
      var mi = new MONITORINFO(); mi.cbSize = Marshal.SizeOf(typeof(MONITORINFO));
      GetMonitorInfo(MonitorFromWindow(h, 2), ref mi);
      // Real full screen (films, games, presentations) according to Windows itself, the same check it uses to
      // hold back notifications. A maximized window is not full screen, even with an auto-hiding taskbar.
      int q = 0; SHQueryUserNotificationState(out q);
      bool covers = r.L <= mi.rcMonitor.L && r.T <= mi.rcMonitor.T && r.R >= mi.rcMonitor.R && r.B >= mi.rcMonitor.B;
      bool full = name != "explorer" && covers && (q == 2 || q == 3 || q == 4);
      string line = "{\"type\":\"fg\",\"title\":\"" + Esc(sb.ToString()) + "\",\"proc\":\"" + Esc(name) + "\",\"full\":" + (full ? "true" : "false") +
        ",\"x\":" + r.L + ",\"y\":" + r.T + ",\"w\":" + (r.R - r.L) + ",\"h\":" + (r.B - r.T) + "}";
      if (force || line != last) { last = line; Send(line.Substring(0, line.Length - 1) + ",\"via\":\"" + via + "\"}"); }
    } catch { }
  }

  // Ctrl+C in the app in front, once you've let go of the shortcut's keys (at most ~1.6 s).
  static void Copy() {
    int[] mods = { 0x10, 0x11, 0x12, 0x5B, 0x5C }; // Shift, Ctrl, Alt, left/right Windows key
    for (int i = 0; i < 40; i++) {
      bool down = false;
      foreach (int vk in mods) if ((GetAsyncKeyState(vk) & 0x8000) != 0) down = true;
      if (!down) break;
      Thread.Sleep(40);
    }
    keybd_event(0x11, 0, 0, UIntPtr.Zero);        // Ctrl down
    keybd_event(0x43, 0, 0, UIntPtr.Zero);        // C down
    keybd_event(0x43, 0, 2, UIntPtr.Zero);        // C up
    keybd_event(0x11, 0, 2, UIntPtr.Zero);        // Ctrl up
    Send("{\"type\":\"copied\"}");
  }

  // Every visible app window, front to back, with its real frame on screen (physical pixels). For "capture a window".
  // "shot X Y W H FILE": that part of the screen (real pixels) as a JPEG file, then {"type":"shot","ok":true}.
  // Done here, outside Soleth, so taking Soleth's look never blocks Soleth's main thread (which would hold up the
  // mouse and keyboard while Soleth's click-through window waits on it). Windows marked "exclude from capture"
  // (Soleth, while it looks) stay out of the picture.
  static void Shot(string args) {
    try {
      var p = args.Split(new[] { ' ' }, 5);
      int x = int.Parse(p[0]), y = int.Parse(p[1]), w = int.Parse(p[2]), h = int.Parse(p[3]);
      using (var bmp = new System.Drawing.Bitmap(w, h, System.Drawing.Imaging.PixelFormat.Format24bppRgb)) {
        using (var g = System.Drawing.Graphics.FromImage(bmp)) g.CopyFromScreen(x, y, 0, 0, new System.Drawing.Size(w, h), System.Drawing.CopyPixelOperation.SourceCopy);
        System.Drawing.Imaging.ImageCodecInfo jpg = null;
        foreach (var c in System.Drawing.Imaging.ImageCodecInfo.GetImageEncoders()) if (c.MimeType == "image/jpeg") jpg = c;
        var ps = new System.Drawing.Imaging.EncoderParameters(1);
        ps.Param[0] = new System.Drawing.Imaging.EncoderParameter(System.Drawing.Imaging.Encoder.Quality, 92L);
        bmp.Save(p[4], jpg, ps);
      }
      Send("{\"type\":\"shot\",\"ok\":true}");
    } catch (Exception e) { Send("{\"type\":\"shot\",\"ok\":false,\"error\":\"" + Esc(e.Message) + "\"}"); }
  }

  /* ---------- Screen hands: what Soleth does on the screen when the user allowed it ----------
     All positions are real pixels. Each command answers {"type":"act","ok":…,"proc":"…","title":"…"} with the
     window in front afterwards, so Soleth can check where things went. GLANCE_HANDS_DRY=1 (tests) only reports. */
  [DllImport("user32.dll")] static extern uint SendInput(uint n, INPUT[] inputs, int size);
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] static extern bool AttachThreadInput(uint a, uint b, bool attach);
  // the window (or one of its own dialogs) is the one in front
  static bool InFront(IntPtr w) {
    IntPtr f = GetForegroundWindow(); if (f == w) return true; if (f == IntPtr.Zero) return false;
    return GetAncestor(f, 3) == w; // GA_ROOTOWNER: a dialog that belongs to it
  }
  [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx, dy; public uint mouseData, dwFlags, time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort wVk, wScan; public uint dwFlags, time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Explicit)] struct INPUTU { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public INPUTU u; }
  static readonly bool dry = Environment.GetEnvironmentVariable("GLANCE_HANDS_DRY") == "1";

  static INPUT Mouse(uint flags, uint data) { var i = new INPUT(); i.type = 0; i.u.mi.dwFlags = flags; i.u.mi.mouseData = data; return i; }
  static INPUT Key(ushort vk, ushort scan, uint flags) { var i = new INPUT(); i.type = 1; i.u.ki.wVk = vk; i.u.ki.wScan = scan; i.u.ki.dwFlags = flags; return i; }
  static bool inputRefused = false;
  static void Put(params INPUT[] a) { if (!dry && SendInput((uint)a.Length, a, Marshal.SizeOf(typeof(INPUT))) != a.Length) inputRefused = true; }

  static string Front() {
    IntPtr h = GetForegroundWindow();
    var sb = new StringBuilder(512); GetWindowText(h, sb, 512);
    uint pid; GetWindowThreadProcessId(h, out pid);
    string name = ""; try { using (var p = Process.GetProcessById((int)pid)) name = p.ProcessName; } catch { }
    return "\"proc\":\"" + Esc(name) + "\",\"title\":\"" + Esc(sb.ToString()) + "\"";
  }
  static void Acted(bool ok, string note) {
    if (inputRefused) { ok = false; note = "Windows refused the mouse or keyboard input (the window in front may be running as administrator)"; inputRefused = false; }
    Thread.Sleep(dry ? 0 : 180);
    Send("{\"type\":\"act\",\"ok\":" + (ok ? "true" : "false") + ",\"note\":\"" + Esc(note) + "\"," + Front() + "}");
  }

  static readonly System.Collections.Generic.Dictionary<string, ushort> VK = new System.Collections.Generic.Dictionary<string, ushort> {
    {"enter",0x0D},{"return",0x0D},{"tab",0x09},{"esc",0x1B},{"escape",0x1B},{"backspace",0x08},{"delete",0x2E},{"del",0x2E},{"insert",0x2D},
    {"up",0x26},{"down",0x28},{"left",0x25},{"right",0x27},{"home",0x24},{"end",0x23},{"pageup",0x21},{"pagedown",0x22},{"space",0x20},
    {"ctrl",0x11},{"control",0x11},{"shift",0x10},{"alt",0x12},{"win",0x5B},{"windows",0x5B},{"menu",0x5D},{"printscreen",0x2C} };
  static readonly System.Collections.Generic.HashSet<ushort> EXT = new System.Collections.Generic.HashSet<ushort> { 0x2E, 0x2D, 0x26, 0x28, 0x25, 0x27, 0x24, 0x23, 0x21, 0x22, 0x5B, 0x5D };
  static ushort VkOf(string k) {
    ushort v; if (VK.TryGetValue(k, out v)) return v;
    if (k.Length >= 2 && k[0] == 'f') { int n; if (int.TryParse(k.Substring(1), out n) && n >= 1 && n <= 24) return (ushort)(0x6F + n); }
    if (k.Length == 1) { char c = char.ToUpperInvariant(k[0]); if ((c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9')) return c; }
    return 0;
  }

  static void Hands(string cmd) {
    try {
      var p = cmd.Split(new[] { ' ' }, 2); string verb = p[0], rest = p.Length > 1 ? p[1] : "";
      if (verb == "click") { // click X Y left|right|middle COUNT
        var a = rest.Split(' '); int x = int.Parse(a[0]), y = int.Parse(a[1]); string b = a.Length > 2 ? a[2] : "left"; int n = a.Length > 3 ? int.Parse(a[3]) : 1;
        uint down = b == "right" ? 0x8u : b == "middle" ? 0x20u : 0x2u, up = down * 2;
        if (!dry) SetCursorPos(x, y);
        Thread.Sleep(60);
        for (int i = 0; i < n; i++) { Put(Mouse(down, 0), Mouse(up, 0)); Thread.Sleep(70); }
        Acted(true, "click " + x + "," + y + " " + b + " x" + n);
      } else if (verb == "scroll") { // scroll X Y NOTCHES (+ up, - down)
        var a = rest.Split(' '); int x = int.Parse(a[0]), y = int.Parse(a[1]), n = int.Parse(a[2]);
        if (!dry) SetCursorPos(x, y);
        Thread.Sleep(40);
        Put(Mouse(0x0800, (uint)(n * 120)));
        Acted(true, "scroll " + x + "," + y + " " + n);
      } else if (verb == "type") { // type FILE (UTF-8 text)
        string t = System.IO.File.ReadAllText(rest, Encoding.UTF8);
        foreach (char c in t) {
          if (c == '\r') continue;
          if (c == '\n') Put(Key(0x0D, 0, 0), Key(0x0D, 0, 2));
          else if (c == '\t') Put(Key(0x09, 0, 0), Key(0x09, 0, 2));
          else Put(Key(0, c, 4), Key(0, c, 4 | 2));
          Thread.Sleep(4);
        }
        Acted(true, "typed " + t.Length + " characters");
      } else if (verb == "keys") { // keys ctrl+shift+t
        var ks = rest.ToLowerInvariant().Replace(" ", "").Split('+'); var vks = new System.Collections.Generic.List<ushort>();
        foreach (var k in ks) { ushort v = VkOf(k); if (v == 0) { Acted(false, "unknown key: " + k); return; } vks.Add(v); }
        foreach (var v in vks) Put(Key(v, 0, EXT.Contains(v) ? 1u : 0u));
        for (int i = vks.Count - 1; i >= 0; i--) Put(Key(vks[i], 0, (EXT.Contains(vks[i]) ? 1u : 0u) | 2u));
        Acted(true, "keys " + rest);
      } else if (verb == "focus") { // focus part of a window title
        string want = rest.ToLowerInvariant(); IntPtr found = IntPtr.Zero;
        EnumWindows((h, l) => {
          if (!IsWindowVisible(h)) return true;
          var t = new StringBuilder(256); GetWindowText(h, t, 256);
          if (t.Length > 0 && t.ToString().ToLowerInvariant().Contains(want)) { found = h; return false; }
          return true;
        }, IntPtr.Zero);
        if (found == IntPtr.Zero) { Acted(false, "no window with that title"); return; }
        if (dry || uiNoInput) { Acted(true, "focus"); return; }
        if (InFront(found) && !IsIconic(found)) { Acted(true, "focus: already in front"); return; } // nothing pressed
        if (IsIconic(found)) ShowWindow(found, 9);
        string via = "direct";
        if (!SetForegroundWindow(found) || !InFront(found)) {
          // Windows only lets a program bring a window forward right after a key press. F24 is on no keyboard and
          // does nothing (Alt, the usual trick, opens the File/Edit/View menu bar in many apps).
          via = "key"; Put(Key(0x87, 0, 0), Key(0x87, 0, 2)); SetForegroundWindow(found);
          for (int i = 0; i < 8 && !InFront(found); i++) Thread.Sleep(25);
        }
        if (!InFront(found)) { // still not: share the front window's input for a moment, which Windows allows
          via = "attach"; uint p0; uint them = GetWindowThreadProcessId(GetForegroundWindow(), out p0), me = GetCurrentThreadId();
          if (them != 0 && them != me && AttachThreadInput(me, them, true)) { BringWindowToTop(found); SetForegroundWindow(found); AttachThreadInput(me, them, false); }
          for (int i = 0; i < 8 && !InFront(found); i++) Thread.Sleep(25);
        }
        if (!InFront(found)) { Acted(false, "Windows didn't let the window come forward"); return; }
        Acted(true, "focus via " + via);
      } else if (verb == "move") { // move X Y: the pointer onto a spot, nothing pressed (to show which button)
        var a = rest.Split(' '); int x = int.Parse(a[0]), y = int.Parse(a[1]);
        if (!dry && !uiNoInput) SetCursorPos(x, y);
        Acted(true, "move " + x + "," + y);
      } else if (verb == "front") Acted(true, "front");
      else Acted(false, "unknown command");
    } catch (Exception e) { Acted(false, e.Message); }
  }


  /* ---------- The screen as a list: the buttons, fields, menus and links of the app in front ----------
     Read with Windows UI Automation (what screen readers use), so an AI can say "press 9" instead of guessing a
     position in a picture. All the app's windows count (its dialogs and open menus too). Each item keeps its
     element here, so acting on a number is exact; before acting it checks the item is still there with the same
     name. Everything runs on its own thread with a time limit: an app that hangs never holds up the helper.
       "ui list"            -> {"type":"ui","ok":true,"proc":"…","title":"…","items":[{"n":1,"role":"button","name":"Save",…}]}
       "ui act N press"     -> {"type":"act",…}  (press a button / menu item / link / tab / checkbox / list item)
       "ui act N set FILE"  -> {"type":"act",…}  (put the text in FILE into a field; it reads it back to check)
       "ui act N focus"     -> {"type":"act",…}
     Password fields are listed as such but never typed into. GLANCE_HANDS_DRY=1 (tests) only checks and reports. */
  static System.Collections.Generic.List<System.Windows.Automation.AutomationElement> uiEls = new System.Collections.Generic.List<System.Windows.Automation.AutomationElement>();
  static System.Collections.Generic.List<string> uiNames = new System.Collections.Generic.List<string>();
  static readonly System.Windows.Automation.ControlType[] UI_TYPES = {
    System.Windows.Automation.ControlType.Button, System.Windows.Automation.ControlType.CheckBox, System.Windows.Automation.ControlType.ComboBox,
    System.Windows.Automation.ControlType.Edit, System.Windows.Automation.ControlType.Hyperlink, System.Windows.Automation.ControlType.ListItem,
    System.Windows.Automation.ControlType.MenuItem, System.Windows.Automation.ControlType.RadioButton, System.Windows.Automation.ControlType.Slider,
    System.Windows.Automation.ControlType.Spinner, System.Windows.Automation.ControlType.SplitButton, System.Windows.Automation.ControlType.TabItem,
    System.Windows.Automation.ControlType.TreeItem, System.Windows.Automation.ControlType.Document };
  const int UI_MAX = 180;

  static void Ui(string cmd) {
    bool isList = cmd.StartsWith("list");
    string result = null;
    var t = new Thread(() => {
      try { result = isList ? UiList(cmd.Length > 5 ? cmd.Substring(5).Trim() : "") : UiAct(cmd.Substring(4)); }
      catch (Exception e) { result = isList ? "{\"type\":\"ui\",\"ok\":false,\"note\":\"" + Esc(e.Message) + "\"}" : ActLine(false, e.Message); }
    });
    t.IsBackground = true; t.SetApartmentState(ApartmentState.MTA); t.Start();
    if (!t.Join(isList ? 3500 : 5000)) result = isList ? "{\"type\":\"ui\",\"ok\":false,\"note\":\"the app didn't answer in time\"}" : ActLine(false, "the app didn't answer in time");
    Send(result);
  }
  static string ActLine(bool ok, string note) { return "{\"type\":\"act\",\"ok\":" + (ok ? "true" : "false") + ",\"note\":\"" + Esc(note) + "\"," + Front() + "}"; }
  static string Role(System.Windows.Automation.ControlType ct) {
    string n = ct.ProgrammaticName; int i = n.IndexOf('.'); n = i >= 0 ? n.Substring(i + 1) : n;
    var b = new StringBuilder(); foreach (char c in n) { if (char.IsUpper(c) && b.Length > 0) b.Append(' '); b.Append(char.ToLowerInvariant(c)); }
    return b.ToString();
  }
  static string Clip(string s, int n) { s = (s ?? "").Replace('\n', ' ').Replace('\r', ' ').Trim(); return s.Length > n ? s.Substring(0, n) + "…" : s; }

  static readonly bool uiOffscreenToo = Environment.GetEnvironmentVariable("GLANCE_UI_OFFSCREEN") == "1"; // (tests: their windows sit off the screen)
  static readonly bool uiNoInput = Environment.GetEnvironmentVariable("GLANCE_UI_NOINPUT") == "1"; // (tests: never the real mouse or keyboard)
  static string UiList(string title) {
    IntPtr fg = GetForegroundWindow();
    if (title.Length > 0) { // a window by part of its title, without bringing it forward
      string wantT = title.ToLowerInvariant(); IntPtr found = IntPtr.Zero;
      EnumWindows((h, l) => {
        if (!IsWindowVisible(h)) return true;
        var t = new StringBuilder(256); GetWindowText(h, t, 256);
        if (t.Length > 0 && t.ToString().ToLowerInvariant().Contains(wantT)) { found = h; return false; }
        return true;
      }, IntPtr.Zero);
      if (found == IntPtr.Zero) return "{\"type\":\"ui\",\"ok\":false,\"note\":\"no window with that title\"}";
      fg = found;
    }
    var wt = new StringBuilder(256); GetWindowText(fg, wt, 256);
    uint pid; GetWindowThreadProcessId(fg, out pid);
    var cr = new System.Windows.Automation.CacheRequest();
    cr.Add(System.Windows.Automation.AutomationElement.NameProperty);
    cr.Add(System.Windows.Automation.AutomationElement.ControlTypeProperty);
    cr.Add(System.Windows.Automation.AutomationElement.BoundingRectangleProperty);
    cr.Add(System.Windows.Automation.AutomationElement.IsOffscreenProperty);
    cr.Add(System.Windows.Automation.AutomationElement.IsEnabledProperty);
    cr.Add(System.Windows.Automation.AutomationElement.HasKeyboardFocusProperty);
    cr.Add(System.Windows.Automation.AutomationElement.IsPasswordProperty);
    cr.Add(System.Windows.Automation.ValuePattern.ValueProperty);
    cr.Add(System.Windows.Automation.TogglePattern.ToggleStateProperty);
    cr.Add(System.Windows.Automation.SelectionItemPattern.IsSelectedProperty);
    cr.Add(System.Windows.Automation.ExpandCollapsePattern.ExpandCollapseStateProperty);
    cr.AutomationElementMode = System.Windows.Automation.AutomationElementMode.Full;
    var conds = new System.Windows.Automation.Condition[UI_TYPES.Length];
    for (int i = 0; i < UI_TYPES.Length; i++) conds[i] = new System.Windows.Automation.PropertyCondition(System.Windows.Automation.AutomationElement.ControlTypeProperty, UI_TYPES[i]);
    var want = new System.Windows.Automation.OrCondition(conds);
    // the app's windows: the one in front first, then its other windows (dialogs, open menus)
    var tops = new System.Collections.Generic.List<System.Windows.Automation.AutomationElement>();
    try { tops.Add(System.Windows.Automation.AutomationElement.FromHandle(fg)); } catch { }
    try {
      var mine = System.Windows.Automation.AutomationElement.RootElement.FindAll(System.Windows.Automation.TreeScope.Children,
        new System.Windows.Automation.PropertyCondition(System.Windows.Automation.AutomationElement.ProcessIdProperty, (int)pid));
      foreach (System.Windows.Automation.AutomationElement w in mine) { bool dup = false; if (!BelongsTo(new IntPtr(w.Current.NativeWindowHandle), fg)) continue; foreach (var t in tops) if (System.Windows.Automation.Automation.Compare(t, w)) dup = true; if (!dup) tops.Add(w); }
    } catch { }
    var items = new System.Collections.Generic.List<Tuple<System.Windows.Automation.AutomationElement, string, double, double>>();
    int more = 0;
    foreach (var top in tops) {
      System.Windows.Automation.AutomationElementCollection found;
      try { using (cr.Activate()) found = top.FindAll(System.Windows.Automation.TreeScope.Descendants, want); } catch { continue; }
      foreach (System.Windows.Automation.AutomationElement e in found) {
        try {
          if (!uiOffscreenToo && (bool)e.GetCachedPropertyValue(System.Windows.Automation.AutomationElement.IsOffscreenProperty)) continue;
          var r = (System.Windows.Rect)e.GetCachedPropertyValue(System.Windows.Automation.AutomationElement.BoundingRectangleProperty);
          if (r.IsEmpty || r.Width < 2 || r.Height < 2) continue;
          var ct = (System.Windows.Automation.ControlType)e.GetCachedPropertyValue(System.Windows.Automation.AutomationElement.ControlTypeProperty);
          string name = Clip((string)e.GetCachedPropertyValue(System.Windows.Automation.AutomationElement.NameProperty), 80);
          bool field = ct == System.Windows.Automation.ControlType.Edit || ct == System.Windows.Automation.ControlType.Document || ct == System.Windows.Automation.ControlType.ComboBox;
          if (name.Length == 0 && !field && ct != System.Windows.Automation.ControlType.Button && ct != System.Windows.Automation.ControlType.CheckBox) continue;
          if (items.Count >= UI_MAX) { more++; continue; }
          var j = new StringBuilder();
          j.Append(",\"role\":\"" + Role(ct) + "\",\"name\":\"" + Esc(name) + "\"");
          bool pw = (bool)e.GetCachedPropertyValue(System.Windows.Automation.AutomationElement.IsPasswordProperty);
          if (pw) j.Append(",\"password\":true");
          else {
            object v = e.GetCachedPropertyValue(System.Windows.Automation.ValuePattern.ValueProperty, true);
            if (v is string && ((string)v).Length > 0 && (string)v != name) j.Append(",\"value\":\"" + Esc(Clip((string)v, 120)) + "\"");
          }
          object tg = e.GetCachedPropertyValue(System.Windows.Automation.TogglePattern.ToggleStateProperty, true);
          if (tg is System.Windows.Automation.ToggleState) j.Append(",\"on\":" + ((System.Windows.Automation.ToggleState)tg == System.Windows.Automation.ToggleState.On ? "true" : "false"));
          object sel = e.GetCachedPropertyValue(System.Windows.Automation.SelectionItemPattern.IsSelectedProperty, true);
          if (sel is bool && (bool)sel) j.Append(",\"selected\":true");
          object ex = e.GetCachedPropertyValue(System.Windows.Automation.ExpandCollapsePattern.ExpandCollapseStateProperty, true);
          if (ex is System.Windows.Automation.ExpandCollapseState && (System.Windows.Automation.ExpandCollapseState)ex == System.Windows.Automation.ExpandCollapseState.Expanded) j.Append(",\"open\":true");
          if (!(bool)e.GetCachedPropertyValue(System.Windows.Automation.AutomationElement.IsEnabledProperty)) j.Append(",\"off\":true");
          if ((bool)e.GetCachedPropertyValue(System.Windows.Automation.AutomationElement.HasKeyboardFocusProperty)) j.Append(",\"focus\":true");
          j.Append(",\"x\":" + (int)r.X + ",\"y\":" + (int)r.Y + ",\"w\":" + (int)r.Width + ",\"h\":" + (int)r.Height);
          items.Add(Tuple.Create(e, name + "\u0001" + j.ToString(), r.Y, r.X));
        } catch { }
      }
    }
    // reading order: top to bottom, then left to right (rows of about 12 px)
    items.Sort((a, b) => { int ya = (int)(a.Item3 / 12), yb = (int)(b.Item3 / 12); return ya != yb ? ya.CompareTo(yb) : a.Item4.CompareTo(b.Item4); });
    uiEls.Clear(); uiNames.Clear();
    var o = new StringBuilder("{\"type\":\"ui\",\"ok\":true," + Front() + ",\"window\":\"" + Esc(wt.ToString()) + "\",\"app\":\"" + Esc(AppName(pid)) + "\",\"more\":" + more + ",\"items\":[");
    for (int i = 0; i < items.Count; i++) {
      int cut = items[i].Item2.IndexOf('\u0001');
      uiEls.Add(items[i].Item1); uiNames.Add(items[i].Item2.Substring(0, cut));
      o.Append(i == 0 ? "" : ",").Append("{\"n\":" + (i + 1) + items[i].Item2.Substring(cut + 1) + "}");
    }
    return o.Append("]}").ToString();
  }

  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h, uint cmd);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h, uint flags);
  // Another window of the same app counts when it belongs to this one (its dialog, an open menu or drop-down),
  // not when it's just another window of that app behind it (a second Explorer or Chrome window).
  static bool BelongsTo(IntPtr h, IntPtr main) {
    if (h == IntPtr.Zero) return false;
    if (GetWindow(h, 4) == main || GetAncestor(h, 3) == main) return true; // owned by it (GW_OWNER, GA_ROOTOWNER)
    var c = new StringBuilder(64); GetClassName(h, c, 64);
    return c.ToString() == "#32768"; // a classic popup menu (it has no owner)
  }
  static string AppName(uint pid) { try { return System.Diagnostics.Process.GetProcessById((int)pid).ProcessName; } catch { return ""; } }
  static string UiAct(string rest) {
    var p = rest.Split(new[] { ' ' }, 3);
    int n = int.Parse(p[0]); string verb = p.Length > 1 ? p[1] : "press";
    if (n < 1 || n > uiEls.Count) return ActLine(false, "there is no item " + n + " in the last list");
    var el = uiEls[n - 1];
    string nameNow;
    try { nameNow = Clip(el.Current.Name, 80); if (el.Current.IsOffscreen && !uiOffscreenToo) return ActLine(false, "item " + n + " is no longer visible"); }
    catch { return ActLine(false, "item " + n + " (" + uiNames[n - 1] + ") is gone: the screen changed"); }
    if (nameNow != uiNames[n - 1]) return ActLine(false, "item " + n + " changed (it was \u201c" + uiNames[n - 1] + "\u201d, now \u201c" + nameNow + "\u201d)");
    if (!el.Current.IsEnabled) return ActLine(false, "item " + n + " is greyed out");
    object pat;
    if (verb == "focus") { if (!dry) el.SetFocus(); return ActLine(true, "focused " + n); }
    if (verb == "set") {
      if (el.Current.IsPassword) return ActLine(false, "that's a password field: Soleth never types there");
      string text = System.IO.File.ReadAllText(p[2], Encoding.UTF8);
      if (dry) return ActLine(true, "would put " + text.Length + " characters into " + n);
      bool done = false;
      if (el.TryGetCurrentPattern(System.Windows.Automation.ValuePattern.Pattern, out pat) && !((System.Windows.Automation.ValuePattern)pat).Current.IsReadOnly) {
        try { ((System.Windows.Automation.ValuePattern)pat).SetValue(text); done = true; } catch { }
      }
      if (!done && uiNoInput) return ActLine(false, "no direct way to fill it (test mode: no typing)");
      if (!done) { // no direct way: click into it, select everything, type
        try { el.SetFocus(); } catch { }
        Thread.Sleep(80);
        Put(Key(0x11, 0, 0), Key(0x41, 0, 0), Key(0x41, 0, 2), Key(0x11, 0, 2));
        foreach (char c in text) { if (c == '\r') continue; if (c == '\n') Put(Key(0x0D, 0, 0), Key(0x0D, 0, 2)); else Put(Key(0, c, 4), Key(0, c, 4 | 2)); Thread.Sleep(3); }
      }
      Thread.Sleep(120);
      try { // read it back
        if (el.TryGetCurrentPattern(System.Windows.Automation.ValuePattern.Pattern, out pat)) {
          string now = ((System.Windows.Automation.ValuePattern)pat).Current.Value ?? "";
          if (!now.Replace("\r", "").Contains(text.Replace("\r", "").Trim())) return ActLine(false, "the field didn't take the text (it shows \u201c" + Clip(now, 60) + "\u201d)");
        }
      } catch { }
      return ActLine(true, "put the text into " + n);
    }
    // press: a button, menu item, link, tab, checkbox or list item, the way it's meant to be used
    if (dry) return ActLine(true, "would press " + n);
    Action press = null;
    if (el.TryGetCurrentPattern(System.Windows.Automation.InvokePattern.Pattern, out pat)) { var ip = (System.Windows.Automation.InvokePattern)pat; press = () => ip.Invoke(); }
    else if (el.TryGetCurrentPattern(System.Windows.Automation.TogglePattern.Pattern, out pat)) { var tp = (System.Windows.Automation.TogglePattern)pat; press = () => tp.Toggle(); }
    else if (el.TryGetCurrentPattern(System.Windows.Automation.SelectionItemPattern.Pattern, out pat)) { var sp = (System.Windows.Automation.SelectionItemPattern)pat; press = () => sp.Select(); }
    else if (el.TryGetCurrentPattern(System.Windows.Automation.ExpandCollapsePattern.Pattern, out pat)) {
      var ec = (System.Windows.Automation.ExpandCollapsePattern)pat;
      press = () => { if (ec.Current.ExpandCollapseState == System.Windows.Automation.ExpandCollapseState.Collapsed) ec.Expand(); else ec.Collapse(); };
    }
    if (press == null && uiNoInput) return ActLine(false, "nothing to press with (test mode: no clicking)");
    if (press == null) { // nothing to call: a real click in its middle
      var r = el.Current.BoundingRectangle;
      SetCursorPos((int)(r.X + r.Width / 2), (int)(r.Y + r.Height / 2)); Thread.Sleep(60);
      Put(Mouse(0x2, 0), Mouse(0x4, 0));
      Thread.Sleep(200);
      return ActLine(true, "clicked " + n);
    }
    // A button that opens a dialog can keep this call waiting until the dialog closes: then it counts as pressed.
    var pt = new Thread(() => { try { press(); } catch { } });
    pt.IsBackground = true; pt.SetApartmentState(ApartmentState.MTA); pt.Start();
    bool returned = pt.Join(1500);
    Thread.Sleep(returned ? 250 : 0);
    return ActLine(true, "pressed " + n + (returned ? "" : " (a window opened)"));
  }

  static void Windows() {
    var sb = new StringBuilder("{\"type\":\"windows\",\"list\":[");
    bool first = true;
    var names = new System.Collections.Generic.Dictionary<uint, string>();
    EnumWindows((h, l) => {
      try {
        if (!IsWindowVisible(h) || IsIconic(h)) return true;
        if ((GetWindowLong(h, -20) & 0x80) != 0) return true; // tool windows (palettes, tray pop-ups)
        int cloaked; if (DwmGetWindowAttribute(h, 14, out cloaked, 4) == 0 && cloaked != 0) return true; // on another desktop, or a hidden store app
        var t = new StringBuilder(256); GetWindowText(h, t, 256);
        if (t.Length == 0) return true;
        var c = new StringBuilder(64); GetClassName(h, c, 64);
        string cls = c.ToString();
        if (cls == "Progman" || cls == "WorkerW" || cls == "Shell_TrayWnd") return true; // the desktop and the taskbar
        RECT r; if (DwmGetWindowAttribute(h, 9, out r, 16) != 0) GetWindowRect(h, out r); // without the invisible resize border
        if (r.R - r.L < 40 || r.B - r.T < 30) return true;
        uint pid; GetWindowThreadProcessId(h, out pid);
        string name;
        if (!names.TryGetValue(pid, out name)) { name = ""; try { using (var p = Process.GetProcessById((int)pid)) name = p.ProcessName; } catch { } names[pid] = name; }
        sb.Append(first ? "" : ",");
        first = false;
        sb.Append("{\"title\":\"" + Esc(t.ToString()) + "\",\"proc\":\"" + Esc(name) + "\",\"x\":" + r.L + ",\"y\":" + r.T + ",\"w\":" + (r.R - r.L) + ",\"h\":" + (r.B - r.T) + "}");
      } catch { }
      return true;
    }, IntPtr.Zero);
    Send(sb.Append("]}").ToString());
  }

  static int RunHook(string rulesFile) {
    var ser = new System.Web.Script.Serialization.JavaScriptSerializer();
    ser.MaxJsonLength = int.MaxValue;
    Func<string, int> ask = (why) => {
      var o = new Dictionary<string, object> { { "hookSpecificOutput", new Dictionary<string, object> {
        { "hookEventName", "PreToolUse" }, { "permissionDecision", "ask" }, { "permissionDecisionReason", "Soleth always asks before this: " + why } } } };
      Console.Out.Write(ser.Serialize(o)); Console.Out.Flush();
      return 0;
    };
    string cmd;
    try {
      var input = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false)).ReadToEnd();
      var j = ser.Deserialize<Dictionary<string, object>>(input);
      object ti, c;
      var d = j != null && j.TryGetValue("tool_input", out ti) ? ti as Dictionary<string, object> : null;
      cmd = d != null && d.TryGetValue("command", out c) && c != null ? c.ToString() : "";
    } catch { return ask("it couldn't read the step"); }
    if (cmd.Length == 0) return 0;
    string[] lines;
    try { lines = File.ReadAllLines(rulesFile, Encoding.UTF8); } catch { return ask("its rules are missing"); }
    if (lines.Length == 0) return ask("its rules are missing");
    foreach (var line in lines) {
      var p = line.Split('\t');
      if (p.Length < 3) continue;
      try {
        if (Regex.IsMatch(cmd, p[1], p[0].Contains("i") ? RegexOptions.IgnoreCase : RegexOptions.None, TimeSpan.FromSeconds(1))) return ask(p[2]);
      } catch { return ask("it couldn't check the command"); }
    }
    return 0;
  }

  [STAThread]
  static void Main(string[] args) {
    if (args.Length >= 2 && args[0] == "hook") { Environment.Exit(RunHook(args[1])); return; }
    // Real pixels everywhere (window frames, the foreground window), also on scaled displays.
    try { if (!SetProcessDpiAwarenessContext((IntPtr)(-4))) SetProcessDPIAware(); } catch { try { SetProcessDPIAware(); } catch { } }
    Console.OutputEncoding = new UTF8Encoding(false);
    Console.InputEncoding = new UTF8Encoding(false);
    mainThread = GetCurrentThreadId();
    hookProc = (hook, ev, hwnd, obj, child, thread, time) => Report(false, "event");
    SetWinEventHook(EVENT_SYSTEM_FOREGROUND, EVENT_SYSTEM_FOREGROUND, IntPtr.Zero, hookProc, 0, 0, WINEVENT_OUTOFCONTEXT);
    SetTimer(IntPtr.Zero, UIntPtr.Zero, 2000, IntPtr.Zero);

    // Commands from Soleth. When Soleth goes away, stdin closes and the helper ends too.
    var reader = new Thread(() => {
      string cmd;
      try {
        while ((cmd = Console.In.ReadLine()) != null) {
          cmd = cmd.Trim();
          if (cmd == "now") PostThreadMessage(mainThread, WM_APP + 1, UIntPtr.Zero, IntPtr.Zero);
          else if (cmd == "copy") Copy();
          else if (cmd == "windows") Windows();
          else if (cmd.StartsWith("shot ")) Shot(cmd.Substring(5));
          else if (cmd.StartsWith("hands ")) Hands(cmd.Substring(6));
          else if (cmd.StartsWith("ui ")) Ui(cmd.Substring(3));
        }
      } catch { }
      Environment.Exit(0);
    });
    reader.IsBackground = true;
    reader.Start();

    Report(true, "start");
    SetProcessWorkingSetSize(Process.GetCurrentProcess().Handle, (IntPtr)(-1), (IntPtr)(-1)); // give back start-up memory
    MSG m;
    while (GetMessage(out m, IntPtr.Zero, 0, 0) > 0) {
      if (m.message == WM_TIMER) Report(false, "timer");
      else if (m.message == WM_APP + 1) Report(true, "now");
      else { TranslateMessage(ref m); DispatchMessage(ref m); }
    }
  }
}
