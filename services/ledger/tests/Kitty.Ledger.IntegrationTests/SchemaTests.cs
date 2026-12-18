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
    public async Task Retired_personal_tables_are_absent_after_migrations_and_group_tables_remain()
    {
        using var scope = factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<LedgerDbContext>();
        var ct = TestContext.Current.CancellationToken;

        Assert.Empty(await db.Database.GetPendingMigrationsAsync(ct));
        // Group tables in the same query prove it looks in the right schema, so the retired ones being missing means something.
        var present = await db.Database.SqlQueryRaw<string>("""
            SELECT table_name::text AS "Value" FROM information_schema.tables
            WHERE table_schema = current_schema()
              AND table_name IN ('Bills', 'BillPayments', 'PaySettings',
                                 'Groups', 'Expenses', 'PlanBoards', 'PlanRecords', 'RecurringSchedules', 'SupportingDocuments')
            """).ToListAsync(ct);

        string[] expected = ["Expenses", "Groups", "PlanBoards", "PlanRecords", "RecurringSchedules", "SupportingDocuments"];
        Assert.Equal(expected, present.Order(StringComparer.Ordinal));
    }
}
