param([int] $TestProcessId, [string] $KeyText, [switch] $Enter)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class TeamInput {
    [StructLayout(LayoutKind.Sequential)] public struct Keyboard {
        public ushort key, scan;
        public uint flags, time;
        public UIntPtr extra;
    }
    [StructLayout(LayoutKind.Explicit, Size=32)] public struct InputUnion {
        [FieldOffset(0)] public Keyboard key;
    }
    [StructLayout(LayoutKind.Sequential)] public struct Input {
        public uint type;
        public InputUnion data;
    }
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
    [DllImport("user32.dll", SetLastError=true)] static extern uint SendInput(uint count, Input[] inputs, int size);
    public static void Send(int expected, string text, bool enter) {
        uint pid;
        GetWindowThreadProcessId(GetForegroundWindow(), out pid);
        if (pid != expected) throw new InvalidOperationException("Test app does not own the foreground window.");
        var inputs = new Input[(text.Length + (enter ? 1 : 0)) * 2];
        for (int i = 0; i < inputs.Length; i++) {
            var k = new Keyboard();
            if (i/2 < text.Length) { k.scan = text[i/2]; k.flags = 4; }
            else { k.key = 13; }
            if (i%2 != 0) k.flags |= 2;
            inputs[i].type = 1;
            inputs[i].data.key = k;
        }
        if (SendInput((uint)inputs.Length,inputs,Marshal.SizeOf(typeof(Input))) != inputs.Length)
            throw new InvalidOperationException("Windows rejected keyboard input.");
    }
}
'@
[TeamInput]::Send($TestProcessId, $KeyText, $Enter.IsPresent)
