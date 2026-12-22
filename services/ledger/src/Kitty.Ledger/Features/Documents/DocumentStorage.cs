using System.Buffers.Binary;
using System.Net;
using System.Net.Sockets;
using Azure.Storage.Blobs;
using Azure.Storage.Blobs.Models;
using Kitty.Ledger.Data;
using Microsoft.EntityFrameworkCore;

namespace Kitty.Ledger.Features.Documents;

public interface IDocumentScanner
{
    Task<bool> CleanAsync(byte[] bytes, CancellationToken ct);
}

// Only a local scanner may receive financial data. No remote fallback, allow-on-error or switching scanner on failure.
// ClamAV on loopback, or AMSI when clamAv is false (Windows only). clamAvPort and limit exist for tests.
public sealed class LocalDocumentScanner(bool clamAv, int clamAvPort = 3310, TimeSpan? limit = null) : IDocumentScanner
{
    private readonly TimeSpan _limit = limit ?? TimeSpan.FromSeconds(8);

    // ClamAV everywhere but Windows. Windows keeps AMSI unless a Development host sets Documents:UseLocalClamAv=true
    // to use a ClamAV daemon it already runs on loopback. Any other environment ignores the setting.
    public static bool UsesClamAv(IConfiguration config, IHostEnvironment env, bool windows) =>
        !windows || (env.IsDevelopment() && config.GetValue<bool>("Documents:UseLocalClamAv"));

    public async Task<bool> CleanAsync(byte[] bytes, CancellationToken ct)
    {
        if (!clamAv) return WindowsDocumentScanner.Clean(bytes);
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(ct);
        deadline.CancelAfter(_limit);
        using var client = new TcpClient();
        bool? verdict;
        try
        {
            await client.ConnectAsync(IPAddress.Loopback, clamAvPort, deadline.Token);
            await using var stream = client.GetStream();
            await stream.WriteAsync("zINSTREAM\0"u8.ToArray(), deadline.Token);
            byte[] size = new byte[4];
            for (var offset = 0; offset < bytes.Length; offset += 65536)
            {
                var count = Math.Min(65536, bytes.Length - offset);
                BinaryPrimitives.WriteInt32BigEndian(size, count);
                await stream.WriteAsync(size, deadline.Token);
                await stream.WriteAsync(bytes.AsMemory(offset, count), deadline.Token);
            }
            await stream.WriteAsync(new byte[4], deadline.Token);
            verdict = await ReplyAsync(stream, deadline.Token) is { } reply ? Verdict(reply) : null;
        }
        catch (Exception ex) when (ex is SocketException or IOException or OperationCanceledException && !ct.IsCancellationRequested)
        {
            throw Unavailable(ex);
        }
        // An error reply ("... ERROR", a size limit, anything unexpected) is an outage, not a verdict on the file.
        return verdict ?? throw Unavailable(null);
    }

    // Fixed text only: never the reply, a signature name or the file.
    private static IOException Unavailable(Exception? inner) => new("Local document scanner unavailable.", inner);

    // clamd ends a z-command reply with NUL. Read at most 1 KiB of it.
    private static async Task<byte[]?> ReplyAsync(NetworkStream stream, CancellationToken ct)
    {
        var reply = new byte[1024];
        var length = 0;
        while (length < reply.Length)
        {
            var read = await stream.ReadAsync(reply.AsMemory(length), ct);
            if (read == 0) return null;
            var end = Array.IndexOf(reply, (byte)0, length, read);
            if (end >= 0) return reply[..end];
            length += read;
        }
        return null;
    }

    private static bool? Verdict(ReadOnlySpan<byte> reply)
    {
        if (reply.SequenceEqual("stream: OK"u8)) return true;
        if (reply.StartsWith("stream: "u8) && reply.EndsWith(" FOUND"u8)) return false;
        return null;
    }
}

public static class DocumentFormats
{
    public const int MaxBytes = 10 * 1024 * 1024;
    public const int MaxRequest = 14 * 1024 * 1024;

    public static string? Detect(ReadOnlySpan<byte> data)
    {
        if (data.Length is < 32 or > MaxBytes) return null;
        if (data.StartsWith(new byte[] { 255, 216, 255 }) && data.EndsWith(new byte[] { 255, 217 })) return "image/jpeg";
        if (data.StartsWith(new byte[] { 137, 80, 78, 71, 13, 10, 26, 10 }) && data.Slice(12, 4).SequenceEqual("IHDR"u8)
            && data[^8..^4].SequenceEqual("IEND"u8)) return "image/png";
        if (data.StartsWith("RIFF"u8) && data.Slice(8, 7).SequenceEqual("WEBPVP8"u8)
            && BinaryPrimitives.ReadUInt32LittleEndian(data[4..]) == data.Length - 8) return "image/webp";
        if (!data.StartsWith("%PDF-"u8)) return null;
        // Format triage only. Poppler must decode every page before a fresh PDF is stored.
        return data.IndexOf("startxref"u8) >= 0 ? "application/pdf" : null;
    }
}

public sealed class DocumentStorage(BlobServiceClient service)
{
    private readonly BlobContainerClient _container = service.GetBlobContainerClient("group-documents");

    public async Task SaveAsync(Guid id, byte[] bytes, CancellationToken ct)
    {
        await _container.CreateIfNotExistsAsync(PublicAccessType.None, cancellationToken: ct);
        await _container.GetBlobClient(id.ToString("N")).UploadAsync(new BinaryData(bytes), overwrite: false, cancellationToken: ct);
    }

    public async Task<byte[]> ReadAsync(Guid id, CancellationToken ct) =>
        (await _container.GetBlobClient(id.ToString("N")).DownloadContentAsync(ct)).Value.Content.ToArray();

    public async Task DeleteAsync(Guid id, CancellationToken ct) =>
        await _container.GetBlobClient(id.ToString("N")).DeleteIfExistsAsync(cancellationToken: ct);

    // An interrupted write may leave an unreferenced private blob. Allow time for its DB commit.
    public async Task SweepAsync(LedgerDbContext db, DateTimeOffset now, CancellationToken ct)
    {
        var expired = await db.SupportingDocuments.Where(d => d.PurgedAt == null &&
            (d.ExpiresAt <= now || d.WithdrawnAt != null ||
            (d.Kind == "entry" && !db.PlanEntries.Any(e => e.Id == d.ParentId && !e.Reversed)) ||
            (d.Kind == "expense" && !db.Expenses.Any(e => e.Id == d.ParentId && e.DeletedAt == null)) ||
            (d.Kind == "payment" && !db.Settlements.Any(s => s.Id == d.ParentId && s.DeletedAt == null))))
            .Take(100).ToListAsync(ct);
        foreach (var d in expired)
        {
            await DeleteAsync(d.ObjectId, ct);
            d.PurgedAt = now;
        }
        await db.SaveChangesAsync(ct);
        if (!(await _container.ExistsAsync(ct)).Value) return;
        await foreach (var page in _container.GetBlobsAsync(cancellationToken: ct).AsPages(pageSizeHint: 250))
        {
            var ids = page.Values.Where(b => b.Properties.LastModified < now.AddDays(-1))
                .Select(b => Guid.ParseExact(b.Name, "N")).ToArray();
            if (ids.Length == 0) continue;
            var live = await db.SupportingDocuments.Where(d => ids.Contains(d.ObjectId) && d.PurgedAt == null)
                .Select(d => d.ObjectId).ToListAsync(ct);
            foreach (var id in ids.Except(live)) await DeleteAsync(id, ct);
        }
    }
}

public sealed class DocumentCleanup(IServiceScopeFactory scopes, TimeProvider clock, ILogger<DocumentCleanup> log) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromHours(1), clock);
        while (await timer.WaitForNextTickAsync(stoppingToken))
        {
            try
            {
                await using var scope = scopes.CreateAsyncScope();
                await scope.ServiceProvider.GetRequiredService<DocumentStorage>().SweepAsync(
                    scope.ServiceProvider.GetRequiredService<LedgerDbContext>(), clock.GetUtcNow(), stoppingToken);
            }
            catch (Exception) when (!stoppingToken.IsCancellationRequested)
            {
                log.LogWarning("Document cleanup failed. Will retry next hour.");
            }
        }
    }
}
