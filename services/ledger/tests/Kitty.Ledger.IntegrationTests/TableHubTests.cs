using System.Net.Http.Json;
using System.Threading.Channels;
using Microsoft.AspNetCore.Http.Connections;
using Microsoft.AspNetCore.SignalR;
using Microsoft.AspNetCore.SignalR.Client;

namespace Kitty.Ledger.IntegrationTests;

public sealed record SessionChanged(Guid SessionId, int Version, string Status);

[Collection(ApiCollection.Name)]
public class TableHubTests(LedgerApiFactory factory)
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private async Task<(HubConnection Connection, Channel<SessionChanged> Events)> ConnectAsync(string query, string? bearer = null)
    {
        var events = Channel.CreateUnbounded<SessionChanged>();
        var connection = new HubConnectionBuilder()
            .WithUrl(new Uri(factory.Server.BaseAddress, "/hubs/table?" + query), o =>
            {
                o.Transports = HttpTransportType.LongPolling; // the in-memory test server has no real sockets
                o.HttpMessageHandlerFactory = _ => factory.Server.CreateHandler();
                if (bearer is not null) o.AccessTokenProvider = () => Task.FromResult<string?>(bearer);
            })
            .Build();
        connection.On<SessionChanged>("SessionChanged", e => events.Writer.TryWrite(e));
        await connection.StartAsync(Ct);
        return (connection, events);
    }

    private static async Task<SessionChanged> NextAsync(Channel<SessionChanged> events)
    {
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(Ct);
        timeout.CancelAfter(TimeSpan.FromSeconds(10));
        return await events.Reader.ReadAsync(timeout.Token);
    }

    private async Task<(HttpClient Host, GroupDto Group, TableSessionDto Session, string FriendSub, Guid Burger)> TableAsync()
    {
        var host = factory.NewUser("Host");
        var g = await host.CreateGroupAsync();
        var friendSub = $"sub-{Guid.NewGuid()}";
        await factory.CreateClientFor(friendSub, "Friend").JoinAsync(host, g.Id);
        var s = await host.CreateSessionAsync(g.Id, g.Members[0].Id);
        var burger = Guid.NewGuid(); // item ids are primary keys: fresh per session
        (await host.PutItemsAsync(g.Id, s.Id, (burger, "Burger", 12000))).EnsureSuccessStatusCode();
        return (host, g, s, friendSub, burger);
    }

    [Fact]
    public async Task Member_receives_change_after_claim()
    {
        var (host, g, s, friendSub, burger) = await TableAsync();
        var (connection, events) = await ConnectAsync("", TestTokens.For(friendSub, "Friend", "f@example.com"));
        await using var _ = connection;
        await connection.InvokeAsync("JoinSession", s.Id, Ct);

        (await host.ClaimAsync(g.Id, s.Id, burger)).EnsureSuccessStatusCode();

        var changed = await NextAsync(events);
        Assert.Equal(s.Id, changed.SessionId);
        Assert.Equal((await host.GetSessionAsync(g.Id, s.Id)).Version, changed.Version);
        Assert.Equal("open", changed.Status);
    }

    [Fact]
    public async Task Confirm_event_carries_the_closing_status()
    {
        // Guests lose access when the bill is confirmed, so the event itself must say how it ended.
        var (host, g, s, friendSub, burger) = await TableAsync();
        var (connection, events) = await ConnectAsync("", TestTokens.For(friendSub, "Friend", "f@example.com"));
        await using var _ = connection;
        await connection.InvokeAsync("JoinSession", s.Id, Ct);

        (await host.ClaimAsync(g.Id, s.Id, burger)).EnsureSuccessStatusCode();
        (await host.LockAndConfirmAsync(g.Id, s.Id)).EnsureSuccessStatusCode();

        var claim = await NextAsync(events);
        var locked = await NextAsync(events);
        var confirm = await NextAsync(events);
        Assert.Equal(("open", "locked", "confirmed"), (claim.Status, locked.Status, confirm.Status));
        Assert.Equal((claim.Version + 1, claim.Version + 2), (locked.Version, confirm.Version));
    }

    [Fact]
    public async Task Guest_receives_change()
    {
        var (host, g, s, _, burger) = await TableAsync();
        var join = await (await factory.CreateClient().PostAsJsonAsync($"/table-sessions/{s.Id}/join", new { displayName = "Zoe" }, Ct))
            .ReadAsync<GuestJoinDto>();
        var (connection, events) = await ConnectAsync("guest_token=" + Uri.EscapeDataString(join.GuestToken));
        await using var _ = connection;
        await connection.InvokeAsync("JoinSession", s.Id, Ct);

        (await host.PutItemsAsync(g.Id, s.Id, (burger, "Burger", 12000), (Guid.NewGuid(), "Chips", 3000))).EnsureSuccessStatusCode();

        Assert.Equal(s.Id, (await NextAsync(events)).SessionId);
    }

    public sealed record ListenTokenDto(string Token, DateTimeOffset ExpiresAt);

    [Fact]
    public async Task Listen_token_lets_a_browser_follow_one_session()
    {
        var (host, g, s, _, burger) = await TableAsync();
        var listen = (await host.GetFromJsonAsync<ListenTokenDto>($"/groups/{g.Id}/table-sessions/{s.Id}/listen-token",
            ApiClientExtensions.Json, Ct))!;
        var (connection, events) = await ConnectAsync("listen_token=" + Uri.EscapeDataString(listen.Token));
        await using var _ = connection;
        await connection.InvokeAsync("JoinSession", s.Id, Ct);

        (await host.ClaimAsync(g.Id, s.Id, burger)).EnsureSuccessStatusCode();
        Assert.Equal(s.Id, (await NextAsync(events)).SessionId);
    }

    [Fact]
    public async Task Guest_gets_a_listen_token_for_their_session_only()
    {
        var (_, _, s, _, _) = await TableAsync();
        var (_, _, other, _, _) = await TableAsync();
        var join = await (await factory.CreateClient().PostAsJsonAsync($"/table-sessions/{s.Id}/join", new { displayName = "Zoe" }, Ct))
            .ReadAsync<GuestJoinDto>();
        var guest = factory.CreateClient();
        guest.DefaultRequestHeaders.Authorization = new("Guest", join.GuestToken);
        var listen = (await guest.GetFromJsonAsync<ListenTokenDto>($"/guest/table-sessions/{s.Id}/listen-token", ApiClientExtensions.Json, Ct))!;

        var (connection, _) = await ConnectAsync("listen_token=" + Uri.EscapeDataString(listen.Token));
        await using var _ = connection;
        await connection.InvokeAsync("JoinSession", s.Id, Ct);
        await Assert.ThrowsAsync<HubException>(() => connection.InvokeAsync("JoinSession", other.Id, Ct));
    }

    [Fact]
    public async Task Guest_listen_token_stops_working_once_the_bill_is_confirmed()
    {
        var (host, g, s, _, burger) = await TableAsync();
        var join = await (await factory.CreateClient().PostAsJsonAsync($"/table-sessions/{s.Id}/join", new { displayName = "Zoe" }, Ct))
            .ReadAsync<GuestJoinDto>();
        var guest = factory.CreateClient();
        guest.DefaultRequestHeaders.Authorization = new("Guest", join.GuestToken);
        var listen = (await guest.GetFromJsonAsync<ListenTokenDto>($"/guest/table-sessions/{s.Id}/listen-token", ApiClientExtensions.Json, Ct))!;
        Assert.True(listen.ExpiresAt <= join.ExpiresAt);

        (await host.ClaimAsync(g.Id, s.Id, burger)).EnsureSuccessStatusCode();
        (await host.LockAndConfirmAsync(g.Id, s.Id)).EnsureSuccessStatusCode();

        var (connection, _) = await ConnectAsync("listen_token=" + Uri.EscapeDataString(listen.Token));
        await using var _ = connection;
        await Assert.ThrowsAsync<HubException>(() => connection.InvokeAsync("JoinSession", s.Id, Ct));
    }

    [Fact]
    public async Task Forged_listen_token_cannot_join()
    {
        var (_, _, s, _, _) = await TableAsync();
        var (connection, _) = await ConnectAsync("listen_token=" + Uri.EscapeDataString(s.Id.ToString()));
        await using var _ = connection;
        await Assert.ThrowsAsync<HubException>(() => connection.InvokeAsync("JoinSession", s.Id, Ct));
    }

    [Fact]
    public async Task Stranger_cannot_join_session_group()
    {
        var (_, _, s, _, _) = await TableAsync();
        var stranger = $"sub-{Guid.NewGuid()}";
        await factory.CreateClientFor(stranger, "Eve").MeAsync();
        var (connection, _) = await ConnectAsync("", TestTokens.For(stranger, "Eve", "e@example.com"));
        await using var _ = connection;

        await Assert.ThrowsAsync<HubException>(() => connection.InvokeAsync("JoinSession", s.Id, Ct));
    }

    [Fact]
    public async Task Guest_token_for_another_session_cannot_join()
    {
        var (_, _, s, _, _) = await TableAsync();
        var (_, _, other, _, _) = await TableAsync();
        var join = await (await factory.CreateClient().PostAsJsonAsync($"/table-sessions/{other.Id}/join", new { displayName = "Zoe" }, Ct))
            .ReadAsync<GuestJoinDto>();
        var (connection, _) = await ConnectAsync("guest_token=" + Uri.EscapeDataString(join.GuestToken));
        await using var _ = connection;

        await Assert.ThrowsAsync<HubException>(() => connection.InvokeAsync("JoinSession", s.Id, Ct));
    }
}
