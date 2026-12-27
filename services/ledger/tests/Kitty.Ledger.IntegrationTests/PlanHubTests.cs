using System.Globalization;
using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Threading.Channels;
using Kitty.Ledger.Features.Planning;
using Microsoft.AspNetCore.Http.Connections;
using Microsoft.AspNetCore.SignalR;
using Microsoft.AspNetCore.SignalR.Client;
using Microsoft.IdentityModel.JsonWebTokens;
using Microsoft.IdentityModel.Tokens;

namespace Kitty.Ledger.IntegrationTests;

/// <summary>
/// The plan hub over the real server. A write is announced before its response returns and each connection hears its events
/// in order, so "nothing was sent" is shown by the next event being a later, known commit rather than by waiting out a quiet spell.
/// </summary>
[Collection(ApiCollection.Name)]
public class PlanHubTests(LedgerApiFactory factory)
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;
    // The ledger's planning day runs at UTC+2.
    private static DateOnly Today => DateOnly.FromDateTime(DateTime.UtcNow.AddHours(2));
    private static string ThisMonth => Today.ToString("yyyy-MM", CultureInfo.InvariantCulture);
    private static string Plans(Guid g) => $"/groups/{g}/plans";
    // The shared client options read enums as numbers; the ledger writes them as camelCase names.
    private static readonly JsonSerializerOptions Wire = new(JsonSerializerDefaults.Web)
    {
        Converters = { new JsonStringEnumConverter(JsonNamingPolicy.CamelCase) }
    };

    private sealed record Person(string Sub, HttpClient Client, string Token);

    private Person NewPerson(string name)
    {
        var sub = $"sub-{Guid.NewGuid()}";
        return new Person(sub, factory.CreateClientFor(sub, name), TestTokens.For(sub, name, $"{sub}@example.com"));
    }

    private sealed class Listener : IAsyncDisposable
    {
        private readonly Channel<JsonElement> _events = Channel.CreateUnbounded<JsonElement>();
        private readonly TaskCompletionSource _closed = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public Listener(HubConnection connection)
        {
            Connection = connection;
            connection.On<JsonElement>("PlanChanged", e => _events.Writer.TryWrite(e.Clone()));
            connection.Closed += _ =>
            {
                _closed.TrySetResult();
                return Task.CompletedTask;
            };
        }

        public HubConnection Connection { get; }

        public Task Closed => _closed.Task;

        public Task JoinAsync(Guid groupId) => Connection.InvokeAsync("JoinGroup", groupId, Ct);

        public Task LeaveAsync(Guid groupId) => Connection.InvokeAsync("LeaveGroup", groupId, Ct);

        /// <summary>The next event, within a bound; it carries the group and board version and nothing else.</summary>
        public async Task<(Guid GroupId, int Version)> NextAsync()
        {
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(Ct);
            timeout.CancelAfter(TimeSpan.FromSeconds(10));
            var e = await _events.Reader.ReadAsync(timeout.Token);
            Assert.Equal(new[] { "groupId", "version" }, e.EnumerateObject().Select(p => p.Name).Order());
            return (e.GetProperty("groupId").GetGuid(), e.GetProperty("version").GetInt32());
        }

        public ValueTask DisposeAsync() => Connection.DisposeAsync();
    }

    private async Task<Listener> ConnectAsync(string? token, string query = "")
    {
        var connection = new HubConnectionBuilder()
            .WithUrl(new Uri(factory.Server.BaseAddress, PlanHub.Path + query), o =>
            {
                o.Transports = HttpTransportType.LongPolling; // the in-memory test server has no real sockets
                o.HttpMessageHandlerFactory = _ => factory.Server.CreateHandler();
                if (token is not null) o.AccessTokenProvider = () => Task.FromResult<string?>(token);
            })
            .Build();
        var listener = new Listener(connection);
        try
        {
            await connection.StartAsync(Ct);
        }
        catch
        {
            await connection.DisposeAsync();
            throw;
        }
        return listener;
    }

    private async Task<Listener> ListenAsync(Person person, params Guid[] groups)
    {
        var listener = await ConnectAsync(person.Token);
        foreach (var g in groups) await listener.JoinAsync(g);
        return listener;
    }

    private static async Task HeardAsync(Guid groupId, int version, params Listener[] listeners)
    {
        foreach (var listener in listeners) Assert.Equal((groupId, version), await listener.NextAsync());
    }

    /// <summary>A token for the subject, signed and addressed like the factory's own, that expires soon.</summary>
    private static string ShortLived(string sub, TimeSpan life)
    {
        SecurityKey key = TestTokens.SigningKey;
        var now = DateTime.UtcNow;
        return new JsonWebTokenHandler().CreateToken(new SecurityTokenDescriptor
        {
            Issuer = TestTokens.Issuer,
            Audience = TestTokens.Audience,
            Claims = new Dictionary<string, object> { ["sub"] = sub, ["name"] = "Brief", ["email"] = $"{sub}@example.com" },
            NotBefore = now.AddMinutes(-1),
            IssuedAt = now,
            Expires = now + life,
            SigningCredentials = new SigningCredentials(key, key is SymmetricSecurityKey ? SecurityAlgorithms.HmacSha256 : SecurityAlgorithms.RsaSha256)
        });
    }

    private static async Task<T> Body<T>(HttpResponseMessage r) => (await r.Content.ReadFromJsonAsync<T>(Wire, Ct))!;

    private static async Task<HttpStatusCode> Status(Task<HttpResponseMessage> request) => (await request).StatusCode;

    private static async Task<PlanResourceDetailDto> Expect(Task<HttpResponseMessage> request, HttpStatusCode status = HttpStatusCode.OK)
    {
        var r = await request;
        Assert.True(r.StatusCode == status, r.StatusCode + " " + await r.Content.ReadAsStringAsync(Ct));
        return await Body<PlanResourceDetailDto>(r);
    }

    private static async Task<PlanResourceListDto> List(HttpClient c, Guid g)
    {
        var r = await c.GetAsync(Plans(g), Ct);
        Assert.Equal(HttpStatusCode.OK, r.StatusCode);
        return await Body<PlanResourceListDto>(r);
    }

    private static async Task<PlanResourceDetailDto> NewList(HttpClient c, Guid g, string title) =>
        await Expect(c.PostJsonAsync(Plans(g), new
        {
            id = Guid.NewGuid(), version = (await List(c, g)).Version, kind = "list", title, category = "groceries"
        }), HttpStatusCode.Created);

    private static Task<HttpResponseMessage> Add(HttpClient c, Guid g, PlanResourceDetailDto d, string text) =>
        c.PostJsonAsync($"{Plans(g)}/{d.Plan.Id}/items", new AddListItemRequest(Guid.NewGuid(), d.Version, text));

    private static Task<HttpResponseMessage> Tick(HttpClient c, Guid g, Guid list, Guid item, int version, bool? ticked = true) =>
        c.PatchJsonAsync($"{Plans(g)}/{list}/items/{item}", new SetListItemRequest(Guid.NewGuid(), version, ticked));

    private static async Task<PlanDto> Legacy(HttpClient c, Guid g, string action, Func<PlanCommand, PlanCommand>? shape = null)
    {
        var current = await (await c.GetAsync($"/groups/{g}/planning?month={ThisMonth}", Ct)).ReadAsync<PlanDto>();
        var command = new PlanCommand(Guid.NewGuid(), current.Version, ThisMonth, action);
        var r = await c.PostJsonAsync($"/groups/{g}/planning", shape?.Invoke(command) ?? command);
        Assert.True(r.IsSuccessStatusCode, action + " " + await r.Content.ReadAsStringAsync(Ct));
        return await r.ReadAsync<PlanDto>();
    }

    [Fact]
    public async Task A_reconnecting_shopper_reads_the_missed_tick_before_resuming_live_updates()
    {
        var owner = NewPerson("Owner");
        var friend = NewPerson("Shopper");
        var g = (await owner.Client.CreateGroupAsync()).Id;
        await friend.Client.JoinAsync(owner.Client, g);
        var list = await NewList(owner.Client, g, "Shopping");
        var path = $"{Plans(g)}/{list.Plan.Id}";
        await using var first = await ListenAsync(owner, g);
        await using (var second = await ListenAsync(friend, g))
        {
            list = await Expect(Add(owner.Client, g, list, "Coffee"));
            await HeardAsync(g, list.Version, first, second);
        }

        var item = list.Items!.Single().Id;
        var tick = await Expect(Tick(owner.Client, g, list.Plan.Id, item, list.Version));
        await HeardAsync(g, tick.Version, first);
        await using var rejoined = await ListenAsync(friend, g);
        Assert.Equal(HttpStatusCode.Conflict, await Status(Tick(friend.Client, g, list.Plan.Id, item, list.Version, false)));
        var caughtUp = await Expect(friend.Client.GetAsync(path, Ct));
        Assert.Equal(tick.Version, caughtUp.Version);
        Assert.True(caughtUp.Items!.Single().Ticked);
        var untick = await Expect(Tick(friend.Client, g, list.Plan.Id, item, caughtUp.Version, false));
        await HeardAsync(g, untick.Version, first, rejoined);
        var final = await Expect(owner.Client.GetAsync(path, Ct));
        Assert.Equal(untick.Version, final.Version);
        Assert.False(final.Items!.Single().Ticked);
        Assert.Equal(1, final.Plan.ItemsLeft);
    }

    [Fact]
    public async Task Claim_and_release_are_visible_to_both_clients_without_recording_a_payment()
    {
        var owner = NewPerson("Owner");
        var friend = NewPerson("Friend");
        var g = (await owner.Client.CreateGroupAsync()).Id;
        await friend.Client.JoinAsync(owner.Client, g);
        var board = await Legacy(owner.Client, g, "bill", x => x with
        {
            Title = "Power", Category = "utilities", AmountMinor = 8000, DueOn = Today.AddDays(3)
        });
        var bill = board.Items.Single().Id;
        await using var first = await ListenAsync(owner, g);
        await using var second = await ListenAsync(friend, g);
        foreach (var action in new[] { "claim", "release" })
        {
            var result = await Legacy(friend.Client, g, action, x => x with { ItemId = bill });
            await HeardAsync(g, result.Version, first, second);
            foreach (var client in new[] { owner.Client, friend.Client })
            {
                var detail = await Expect(client.GetAsync($"{Plans(g)}/{bill}", Ct));
                Assert.Equal(result.Version, detail.Version);
                Assert.Equal(action == "claim" ? (Guid?)result.MeId : null, detail.Plan.ClaimedBy);
                Assert.Equal(8000, detail.Plan.RemainingMinor);
                Assert.Equal(0, detail.Plan.UsedMinor);
                Assert.Equal(action, detail.Activity.First().Action);
            }
        }
    }

    [Fact]
    public async Task Every_device_of_every_member_hears_each_committed_change_typed_or_legacy()
    {
        var owner = NewPerson("Owner");
        var friend = NewPerson("Friend");
        var g = (await owner.Client.CreateGroupAsync()).Id;
        await friend.Client.JoinAsync(owner.Client, g);
        await using var phone = await ListenAsync(owner, g);
        await using var laptop = await ListenAsync(owner, g);
        await using var flatmate = await ListenAsync(friend, g);

        var d = await NewList(owner.Client, g, "Shop");
        await HeardAsync(g, d.Version, phone, laptop, flatmate);
        d = await Expect(Add(friend.Client, g, d, "Milk"));
        await HeardAsync(g, d.Version, phone, laptop, flatmate);
        d = await Expect(Tick(friend.Client, g, d.Plan.Id, d.Items!.Single().Id, d.Version));
        await HeardAsync(g, d.Version, phone, laptop, flatmate);

        // /planning commits through the same path and is announced the same way; reads in between announce nothing.
        var legacy = await Legacy(owner.Client, g, "bill", x => x with
        {
            Title = "Power", Category = "utilities", AmountMinor = 8000, DueOn = Today.AddDays(3)
        });
        await HeardAsync(g, legacy.Version, phone, laptop, flatmate);
    }

    [Fact]
    public async Task Outsiders_are_refused_and_a_connection_hears_only_the_groups_it_joined()
    {
        var owner = NewPerson("Owner");
        var neighbour = NewPerson("Neighbour");
        var g = (await owner.Client.CreateGroupAsync()).Id;
        var other = (await neighbour.Client.CreateGroupAsync()).Id;

        // No bearer token, no connection: anonymous callers and guest tokens never reach the hub.
        var anonymous = await Assert.ThrowsAsync<HttpRequestException>(() => ConnectAsync(null));
        Assert.Equal((HttpStatusCode?)HttpStatusCode.Unauthorized, anonymous.StatusCode);
        var guest = await Assert.ThrowsAsync<HttpRequestException>(() => ConnectAsync(null, "?guest_token=" + Guid.NewGuid()));
        Assert.Equal((HttpStatusCode?)HttpStatusCode.Unauthorized, guest.StatusCode);

        // A signed-in outsider cannot join a group they are not in, nor one that does not exist.
        await using var eve = await ListenAsync(neighbour, other);
        await Assert.ThrowsAsync<HubException>(() => eve.JoinAsync(g));
        await Assert.ThrowsAsync<HubException>(() => eve.JoinAsync(Guid.NewGuid()));

        await owner.Client.JoinAsync(neighbour.Client, other);
        await using var phone = await ListenAsync(owner, g);
        var mine = await NewList(owner.Client, g, "Mine");
        Assert.Equal((g, mine.Version), await phone.NextAsync());
        // The neighbour's first event is their own group's: nothing of g reached them.
        var theirs = await NewList(neighbour.Client, other, "Theirs");
        Assert.Equal((other, theirs.Version), await eve.NextAsync());
        // A member of both who joined only g hears only g.
        mine = await Expect(Add(owner.Client, g, mine, "Milk"));
        Assert.Equal((g, mine.Version), await phone.NextAsync());

        await phone.JoinAsync(other);
        theirs = await Expect(Add(neighbour.Client, other, theirs, "Bread"));
        Assert.Equal((other, theirs.Version), await phone.NextAsync());
        Assert.Equal((other, theirs.Version), await eve.NextAsync());
    }

    [Fact]
    public async Task Stale_replayed_and_rejected_writes_announce_nothing()
    {
        var owner = NewPerson("Owner");
        var friend = NewPerson("Friend");
        var stranger = NewPerson("Stranger");
        await stranger.Client.MeAsync();
        var g = (await owner.Client.CreateGroupAsync()).Id;
        await friend.Client.JoinAsync(owner.Client, g);
        await using var phone = await ListenAsync(owner, g);
        await using var flatmate = await ListenAsync(friend, g);

        var d = await NewList(owner.Client, g, "Shop");
        await HeardAsync(g, d.Version, phone, flatmate);
        var items = $"{Plans(g)}/{d.Plan.Id}/items";
        var key = Guid.NewGuid().ToString();
        var once = new AddListItemRequest(Guid.NewGuid(), d.Version, "Milk");
        d = await Expect(owner.Client.PostJsonAsync(items, once, key));
        await HeardAsync(g, d.Version, phone, flatmate);
        var milk = d.Items!.Single().Id;

        // The same idempotency key replays the stored answer: nothing runs, so nothing is announced again.
        Assert.Equal(d.Version, (await Expect(owner.Client.PostJsonAsync(items, once, key))).Version);
        // The same operation ID on the current version, a stale version, a bad request and an outsider all change nothing.
        Assert.Equal(HttpStatusCode.Conflict, await Status(owner.Client.PostJsonAsync(items, once with { Version = d.Version })));
        Assert.Equal(HttpStatusCode.Conflict, await Status(Tick(friend.Client, g, d.Plan.Id, milk, d.Version - 1)));
        Assert.Equal(HttpStatusCode.BadRequest, await Status(Add(friend.Client, g, d, " ")));
        Assert.Equal(HttpStatusCode.BadRequest, await Status(Tick(friend.Client, g, d.Plan.Id, milk, d.Version, null)));
        Assert.Equal(HttpStatusCode.NotFound, await Status(Tick(stranger.Client, g, d.Plan.Id, milk, d.Version)));

        // So the next thing each connection hears is the next commit.
        var next = await Expect(Tick(friend.Client, g, d.Plan.Id, milk, d.Version));
        await HeardAsync(g, next.Version, phone, flatmate);
    }

    [Fact]
    public async Task Leaving_stops_one_connection_hearing_one_group()
    {
        var owner = NewPerson("Owner");
        var g = (await owner.Client.CreateGroupAsync()).Id;
        var h = (await owner.Client.CreateGroupAsync()).Id;
        await using var phone = await ListenAsync(owner, g, h);
        await using var laptop = await ListenAsync(owner, g);

        await phone.LeaveAsync(g);
        await phone.LeaveAsync(Guid.NewGuid()); // never joined: nothing to leave
        var d = await NewList(owner.Client, g, "Shop");
        Assert.Equal((g, d.Version), await laptop.NextAsync());
        // The phone left g only: the next thing it hears is h's change.
        var e = await NewList(owner.Client, h, "Elsewhere");
        Assert.Equal((h, e.Version), await phone.NextAsync());

        await phone.JoinAsync(g);
        d = await Expect(Add(owner.Client, g, d, "Milk"));
        await HeardAsync(g, d.Version, phone, laptop);
    }

    [Fact]
    public async Task A_removed_member_hears_nothing_more_even_while_still_connected()
    {
        var owner = NewPerson("Owner");
        var friend = NewPerson("Friend");
        var g = (await owner.Client.CreateGroupAsync()).Id;
        var h = (await friend.Client.CreateGroupAsync()).Id;
        await friend.Client.JoinAsync(owner.Client, g);
        var removed = (await (await friend.Client.GetAsync($"/groups/{g}/planning?month={ThisMonth}", Ct)).ReadAsync<PlanDto>()).MeId;
        await using var phone = await ListenAsync(owner, g);
        await using var theirs = await ListenAsync(friend, g, h);

        var household = await Legacy(owner.Client, g, "household");
        await HeardAsync(g, household.Version, phone, theirs);
        var removal = await Legacy(owner.Client, g, "remove", x => x with { MemberId = removed });
        Assert.Equal((g, removal.Version), await phone.NextAsync());
        var after = await NewList(owner.Client, g, "After");
        Assert.Equal((g, after.Version), await phone.NextAsync());

        // Still connected and still in its old channel, it heard neither: its next event is its own group's.
        var own = await NewList(friend.Client, h, "Own");
        Assert.Equal((h, own.Version), await theirs.NextAsync());
        Assert.Equal(HubConnectionState.Connected, theirs.Connection.State);
        await Assert.ThrowsAsync<HubException>(() => theirs.JoinAsync(g));
    }

    [Fact]
    public async Task A_connection_closes_when_its_token_expires()
    {
        var owner = NewPerson("Owner");
        var g = (await owner.Client.CreateGroupAsync()).Id;
        await using var steady = await ListenAsync(owner, g);
        await using var brief = await ListenAsync(owner with { Token = ShortLived(owner.Sub, TimeSpan.FromSeconds(4)) }, g);

        await brief.Closed.WaitAsync(TimeSpan.FromSeconds(30), Ct);
        Assert.Equal(HubConnectionState.Disconnected, brief.Connection.State);
        // Only the expired one: a connection on a live token carries on.
        var d = await NewList(owner.Client, g, "Still here");
        Assert.Equal((g, d.Version), await steady.NextAsync());
        Assert.Equal(HubConnectionState.Connected, steady.Connection.State);
    }
}
