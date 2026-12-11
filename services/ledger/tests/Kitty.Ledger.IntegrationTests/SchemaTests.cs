using Kitty.Ledger.Data;
using Kitty.Ledger.Data.Entities;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace Kitty.Ledger.IntegrationTests;

[Collection(ApiCollection.Name)]
public class SchemaTests(LedgerApiFactory factory)
{
    [Fact]
    public async Task Migrations_apply_and_member_user_is_unique_per_group()
    {
        using var scope = factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<LedgerDbContext>();
        var now = DateTimeOffset.UtcNow;

        var user = new User { Id = Guid.NewGuid(), KeycloakSub = $"sub-{Guid.NewGuid()}", DisplayName = "Thandi", Email = "t@example.com" };
        var group = new Group { Id = Guid.NewGuid(), Name = "Flat 4B", BaseCurrency = "ZAR", CreatedByUserId = user.Id, CreatedAt = now };
        db.AddRange(user, group,
            new Member { Id = Guid.NewGuid(), GroupId = group.Id, DisplayName = "Thandi", UserId = user.Id, JoinedAt = now });
        await db.SaveChangesAsync(TestContext.Current.CancellationToken);

        db.Add(new Member { Id = Guid.NewGuid(), GroupId = group.Id, DisplayName = "Thandi again", UserId = user.Id, JoinedAt = now });
        await Assert.ThrowsAsync<DbUpdateException>(() => db.SaveChangesAsync(TestContext.Current.CancellationToken));
    }

    [Fact]
    public async Task Many_placeholders_without_users_are_allowed()
    {
        using var scope = factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<LedgerDbContext>();
        var now = DateTimeOffset.UtcNow;

        var user = new User { Id = Guid.NewGuid(), KeycloakSub = $"sub-{Guid.NewGuid()}", DisplayName = "Sam", Email = null };
        var group = new Group { Id = Guid.NewGuid(), Name = "Trip", BaseCurrency = "ZAR", CreatedByUserId = user.Id, CreatedAt = now };
        db.AddRange(user, group,
            new Member { Id = Guid.NewGuid(), GroupId = group.Id, DisplayName = "Gran", JoinedAt = now },
            new Member { Id = Guid.NewGuid(), GroupId = group.Id, DisplayName = "Uncle", JoinedAt = now });

        Assert.Equal(4, await db.SaveChangesAsync(TestContext.Current.CancellationToken));
    }

    [Fact]
    public async Task Personal_bills_and_pay_are_stored_and_a_bill_is_paid_at_most_once_per_due_date()
    {
        using var scope = factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<LedgerDbContext>();
        var ct = TestContext.Current.CancellationToken;
        var now = DateTimeOffset.UtcNow;

        var user = new User { Id = Guid.NewGuid(), KeycloakSub = $"sub-{Guid.NewGuid()}", DisplayName = "Zee", Email = null };
        var rent = new Bill
        {
            Id = Guid.NewGuid(), UserId = user.Id, Name = "Rent", ExpectedMinor = 600000, Currency = "ZAR", Varies = false,
            Repeat = BillRepeat.Monthly, DayOfMonth = 1, CreatedAt = now,
        };
        var service = new Bill
        {
            Id = Guid.NewGuid(), UserId = user.Id, Name = "Car service", ExpectedMinor = 250000, Currency = "ZAR", Varies = true,
            Repeat = BillRepeat.Once, OnDate = new DateOnly(2027, 3, 3), CreatedAt = now,
        };
        db.AddRange(user, rent, service,
            new PaySettings { UserId = user.Id, PayMinor = 1800000, Currency = "ZAR", Payday = 25 },
            new BillPayment { BillId = rent.Id, DueOn = new DateOnly(2026, 12, 1), ActualMinor = 600000, PaidAt = now });
        Assert.Equal(5, await db.SaveChangesAsync(ct));

        using var again = factory.Services.CreateScope(); // a fresh context, so the database's key is what refuses it
        var db2 = again.ServiceProvider.GetRequiredService<LedgerDbContext>();
        db2.Add(new BillPayment { BillId = rent.Id, DueOn = new DateOnly(2026, 12, 1), ActualMinor = 1, PaidAt = now });
        await Assert.ThrowsAsync<DbUpdateException>(() => db2.SaveChangesAsync(ct));
    }
}
