using System.Runtime.InteropServices;

namespace Kitty.Ledger.Features.Documents;

// Use the local antimalware provider on Windows development hosts. Never treat an
// unavailable provider, an indeterminate result or an administrator block as clean.
internal static class WindowsDocumentScanner
{
    [DllImport("amsi.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern int AmsiInitialize(string appName, out IntPtr context);

    [DllImport("amsi.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern int AmsiScanBuffer(IntPtr context, byte[] data, uint length, string name, IntPtr session, out int result);

    [DllImport("amsi.dll", ExactSpelling = true)]
    private static extern void AmsiUninitialize(IntPtr context);

    internal static bool Clean(byte[] bytes)
    {
        if (AmsiInitialize("Kitty.Ledger", out var context) != 0) throw new IOException("Scanner unavailable.");
        try
        {
            if (AmsiScanBuffer(context, bytes, (uint)bytes.Length, "attachment", IntPtr.Zero, out var result) != 0)
                throw new IOException("Inspection failed.");
            return result is 0 or 1;
        }
        finally { AmsiUninitialize(context); }
    }
}
