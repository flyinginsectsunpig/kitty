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

// Only a local scanner may receive financial data. No remote fallback or allow-on-error.
public sealed class LocalDocumentScanner : IDocumentScanner
{
    public async Task<bool> CleanAsync(byte[] bytes, CancellationToken ct)
    {
        if (OperatingSystem.IsWindows()) return WindowsDocumentScanner.Clean(bytes);
        using var limit = CancellationTokenSource.CreateLinkedTokenSource(ct);
        limit.CancelAfter(TimeSpan.FromSeconds(8));
        using var client = new TcpClient();
        try
        {
            await client.ConnectAsync(IPAddress.Loopback, 3310, limit.Token);
            await using var stream = client.GetStream();
            await stream.WriteAsync("zINSTREAM\0"u8.ToArray(), limit.Token);
            byte[] size = new byte[4];
            for (var offset = 0; offset < bytes.Length; offset += 65536)
            {
                var count = Math.Min(65536, bytes.Length - offset);
                BinaryPrimitives.WriteInt32BigEndian(size, count);
                await stream.WriteAsync(size, limit.Token);
                await stream.WriteAsync(bytes.AsMemory(offset, count), limit.Token);
            }
            await stream.WriteAsync(new byte[4], limit.Token);
            byte[] reply = new byte[11];
            await stream.ReadExactlyAsync(reply, limit.Token);
            return reply.AsSpan().SequenceEqual("stream: OK\0"u8);
        }
        catch (Exception ex) when (ex is SocketException or IOException or OperationCanceledException && !ct.IsCancellationRequested)
        {
            throw new IOException("Local document scanner unavailable.", ex);
        }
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
