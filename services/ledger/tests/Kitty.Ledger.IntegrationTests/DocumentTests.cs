using Microsoft.AspNetCore.TestHost;
using System.Net;
using System.Text.Json;
using Kitty.Ledger.Features.Documents;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace Kitty.Ledger.IntegrationTests;

[Collection(ApiCollection.Name)]
public class DocumentTests(LedgerApiFactory factory)
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;
    private static readonly byte[] Photo = Convert.FromBase64String("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=");

    [Fact]
    public async Task Only_parties_see_proof_and_only_recipient_responds_without_changing_balances()
    {
        var payer = factory.NewUser("Alex");
        var recipient = factory.NewUser("Jo");
        var recorder = factory.NewUser("Sam");
        var g = (await recorder.CreateGroupAsync("Home")).Id;
        await payer.JoinAsync(recorder, g);
        var joined = await recipient.JoinAsync(recorder, g);
        Guid M(string name) => joined.Members.Single(m => m.DisplayName == name).Id;
        var payment = await (await recorder.SettleAsync(g, M("Alex"), M("Jo"), 1200)).ReadAsync<CoveringSettlementDto>();
        var url = $"/groups/{g}/documents/payment/{payment.Id}";
        var balances = $"/groups/{g}/balances";
        var before = await payer.GetStringAsync(balances, Ct);
        var upload = new DocumentUpload(Guid.NewGuid(), 0, Photo, false, ExpectedRecipientId: (await recipient.MeAsync()).Id);
        var key = Guid.NewGuid().ToString();
        Assert.Equal(HttpStatusCode.NotFound, (await recorder.PostJsonAsync(url, upload)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await recipient.PostJsonAsync(url, upload)).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await payer.PostJsonAsync(url, upload with { GroupVisible = true })).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await payer.PostJsonAsync(url, upload with { Content = [1, 2] })).StatusCode);
        (await payer.PostJsonAsync(url, upload, key)).EnsureSuccessStatusCode();
        (await payer.PostJsonAsync(url, upload, key)).EnsureSuccessStatusCode();
        var file = $"{url}/{upload.Id}";
        Assert.Equal(HttpStatusCode.NotFound, (await recorder.GetAsync(file, Ct)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await recorder.GetAsync(url, Ct)).StatusCode);
        var result = await recipient.GetAsync(file, Ct);
        Assert.True(result.Headers.CacheControl?.NoStore);
        var rebuilt = await result.ReadAsync<DocumentContent>();
        if (Environment.GetEnvironmentVariable("KITTY_REAL_INSPECTION") == "1")
        {
            Assert.Equal("image/jpeg", rebuilt.MediaType);
            Assert.NotEqual(Photo, rebuilt.Content);
        }
        else Assert.Equal(Photo, rebuilt.Content);
        var folder = await (await recipient.GetAsync(url, Ct)).ReadAsync<FolderDto>();
        Assert.Single(folder.Documents);
        Assert.True(folder.CanRespond);
        Assert.False(folder.CanUpload);
        var response = new ResponseWrite(Guid.NewGuid(), 1, true);
        Assert.Equal(HttpStatusCode.NotFound, (await payer.PostJsonAsync(url + "/response", response)).StatusCode);
        (await recipient.PostJsonAsync(url + "/response", response)).EnsureSuccessStatusCode();
        Assert.Equal("received", (await (await payer.GetAsync(url, Ct)).ReadAsync<FolderDto>()).Status);
        Assert.Equal(HttpStatusCode.Conflict, (await recipient.PostJsonAsync(url + "/response", response with { Received = false })).StatusCode);
        (await recipient.PostJsonAsync(url + "/response", new ResponseWrite(Guid.NewGuid(), 2, false))).EnsureSuccessStatusCode();
        Assert.Equal("disputed", (await (await payer.GetAsync(url, Ct)).ReadAsync<FolderDto>()).Status);
        Assert.Equal(HttpStatusCode.NotFound, (await recipient.DeleteAsync(file + "?version=3", null)).StatusCode);
        (await payer.DeleteAsync(file + "?version=3", null)).EnsureSuccessStatusCode();
        Assert.Equal(HttpStatusCode.NotFound, (await recipient.GetAsync(file, Ct)).StatusCode);
        Assert.Equal(before, await payer.GetStringAsync(balances, Ct));
    }

    [Fact]
    public async Task Expense_sharing_is_explicit_and_old_versions_are_inaccessible()
    {
        var owner = factory.NewUser("Owner");
        var member = factory.NewUser("Member");
        var g = (await owner.CreateGroupAsync("Bills")).Id;
        var joined = await member.JoinAsync(owner, g);
        var me = joined.Members.Single(m => m.DisplayName == "Owner").Id;
        var expense = await owner.SpendAsync(g, 5000, me, joined.Members.Select(m => m.Id).ToArray(), "Food", new(2026, 12, 1));
        var url = $"/groups/{g}/documents/expense/{expense}";
        var doc = new DocumentUpload(Guid.NewGuid(), 0, Photo, false);
        var empty = await member.GetStringAsync(url, Ct);
        (await owner.PostJsonAsync(url, doc)).EnsureSuccessStatusCode();
        Assert.Equal(empty, await member.GetStringAsync(url, Ct));
        Assert.Empty((await (await member.GetAsync(url, Ct)).ReadAsync<FolderDto>()).Documents);
        Assert.Equal(HttpStatusCode.NotFound, (await member.GetAsync($"{url}/{doc.Id}", Ct)).StatusCode);
        var next = new DocumentUpload(Guid.NewGuid(), 0, Photo, true, doc.Id);
        (await owner.PostJsonAsync(url, next)).EnsureSuccessStatusCode();
        Assert.Equal(HttpStatusCode.NotFound, (await owner.GetAsync($"{url}/{doc.Id}", Ct)).StatusCode);
        (await member.GetAsync($"{url}/{next.Id}", Ct)).EnsureSuccessStatusCode();
        await using var scope = factory.Services.CreateAsyncScope();
        await scope.ServiceProvider.GetRequiredService<DocumentStorage>().SweepAsync(
            scope.ServiceProvider.GetRequiredService<Kitty.Ledger.Data.LedgerDbContext>(), DateTimeOffset.UtcNow.AddMonths(13), Ct);
        Assert.Equal(HttpStatusCode.NotFound, (await member.GetAsync($"{url}/{next.Id}", Ct)).StatusCode);
    }

    [Fact]
    public async Task Placeholder_claim_does_not_grant_proof_or_change_an_upload_in_flight()
    {
        var owner = factory.NewUser("Owner");
        var guest = factory.NewUser("Guest");
        var group = await owner.CreateGroupAsync();
        var placeholder = await owner.AddPlaceholderAsync(group.Id, "Guest");
        var payment = await (await owner.SettleAsync(group.Id, group.Members.Single().Id, placeholder.Id, 1000))
            .ReadAsync<CoveringSettlementDto>();
        var url = $"/groups/{group.Id}/documents/payment/{payment.Id}";
        var first = new DocumentUpload(Guid.NewGuid(), 0, Photo, false);
        (await owner.PostJsonAsync(url, first)).EnsureSuccessStatusCode();
        var invite = await owner.CreateInviteAsync(group.Id, placeholder.Id);
        (await guest.PostJsonAsync($"/invites/{invite.Token}/accept", new { })).EnsureSuccessStatusCode();
        var stale = new DocumentUpload(Guid.NewGuid(), 1, Photo, false);
        Assert.Equal(HttpStatusCode.Conflict, (await owner.PostJsonAsync(url, stale)).StatusCode);
        Assert.Equal(HttpStatusCode.Conflict, (await owner.PostJsonAsync(url, stale with { ReplaceId = first.Id })).StatusCode);
        Assert.Empty((await (await guest.GetAsync(url, Ct)).ReadAsync<FolderDto>()).Documents);
        Assert.Equal(HttpStatusCode.NotFound, (await guest.GetAsync($"{url}/{first.Id}", Ct)).StatusCode);
        (await owner.DeleteAsync($"/groups/{group.Id}/settlements/{payment.Id}", null)).EnsureSuccessStatusCode();
        Assert.Equal(HttpStatusCode.NotFound, (await owner.GetAsync($"{url}/{first.Id}", Ct)).StatusCode);
    }

    [Fact]
    public async Task Two_page_pdf_round_trips_and_only_one_competing_response_wins()
    {
        var owner = factory.NewUser("Owner");
        var recipient = factory.NewUser("Recipient");
        var group = await owner.CreateGroupAsync();
        var joined = await recipient.JoinAsync(owner, group.Id);
        var payee = joined.Members.Single(x => x.DisplayName == "Recipient");
        var payment = await (await owner.SettleAsync(group.Id, group.Members.Single().Id, payee.Id, 3000))
            .ReadAsync<CoveringSettlementDto>();
        var url = $"/groups/{group.Id}/documents/payment/{payment.Id}";
        // Two synthetic pages with a black rectangle each. No personal data.
        var input = Convert.FromBase64String("JVBERi0xLjQKMSAwIG9iago8PCAvVHlwZSAvQ2F0YWxvZyAvUGFnZXMgMiAwIFIgPj4KZW5kb2JqCjIgMCBvYmoKPDwgL1R5cGUgL1BhZ2VzIC9LaWRzIFszIDAgUiA0IDAgUl0gL0NvdW50IDIgPj4KZW5kb2JqCjMgMCBvYmoKPDwgL1R5cGUgL1BhZ2UgL1BhcmVudCAyIDAgUiAvTWVkaWFCb3ggWzAgMCA5MDAgMTIwMF0gL1Jlc291cmNlcyA8PCA+PiAvQ29udGVudHMgNSAwIFIgPj4KZW5kb2JqCjQgMCBvYmoKPDwgL1R5cGUgL1BhZ2UgL1BhcmVudCAyIDAgUiAvTWVkaWFCb3ggWzAgMCA5MDAgMTIwMF0gL1Jlc291cmNlcyA8PCA+PiAvQ29udGVudHMgNSAwIFIgPj4KZW5kb2JqCjUgMCBvYmoKPDwgL0xlbmd0aCAyNCA+PgpzdHJlYW0KMCAwIDMwMCA1MDAgcmUgZiAgICAgICAgCmVuZHN0cmVhbQplbmRvYmoKeHJlZgowIDYKMDAwMDAwMDAwMCA2NTUzNSBmIAowMDAwMDAwMDA5IDAwMDAwIG4gCjAwMDAwMDAwNTggMDAwMDAgbiAKMDAwMDAwMDEyMSAwMDAwMCBuIAowMDAwMDAwMjI2IDAwMDAwIG4gCjAwMDAwMDAzMzEgMDAwMDAgbiAKdHJhaWxlcgo8PCAvU2l6ZSA2IC9Sb290IDEgMCBSID4+CnN0YXJ0eHJlZgo0MDUKJSVFT0YK");
        var upload = new DocumentUpload(Guid.NewGuid(), 0, input, false, ExpectedRecipientId: payee.UserId);
        (await owner.PostJsonAsync(url, upload)).EnsureSuccessStatusCode();
        var copy = await (await recipient.GetAsync($"{url}/{upload.Id}", Ct)).ReadAsync<DocumentContent>();
        Assert.Equal("application/pdf", copy.MediaType);
        if (Environment.GetEnvironmentVariable("KITTY_REAL_INSPECTION") == "1")
        {
            Assert.NotEqual(input, copy.Content);
            Assert.Contains("/Count 2", System.Text.Encoding.Latin1.GetString(copy.Content));
            var broken = new DocumentUpload(Guid.NewGuid(), 1, "%PDF-1.7 invalid document startxref 1 %%EOF"u8.ToArray(),
                false, ExpectedRecipientId: payee.UserId);
            Assert.Equal(HttpStatusCode.BadRequest, (await owner.PostJsonAsync(url, broken)).StatusCode);
        }
        var results = await Task.WhenAll(new[] { true, false }.Select(value =>
            recipient.PostJsonAsync(url + "/response", new ResponseWrite(Guid.NewGuid(), 1, value))));
        Assert.Single(results, x => x.StatusCode == HttpStatusCode.NoContent);
        Assert.Single(results, x => x.StatusCode == HttpStatusCode.Conflict);
    }

    [Theory]
    [InlineData("expense", "reject", 400)]
    [InlineData("expense", "unavailable", 503)]
    [InlineData("expense", "timeout", 503)]
    [InlineData("bill", "reject", 400)]
    [InlineData("bill", "unavailable", 503)]
    [InlineData("bill", "timeout", 503)]
    public async Task Failed_inspection_never_publishes_a_file(string kind, string outcome, int status)
    {
        await using var isolated = factory.WithWebHostBuilder(b => b.ConfigureTestServices(services =>
            services.AddSingleton<IDocumentInspection>(new TestDocumentInspection(outcome))));
        var owner = factory.NewUser("Owner");
        var group = await owner.CreateGroupAsync();
        var me = group.Members.Single().Id;
        var parent = kind == "bill" ? await BillAsync(owner, group.Id)
            : await owner.SpendAsync(group.Id, 1000, me, [me], "Milk", new(2026, 12, 3));
        var url = $"/groups/{group.Id}/documents/{kind}/{parent}";
        using var client = isolated.CreateClient();
        client.DefaultRequestHeaders.Authorization = owner.DefaultRequestHeaders.Authorization;
        foreach (var shared in new[] { false, true })
            Assert.Equal(status, (int)(await client.PostJsonAsync(url, new DocumentUpload(Guid.NewGuid(), 0, Photo, shared))).StatusCode);
        Assert.Empty((await (await owner.GetAsync(url, Ct)).ReadAsync<FolderDto>()).Documents);
        await using var scope = factory.Services.CreateAsyncScope();
        Assert.False(await scope.ServiceProvider.GetRequiredService<Kitty.Ledger.Data.LedgerDbContext>().SupportingDocuments
            .AnyAsync(d => d.ParentId == parent, Ct));
    }

    [Fact]
    public async Task Bill_invoice_stays_private_unless_shared_and_only_the_bills_people_attach()
    {
        var owner = factory.NewUser("Owner");
        var member = factory.NewUser("Member");
        var stranger = factory.NewUser("Stranger");
        var g = (await owner.CreateGroupAsync("Bills")).Id;
        await member.JoinAsync(owner, g);
        var bill = await BillAsync(owner, g);
        var url = $"/groups/{g}/documents/bill/{bill}";
        var folder = await (await member.GetAsync(url, Ct)).ReadAsync<FolderDto>();
        Assert.False(folder.CanUpload);
        Assert.False(folder.CanRespond);
        Assert.Empty(folder.Documents);
        Assert.Equal(HttpStatusCode.NotFound, (await member.PostJsonAsync(url, new DocumentUpload(Guid.NewGuid(), 0, Photo, true))).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await stranger.GetAsync(url, Ct)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await stranger.PostJsonAsync(url, new DocumentUpload(Guid.NewGuid(), 0, Photo, true))).StatusCode);
        // A bill has no recipient, so naming one is a stale audience.
        Assert.Equal(HttpStatusCode.Conflict, (await owner.PostJsonAsync(url,
            new DocumentUpload(Guid.NewGuid(), 0, Photo, false, ExpectedRecipientId: (await member.MeAsync()).Id))).StatusCode);

        var mine = new DocumentUpload(Guid.NewGuid(), 0, Photo, false);
        (await owner.PostJsonAsync(url, mine)).EnsureSuccessStatusCode();
        Assert.Empty((await (await member.GetAsync(url, Ct)).ReadAsync<FolderDto>()).Documents);
        Assert.Equal(HttpStatusCode.NotFound, (await member.GetAsync($"{url}/{mine.Id}", Ct)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await stranger.GetAsync($"{url}/{mine.Id}", Ct)).StatusCode);
        var own = Assert.Single((await (await owner.GetAsync(url, Ct)).ReadAsync<FolderDto>()).Documents);
        Assert.False(own.GroupVisible);
        Assert.True(own.CanWithdraw);

        var shared = new DocumentUpload(Guid.NewGuid(), 0, Photo, true);
        (await owner.PostJsonAsync(url, shared)).EnsureSuccessStatusCode();
        var seen = Assert.Single((await (await member.GetAsync(url, Ct)).ReadAsync<FolderDto>()).Documents);
        Assert.Equal(shared.Id, seen.Id);
        Assert.True(seen.GroupVisible);
        Assert.False(seen.CanWithdraw);
        var copy = await member.GetAsync($"{url}/{shared.Id}", Ct);
        Assert.True(copy.Headers.CacheControl?.NoStore);
        Assert.NotEmpty((await copy.ReadAsync<DocumentContent>()).Content);
        Assert.Equal(HttpStatusCode.NotFound, (await stranger.GetAsync($"{url}/{shared.Id}", Ct)).StatusCode);
        Assert.Equal(2, (await (await owner.GetAsync(url, Ct)).ReadAsync<FolderDto>()).Documents.Length);

        Assert.Equal(HttpStatusCode.NotFound, (await member.DeleteAsync($"{url}/{shared.Id}?version=0", null)).StatusCode);
        (await owner.DeleteAsync($"{url}/{shared.Id}?version=0", null)).EnsureSuccessStatusCode();
        Assert.Equal(HttpStatusCode.NotFound, (await member.GetAsync($"{url}/{shared.Id}", Ct)).StatusCode);
        Assert.Empty((await (await member.GetAsync(url, Ct)).ReadAsync<FolderDto>()).Documents);
    }

    // A one-off bill created by owner; its creator may attach invoices.
    private static async Task<Guid> BillAsync(HttpClient owner, Guid group)
    {
        var plans = $"/groups/{group}/plans";
        var version = (await (await owner.GetAsync(plans, Ct)).ReadAsync<JsonElement>()).GetProperty("version").GetInt32();
        var due = DateOnly.FromDateTime(DateTime.UtcNow.AddHours(2)).AddDays(5); // the ledger's planning day runs at UTC+2
        var created = await owner.PostJsonAsync(plans, new
        {
            id = Guid.NewGuid(), version, kind = "bill", title = "Power", category = "utilities", targetMinor = 9000L, dueOn = due
        });
        Assert.True(created.StatusCode == HttpStatusCode.Created, await created.Content.ReadAsStringAsync(Ct));
        return (await created.ReadAsync<JsonElement>()).GetProperty("plan").GetProperty("id").GetGuid();
    }
}

internal sealed class TestDocumentInspection(string outcome = "accept") : IDocumentInspection
{
    public Task<byte[]?> InspectAsync(byte[] bytes, CancellationToken ct) => outcome switch
    {
        "reject" => Task.FromResult<byte[]?>(null),
        "unavailable" => throw new IOException("Unavailable"),
        "timeout" => throw new IOException("Timeout", new TimeoutException()),
        _ => Task.FromResult<byte[]?>(bytes)
    };
}
