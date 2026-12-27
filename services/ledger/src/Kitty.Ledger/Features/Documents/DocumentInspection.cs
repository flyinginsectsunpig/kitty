using System.Diagnostics;

namespace Kitty.Ledger.Features.Documents;

public interface IDocumentInspection
{
    Task<byte[]?> InspectAsync(byte[] source, CancellationToken ct);
}

// Do not make original bytes available even after an antivirus pass. Rebuild from
// bounded decoded pixels in an isolated process with no user-chosen arguments.
public sealed class DocumentInspection(IDocumentScanner scanner, IConfiguration config) : IDocumentInspection
{
    private static readonly SemaphoreSlim Slots = new(2);

    public async Task<byte[]?> InspectAsync(byte[] source, CancellationToken ct)
    {
        if (!await Slots.WaitAsync(0, ct)) throw new IOException("Inspection busy.");
        try
        {
            if (!await scanner.CleanAsync(source, ct)) return null;
            return await RenderAsync(source, ct);
        }
        finally { Slots.Release(); }
    }

    private async Task<byte[]?> RenderAsync(byte[] source, CancellationToken ct)
    {
        var python = config["Documents:Python"];
        if (string.IsNullOrEmpty(python))
        {
            var directory = new DirectoryInfo(AppContext.BaseDirectory);
            while (directory != null && !File.Exists(Path.Combine(directory.FullName, "Kitty.slnx")))
                directory = directory.Parent;
            if (directory == null) throw new IOException("Document renderer unavailable.");
            python = Path.Combine(directory.FullName, "services", "ai", ".venv", OperatingSystem.IsWindows() ? "Scripts/python.exe" : "bin/python");
        }
        var script = Path.Combine(AppContext.BaseDirectory, "Features", "Documents", "sanitize.py");
        var start = new ProcessStartInfo(python)
        {
            UseShellExecute = false, CreateNoWindow = true, RedirectStandardInput = true,
            RedirectStandardOutput = true, RedirectStandardError = true, ArgumentList = { "-I", "-B", script }
        };
        start.Environment.TryGetValue("PATH", out var path);
        start.Environment.TryGetValue("SystemRoot", out var root);
        start.Environment.Clear();
        if (path != null) start.Environment["PATH"] = path;
        if (root != null) start.Environment["SystemRoot"] = root;
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(ct);
        deadline.CancelAfter(TimeSpan.FromSeconds(12));
        using var process = new Process { StartInfo = start };
        try { process.Start(); }
        catch (System.ComponentModel.Win32Exception ex) { throw new IOException("Document renderer unavailable.", ex); }
        try
        {
            using var output = new MemoryStream();
            var drain = process.StandardOutput.BaseStream.CopyToAsync(output, deadline.Token);
            var errors = process.StandardError.BaseStream.CopyToAsync(Stream.Null, deadline.Token);
            await process.StandardInput.BaseStream.WriteAsync(source, deadline.Token);
            process.StandardInput.Close();
            await Task.WhenAll(drain, errors, process.WaitForExitAsync(deadline.Token));
            return process.ExitCode switch
            {
                0 when output.Length is > 0 and <= DocumentFormats.MaxBytes => output.ToArray(),
                2 => null,
                _ => throw new IOException("Inspection failed.")
            };
        }
        catch (OperationCanceledException ex) when (!ct.IsCancellationRequested)
        {
            throw new IOException("Inspection timed out.", ex);
        }
        finally { if (!process.HasExited) process.Kill(entireProcessTree: true); }
    }
}
