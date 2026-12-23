using System.Buffers.Binary;
using System.Net;
using System.Net.Sockets;
using System.Text;
using Kitty.Ledger.Features.Documents;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.FileProviders;
using Microsoft.Extensions.Hosting;

namespace Kitty.Ledger.UnitTests;

/// <summary>The local document scanner: which one runs where, and that nothing but a clean reply lets a file through.</summary>
public class ScannerTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;
    private const string Unavailable = "Local document scanner unavailable.";

    [Theory]
    [InlineData("Development", "true", true, true)]
    [InlineData("Development", "True", true, true)]
    [InlineData("Development", "false", true, false)]
    [InlineData("Development", null, true, false)]
    [InlineData("Production", "true", true, false)]
    [InlineData("Staging", "true", true, false)]
    [InlineData("Testing", "true", true, false)]
    [InlineData("Production", null, false, true)]
    [InlineData("Development", "false", false, true)]
    public void ClamAv_on_Windows_only_when_a_development_host_opts_in(string environment, string? flag, bool windows, bool clamAv) =>
        Assert.Equal(clamAv, LocalDocumentScanner.UsesClamAv(Config(flag), new Host(environment), windows));

    [Fact]
    public void A_flag_that_is_not_a_boolean_fails_in_development_and_is_ignored_elsewhere()
    {
        Assert.Throws<InvalidOperationException>(() => LocalDocumentScanner.UsesClamAv(Config("yes"), new Host("Development"), true));
        Assert.False(LocalDocumentScanner.UsesClamAv(Config("yes"), new Host("Production"), true));
    }

    [Fact]
    public async Task A_clean_reply_passes_and_the_whole_file_goes_to_loopback_in_chunks()
    {
        var file = new byte[150_000];
        new Random(5).NextBytes(file);
        var (port, received) = Clamd("stream: OK\0");
        Assert.True(await new LocalDocumentScanner(true, port).CleanAsync(file, Ct));
        Assert.Equal(file, await received);
    }

    [Fact]
    public async Task A_signature_is_a_rejection_and_names_nothing()
    {
        var (port, _) = Clamd("stream: Eicar-Test-Signature FOUND\0");
        Assert.False(await new LocalDocumentScanner(true, port).CleanAsync(Synthetic, Ct));
    }

    [Theory]
    [InlineData("INSTREAM size limit exceeded. ERROR\0")]
    [InlineData("stream: Can't allocate memory ERROR\0")]
    [InlineData("UNKNOWN COMMAND\0")]
    [InlineData("stream: OK")] // closed before the terminator
    [InlineData("")] // closed with no reply
    public async Task Scanner_errors_are_unavailable_never_a_verdict(string reply)
    {
        var (port, _) = Clamd(reply);
        var ex = await Assert.ThrowsAsync<IOException>(() => new LocalDocumentScanner(true, port).CleanAsync(Synthetic, Ct));
        Assert.Equal(Unavailable, ex.Message);
        Assert.Null(ex.InnerException);
    }

    [Fact]
    public async Task A_reply_too_long_to_be_clamd_is_unavailable()
    {
        var (port, _) = Clamd(new string('A', 2048) + "\0");
        var ex = await Assert.ThrowsAsync<IOException>(() => new LocalDocumentScanner(true, port).CleanAsync(Synthetic, Ct));
        Assert.Equal(Unavailable, ex.Message);
    }

    [Fact]
    public async Task No_daemon_is_unavailable_with_no_fallback_to_another_scanner()
    {
        var listener = new TcpListener(IPAddress.Loopback, 0);
        listener.Start();
        var port = ((IPEndPoint)listener.LocalEndpoint).Port;
        listener.Stop();
        // On Windows a fallback to AMSI would call this synthetic file clean.
        var ex = await Assert.ThrowsAsync<IOException>(() => new LocalDocumentScanner(true, port).CleanAsync(Synthetic, Ct));
        Assert.Equal(Unavailable, ex.Message);
        Assert.IsType<SocketException>(ex.InnerException);
    }

    [Fact]
    public async Task A_silent_daemon_times_out_as_unavailable()
    {
        var (port, _) = Clamd(null);
        var ex = await Assert.ThrowsAsync<IOException>(() =>
            new LocalDocumentScanner(true, port, TimeSpan.FromMilliseconds(300)).CleanAsync(Synthetic, Ct));
        Assert.Equal(Unavailable, ex.Message);
        Assert.IsAssignableFrom<OperationCanceledException>(ex.InnerException);
    }

    [Fact]
    public async Task The_callers_cancellation_stays_a_cancellation()
    {
        var (port, _) = Clamd(null);
        using var cancel = CancellationTokenSource.CreateLinkedTokenSource(Ct);
        cancel.CancelAfter(TimeSpan.FromMilliseconds(300));
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() =>
            new LocalDocumentScanner(true, port, TimeSpan.FromSeconds(30)).CleanAsync(Synthetic, cancel.Token));
    }

    [Fact]
    public async Task Inspection_stops_at_the_scanner_before_any_rendering()
    {
        var config = Config(null);
        var (found, _) = Clamd("stream: Eicar-Test-Signature FOUND\0");
        Assert.Null(await new DocumentInspection(new LocalDocumentScanner(true, found), config).InspectAsync(Synthetic, Ct));
        var (broken, _) = Clamd("INSTREAM size limit exceeded. ERROR\0");
        await Assert.ThrowsAsync<IOException>(() =>
            new DocumentInspection(new LocalDocumentScanner(true, broken), config).InspectAsync(Synthetic, Ct));
    }

    [Fact]
    public async Task Clean_scan_reaches_renderer_even_on_hosts_without_SystemRoot()
    {
        var config = Config(null);
        config["Documents:Python"] = Path.Combine(Path.GetTempPath(), Guid.NewGuid().ToString(), "missing-python");
        var (clean, _) = Clamd("stream: OK\0");
        var error = await Assert.ThrowsAsync<IOException>(() =>
            new DocumentInspection(new LocalDocumentScanner(true, clean), config).InspectAsync(Synthetic, Ct));
        Assert.Equal("Document renderer unavailable.", error.Message);
    }

    // Synthetic bytes only. No personal or financial data.
    private static readonly byte[] Synthetic = Encoding.ASCII.GetBytes(new string('k', 64));

    private static IConfiguration Config(string? flag)
    {
        var values = new Dictionary<string, string?>();
        if (flag is not null) values["Documents:UseLocalClamAv"] = flag;
        return new ConfigurationBuilder().AddInMemoryCollection(values).Build();
    }

    /// <summary>
    /// A one-connection clamd stand-in on loopback. It checks the INSTREAM framing, keeps the payload and then sends
    /// the reply and closes. With no reply it says nothing until the scanner hangs up.
    /// </summary>
    private static (int Port, Task<byte[]> Received) Clamd(string? reply)
    {
        var listener = new TcpListener(IPAddress.Loopback, 0);
        listener.Start();
        return (((IPEndPoint)listener.LocalEndpoint).Port, ServeAsync(listener, reply is null ? null : Encoding.ASCII.GetBytes(reply)));
    }

    private static async Task<byte[]> ServeAsync(TcpListener listener, byte[]? reply)
    {
        try
        {
            using var client = await listener.AcceptTcpClientAsync(Ct);
            var stream = client.GetStream();
            var command = new byte[10];
            await stream.ReadExactlyAsync(command, Ct);
            Assert.Equal("zINSTREAM\0"u8.ToArray(), command);
            using var payload = new MemoryStream();
            var size = new byte[4];
            while (true)
            {
                await stream.ReadExactlyAsync(size, Ct);
                var count = BinaryPrimitives.ReadInt32BigEndian(size);
                if (count == 0) break;
                Assert.InRange(count, 1, 65536);
                var chunk = new byte[count];
                await stream.ReadExactlyAsync(chunk, Ct);
                payload.Write(chunk);
            }
            if (reply is null) Assert.Equal(0, await stream.ReadAsync(new byte[1], Ct));
            else await stream.WriteAsync(reply, Ct);
            return payload.ToArray();
        }
        finally { listener.Stop(); }
    }

    private sealed class Host(string name) : IHostEnvironment
    {
        public string EnvironmentName { get; set; } = name;
        public string ApplicationName { get; set; } = "Kitty.Ledger";
        public string ContentRootPath { get; set; } = "";
        public IFileProvider ContentRootFileProvider { get; set; } = new NullFileProvider();
    }
}
