// The hands of webview-probe.mjs: real keys and mouse presses of Windows, and what Windows itself says about
// its windows, pixels and memory. PowerShell compiles this file (Add-Type), so it is C# 5.
// One line in, one line of JSON back, over 127.0.0.1: {"ok": ...} or {"error": "..."}.
using System;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class Hands {
  [StructLayout(LayoutKind.Sequential)]
  struct Spot { public int X; public int Y; }

  [StructLayout(LayoutKind.Sequential)]
  struct Box { public int Left; public int Top; public int Right; public int Bottom; }

  // GUITHREADINFO
  [StructLayout(LayoutKind.Sequential)]
  struct Gui {
    public int Size;
    public uint Flags;
    public IntPtr Active, Focus, Capture, Menu, Move, Caret;
    public Box CaretBox;
  }

  delegate bool Each(IntPtr window, IntPtr extra);

  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] static extern void keybd_event(byte key, byte scan, uint flags, UIntPtr extra);
  [DllImport("user32.dll")] static extern void mouse_event(uint flags, int x, int y, uint data, UIntPtr extra);
  [DllImport("user32.dll")] static extern uint MapVirtualKey(uint code, uint kind);
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr window);
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Spot spot);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr window, uint kind);
  [DllImport("user32.dll")] static extern bool EnumWindows(Each each, IntPtr extra);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr parent, Each each, IntPtr extra);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll")] static extern bool IsZoomed(IntPtr window);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr window);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr window, int how);
  [DllImport("user32.dll")]
  static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int width, int height, uint flags);
  [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr window, out Box box);
  [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr window, ref Spot spot);
  [DllImport("user32.dll")] static extern bool GetGUIThreadInfo(uint thread, ref Gui info);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  static extern int GetClassName(IntPtr window, StringBuilder text, int size);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  static extern int GetWindowText(IntPtr window, StringBuilder text, int size);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  static extern IntPtr SendMessageTimeout(IntPtr window, uint message, IntPtr size, StringBuilder text, uint flags,
    uint wait, out IntPtr result);
  [DllImport("user32.dll")] static extern bool PostMessage(IntPtr window, uint message, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] static extern IntPtr GetDC(IntPtr window);
  [DllImport("user32.dll")] static extern int ReleaseDC(IntPtr window, IntPtr dc);
  [DllImport("dwmapi.dll")]
  static extern int DwmGetWindowAttribute(IntPtr window, int what, out int value, int size);
  [DllImport("gdi32.dll")] static extern uint GetPixel(IntPtr dc, int x, int y);
  [DllImport("kernel32.dll")] static extern void GetSystemTimePreciseAsFileTime(out long time);

  public static void Serve(int port) {
    SetProcessDPIAware();
    TcpListener listener = new TcpListener(IPAddress.Loopback, port);
    listener.Start();
    using (TcpClient client = listener.AcceptTcpClient())
    using (StreamReader reader = new StreamReader(client.GetStream(), new UTF8Encoding(false)))
    using (StreamWriter writer = new StreamWriter(client.GetStream(), new UTF8Encoding(false))) {
      writer.NewLine = "\n";
      writer.AutoFlush = true;
      string line;
      while ((line = reader.ReadLine()) != null) {
        string answer;
        try {
          answer = "{\"ok\":" + Do(line.Split(' ')) + "}";
        } catch (Exception e) {
          answer = "{\"error\":" + Quote(e.Message) + "}";
        }
        writer.WriteLine(answer);
      }
    }
  }

  static string Do(string[] words) {
    switch (words[0]) {
      case "keys": return Keys(words[1]);
      case "click": return Click(Int(words[1]), Int(words[2]), words[3], Int(words[4]), Int(words[5]));
      case "windows": return Windows();
      case "window": return Describe(Handle(words[1]));
      case "front": return Front();
      case "under": return Describe(Root(WindowFromPoint(At(words[1], words[2]))));
      case "rect": return Inside(Handle(words[1]));
      case "focus": return Bool(Focus(Handle(words[1])));
      case "place":
        ShowWindow(Handle(words[1]), 9); // SW_RESTORE
        SetWindowPos(Handle(words[1]), IntPtr.Zero, Int(words[2]), Int(words[3]), Int(words[4]), Int(words[5]),
          0x0004 | 0x0010); // SWP_NOZORDER, SWP_NOACTIVATE
        return "true";
      case "shut":
        PostMessage(Handle(words[1]), 0x0010, IntPtr.Zero, IntPtr.Zero); // WM_CLOSE
        return "true";
      case "pixel": return Pixel(Int(words[1]), Int(words[2]));
      case "wait-pixel":
        return WaitPixel(Int(words[1]), Int(words[2]), (uint)Int(words[3]), Int(words[4]));
      case "text": return Quote(TextInside(Handle(words[1])));
      case "memory": return Memory();
      default: throw new ArgumentException("unknown command " + words[0]);
    }
  }

  static int Int(string word) { return int.Parse(word, CultureInfo.InvariantCulture); }
  static IntPtr Handle(string word) { return new IntPtr(long.Parse(word, CultureInfo.InvariantCulture)); }
  static string Bool(bool value) { return value ? "true" : "false"; }
  static IntPtr Root(IntPtr window) { return GetAncestor(window, 2); } // GA_ROOT

  static Spot At(string x, string y) {
    Spot spot = new Spot();
    spot.X = Int(x);
    spot.Y = Int(y);
    return spot;
  }

  static string Quote(string text) {
    StringBuilder json = new StringBuilder("\"");
    foreach (char c in text) {
      if (c == '"' || c == '\\') json.Append('\\').Append(c);
      else if (c < ' ') json.Append(' ');
      else json.Append(c);
    }
    return json.Append('"').ToString();
  }

  static void Key(int key, bool up) {
    bool extended = (key >= 0x21 && key <= 0x28) || key == 0x5B; // the grey block: pages, arrows, Win
    uint flags = (extended ? 1u : 0u) | (up ? 2u : 0u);
    keybd_event((byte)key, (byte)MapVirtualKey((uint)key, 0), flags, UIntPtr.Zero);
    Thread.Sleep(15);
  }

  // "17,16,84" is Ctrl+Shift+T: down in this order, up in the opposite one
  static string Keys(string codes) {
    string[] parts = codes.Split(',');
    for (int i = 0; i < parts.Length; i++) Key(Int(parts[i]), false);
    for (int i = parts.Length - 1; i >= 0; i--) Key(Int(parts[i]), true);
    return "true";
  }

  static string Click(int x, int y, string button, int times, int held) {
    uint down = 0x02, up = 0x04, data = 0;
    if (button == "middle") { down = 0x20; up = 0x40; }
    if (button == "back") { down = 0x80; up = 0x100; data = 1; }
    if (button == "forward") { down = 0x80; up = 0x100; data = 2; }
    SetCursorPos(x, y);
    mouse_event(0x01, 0, 0, 0, UIntPtr.Zero); // the window under the pointer learns of it
    Thread.Sleep(60);
    if (held != 0) Key(held, false);
    for (int i = 0; i < times; i++) {
      mouse_event(down, 0, 0, data, UIntPtr.Zero);
      Thread.Sleep(50);
      mouse_event(up, 0, 0, data, UIntPtr.Zero);
      Thread.Sleep(80);
    }
    if (held != 0) Key(held, true);
    return "true";
  }

  static string Describe(IntPtr window) {
    uint process;
    GetWindowThreadProcessId(window, out process);
    string program = "";
    if (process != 0) {
      try { program = Process.GetProcessById((int)process).ProcessName; } catch (Exception) { } // just ended
    }
    StringBuilder kind = new StringBuilder(256);
    GetClassName(window, kind, kind.Capacity);
    StringBuilder title = new StringBuilder(256);
    GetWindowText(window, title, title.Capacity);
    return "{\"hwnd\":" + window.ToInt64() + ",\"pid\":" + process + ",\"program\":" + Quote(program)
      + ",\"class\":" + Quote(kind.ToString()) + ",\"title\":" + Quote(title.ToString())
      + ",\"visible\":" + Bool(IsWindowVisible(window)) + ",\"zoomed\":" + Bool(IsZoomed(window))
      + ",\"iconic\":" + Bool(IsIconic(window)) + "}";
  }

  // the top windows a person can see; Windows keeps some of its own ready and cloaked
  static string Windows() {
    StringBuilder list = new StringBuilder("[");
    EnumWindows(delegate(IntPtr window, IntPtr extra) {
      int cloaked;
      bool asked = DwmGetWindowAttribute(window, 14, out cloaked, 4) == 0; // DWMWA_CLOAKED
      if (!IsWindowVisible(window) || (asked && cloaked != 0)) return true;
      if (list.Length > 1) list.Append(',');
      list.Append(Describe(window));
      return true;
    }, IntPtr.Zero);
    return list.Append(']').ToString();
  }

  // the window in front; "menu" says that a menu has its keyboard
  static string Front() {
    Gui info = new Gui();
    info.Size = Marshal.SizeOf(typeof(Gui));
    bool known = GetGUIThreadInfo(0, ref info);
    bool menu = known && (info.Flags & 0x1C) != 0; // GUI_INMENUMODE, GUI_SYSTEMMENUMODE, GUI_POPUPMENUMODE
    string window = Describe(Root(GetForegroundWindow()));
    return window.Substring(0, window.Length - 1) + ",\"menu\":" + Bool(menu) + "}";
  }

  static bool Focus(IntPtr window) {
    for (int i = 0; i < 10 && GetForegroundWindow() != window; i++) {
      // Windows lets the sender of the last input change the window in front
      mouse_event(0x01, 0, 0, 0, UIntPtr.Zero);
      SetForegroundWindow(window);
      Thread.Sleep(150);
    }
    return GetForegroundWindow() == window;
  }

  static string Inside(IntPtr window) {
    Box box;
    Spot spot = new Spot();
    bool found = GetClientRect(window, out box) && ClientToScreen(window, ref spot);
    if (!found) throw new ArgumentException("no window");
    return "{\"x\":" + spot.X + ",\"y\":" + spot.Y + ",\"width\":" + box.Right
      + ",\"height\":" + box.Bottom + "}";
  }

  // "#rrggbb"; GetPixel gives 0x00bbggrr
  static string Pixel(int x, int y) {
    IntPtr dc = GetDC(IntPtr.Zero);
    uint colour = GetPixel(dc, x, y);
    ReleaseDC(IntPtr.Zero, dc);
    if (colour == 0xFFFFFFFF) return "null";
    return "\"#" + (colour & 0xFF).ToString("x2") + ((colour >> 8) & 0xFF).ToString("x2")
      + ((colour >> 16) & 0xFF).ToString("x2") + "\"";
  }

  // milliseconds since 1970 at which this colour stood on the screen, or null
  static string WaitPixel(int x, int y, uint colour, int wait) {
    Stopwatch watch = Stopwatch.StartNew();
    IntPtr dc = GetDC(IntPtr.Zero);
    try {
      while (watch.ElapsedMilliseconds < wait) {
        if (GetPixel(dc, x, y) != colour) continue;
        long time;
        GetSystemTimePreciseAsFileTime(out time);
        return ((time - 116444736000000000L) / 10000.0).ToString("0.0", CultureInfo.InvariantCulture);
      }
    } finally {
      ReleaseDC(IntPtr.Zero, dc);
    }
    return "null";
  }

  // the text of the field inside a window (Notepad): the first child whose class is some kind of Edit
  static string TextInside(IntPtr parent) {
    IntPtr field = IntPtr.Zero;
    EnumChildWindows(parent, delegate(IntPtr window, IntPtr extra) {
      StringBuilder kind = new StringBuilder(256);
      GetClassName(window, kind, kind.Capacity);
      if (kind.ToString().IndexOf("Edit", StringComparison.Ordinal) < 0) return true;
      field = window;
      return false;
    }, IntPtr.Zero);
    if (field == IntPtr.Zero) throw new ArgumentException("no text field in this window");
    StringBuilder text = new StringBuilder(4096);
    IntPtr result;
    SendMessageTimeout(field, 0x000D, new IntPtr(text.Capacity), text, 2, 3000, out result); // WM_GETTEXT
    return text.ToString();
  }

  static string Memory() {
    long bytes = 0;
    int count = 0;
    foreach (Process process in Process.GetProcessesByName("msedgewebview2")) {
      try {
        bytes += process.WorkingSet64;
        count++;
      } catch (Exception) { } // it ended meanwhile
    }
    return "{\"mb\":" + bytes / 1048576 + ",\"processes\":" + count + "}";
  }
}
