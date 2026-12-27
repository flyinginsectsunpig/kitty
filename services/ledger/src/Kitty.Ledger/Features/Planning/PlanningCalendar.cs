using Kitty.Ledger.Data;
using Kitty.Ledger.Data.Entities;
using Kitty.Ledger.Domain.Planning;
using Kitty.Ledger.Features.Notifications;
using Microsoft.EntityFrameworkCore;
using Kind = Kitty.Contracts.Notify.V1.NotificationRequested.Types.Kind;

namespace Kitty.Ledger.Features.Planning;

// Separate from the automatic expense scheduler. An occurrence never proves payment.
public sealed class PlanningCalendar(LedgerDbContext db, Notifier notifier)
{
    public async Task<int> RunAsync(Guid groupId, DateOnly today, CancellationToken ct)
    {
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        await PlanningEndpoints.LockAsync(db, groupId, ct);
        var board = await PlanningEndpoints.Boards(db).SingleAsync(b => b.GroupId == groupId, ct);
        var cutoff = today.AddDays(31);
        foreach (var series in board.Items.Where(i => i.SeriesId != null).GroupBy(i => i.SeriesId).ToArray())
        {
            var original = series.Single(i => i.Id == i.SeriesId);
            var anchor = original.DueOn!.Value;
            var last = series.Max(i => i.DueOn!.Value);
            int offset = (last.Year - anchor.Year) * 12 + last.Month - anchor.Month;
            var (amount, estimated) = Defaults(original);
            for (var n = 0; n < 12 && last < cutoff; n++)
            {
                last = FinanceRules.MonthlyDue(anchor, ++offset);
                if (last > cutoff) break;
                var next = new PlanRecord
                {
                    GroupId = groupId, Id = Guid.NewGuid(), CreatorId = original.CreatorId,
                    Kind = "bill", DueOn = last, Title = original.Title, Category = original.Category,
                    SeriesId = original.Id, Estimated = estimated, AmountMinor = amount
                };
                db.PlanRecords.Add(next);
                db.PlanEntries.Add(new PlanEntry
                {
                    GroupId = groupId, ItemId = next.Id, Id = Guid.NewGuid(), Sequence = ++board.Version,
                    ActorId = original.CreatorId, Action = "scheduled", Note = "", Date = today
                });
            }
        }
        var queued = 0;
        var byItem = board.Events.ToLookup(e => e.ItemId);
        if (board.Alerts.Count > 0 && board.Items.Any(i => i.Kind == "bill" && !i.Cancelled &&
            i.DueOn >= today && i.DueOn <= today.AddDays(1) && (i.Estimated || PlanningEndpoints.Amounts(i, byItem[i.Id]).Remaining > 0)))
        {
            var users = await db.Members.Where(m => m.GroupId == groupId && m.UserId != null)
                .ToDictionaryAsync(m => m.Id, m => m.UserId!.Value, ct);
            foreach (var alert in board.Alerts.Where(a => a.LastSent == null || a.LastSent < today))
            {
                if (!users.TryGetValue(alert.MemberId, out var user)) continue;
                notifier.Queue(user, Kind.Reminder, "Kitty", "A shared bill is due soon. Open your plan to check it.", groupId);
                alert.LastSent = today;
                queued++;
            }
        }
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return queued;
    }

    /// <summary>
    /// What a new month of a series starts at: the estimate its first record kept when finalised, otherwise that record as it
    /// stands. A series finalised before estimates were kept has nothing to go back to, so it repeats its total.
    /// </summary>
    public static (long AmountMinor, bool Estimated) Defaults(PlanRecord original) =>
        original.SeriesEstimateMinor is { } estimate ? (estimate, true) : (original.AmountMinor, original.Estimated);
}

public sealed class PlanningWorker(IServiceScopeFactory scopes, TimeProvider clock, ILogger<PlanningWorker> logger) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromMinutes(15), clock);
        while (await timer.WaitForNextTickAsync(stoppingToken))
        {
            try
            {
                await using var scope = scopes.CreateAsyncScope();
                var db = scope.ServiceProvider.GetRequiredService<LedgerDbContext>();
                var groups = await db.PlanBoards.Where(b => b.Alerts.Any() || b.Items.Any(i => i.SeriesId != null))
                    .Select(b => b.GroupId).ToListAsync(stoppingToken);
                foreach (var id in groups)
                {
                    try
                    {
                        await using var job = scopes.CreateAsyncScope();
                        await job.ServiceProvider.GetRequiredService<PlanningCalendar>().RunAsync(id, PlanningEndpoints.Today(clock), stoppingToken);
                    }
                    catch (Exception) when (!stoppingToken.IsCancellationRequested)
                    {
                        logger.LogWarning("A planning calendar could not refresh. Retrying on the next cycle.");
                    }
                }
            }
            catch (Exception) when (!stoppingToken.IsCancellationRequested)
            {
                logger.LogWarning("Planning calendars unavailable. Retrying on the next cycle.");
            }
        }
    }
}
