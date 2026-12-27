using Kitty.Ledger.Data;
using Kitty.Ledger.Data.Entities;
using Kitty.Ledger.Domain.Splits;
using Kitty.Ledger.Features.Fx;
using Kitty.Ledger.Features.Groups;
using Kitty.Ledger.Features.Planning;
using Kitty.Ledger.Infrastructure.Errors;
using Microsoft.EntityFrameworkCore;

namespace Kitty.Ledger.Features.Balances;

/// <summary>
/// Removal settles a member in every currency first (PlanWriter), and a former member can never settle again, so nothing
/// already recorded about them may move what they owe or are owed, in any currency or once converted. An expense that names
/// them as a payer or in its split keeps its money exactly (currency, amount, rate, every payer and share) and is never
/// deleted; a payment to or from them, or a plan refund to them, is never undone. Every ledger write takes the group lock
/// removal takes and checks members after it, so a removal and a change never interleave; refusals come before any change.
/// Rows recorded before this guard stay as they are: nothing is rewritten.
/// </summary>
public static class FormerMemberGuard
{
    public const string Code = "former_member";

    private const string Correct = "record a new expense or payment between current members to correct the balance.";

    /// <summary>The group lock planning writes and removal take.</summary>
    public static Task LockAsync(LedgerDbContext db, Guid groupId, CancellationToken ct) => PlanningEndpoints.LockAsync(db, groupId, ct);

    /// <summary>Takes the group lock, then whether the caller is still a member: the filter looked before a removal could land.</summary>
    public static async Task<bool> LockedMemberAsync(LedgerDbContext db, Guid groupId, CallerContext caller, CancellationToken ct)
    {
        await LockAsync(db, groupId, ct);
        return await db.Members.AsNoTracking().AnyAsync(m => m.GroupId == groupId && m.Id == caller.Member.Id &&
            m.UserId == caller.User.Id && m.FormerUserId == null, ct);
    }

    /// <summary>Whether whoever set a schedule up is still a member: its expenses are added in their name. Asked under the group lock.</summary>
    public static Task<bool> CreatorActiveAsync(LedgerDbContext db, RecurringSchedule schedule, CancellationToken ct) =>
        db.Members.AsNoTracking().AnyAsync(m => m.GroupId == schedule.GroupId && m.UserId == schedule.CreatedByUserId &&
            m.FormerUserId == null, ct);

    /// <summary>The group's former members, with the names refusals give.</summary>
    public static Task<Dictionary<Guid, string>> FormerAsync(LedgerDbContext db, Guid groupId, CancellationToken ct) =>
        db.Members.AsNoTracking().Where(m => m.GroupId == groupId && m.FormerUserId != null)
            .ToDictionaryAsync(m => m.Id, m => m.DisplayName, ct);

    public static Dictionary<Guid, string> Former(IEnumerable<Member> members) =>
        members.Where(m => m.FormerUserId != null).ToDictionary(m => m.Id, m => m.DisplayName);

    /// <summary>The former members an expense names as a payer or in its split, whatever their amount.</summary>
    public static List<Guid> In(Expense e, IReadOnlyDictionary<Guid, string> former) =>
        e.Payers.Select(p => p.MemberId).Concat(e.Shares.Select(s => s.MemberId)).Distinct().Where(former.ContainsKey).ToList();

    /// <summary>
    /// Whether an edit leaves the expense's money as stored: same currency, amount and rate, and every payer and share the
    /// same member for the same amount. Converting spreads rounding over every row, so nobody's amount may move.
    /// </summary>
    public static bool SameMoney(Expense stored, string currency, long amountMinor, IEnumerable<(Guid Member, long Minor)> payers,
        IEnumerable<Share> shares, RateDecision rate) =>
        stored.Currency.Trim() == currency && stored.AmountMinor == amountMinor &&
        stored.FxRate == (rate as RateDecision.Rate)?.Value &&
        Same(stored.Payers.Select(p => (p.MemberId, p.AmountMinor)), payers) &&
        Same(stored.Shares.Select(s => (s.MemberId, s.AmountMinor)), shares.Select(s => (s.MemberId, s.Minor)));

    private static bool Same(IEnumerable<(Guid, long)> stored, IEnumerable<(Guid, long)> sent) =>
        stored.Order().SequenceEqual(sent.Order());

    /// <summary>
    /// The rate an expense naming a former member keeps while its currency and date stay and none is typed: the stored one,
    /// or none, never a fresh lookup that would quietly change what they owe once converted.
    /// </summary>
    public static RateDecision Kept(Expense stored, string groupCurrency) =>
        stored.FxRate is { } rate ? new RateDecision.Rate(rate, stored.FxRateDate, stored.FxRateSource ?? FxEndpoints.EcbSource)
        : stored.Currency.Trim() == groupCurrency ? new RateDecision.None() : new RateDecision.Missing();

    public static IResult Refused(string detail) => ApiError.Conflict(Code, detail);

    public static string ExpenseEdit(IEnumerable<Guid> who, IReadOnlyDictionary<Guid, string> former) =>
        $"{Names(who, former)} left the group, so this expense's amount, currency, rate, payers and split can't change: " +
        $"they can no longer settle a difference. You can still change its description, category or budget, or its date " +
        $"while the rate stays the same. Otherwise, {Correct}";

    public static string ExpenseDelete(IEnumerable<Guid> who, IReadOnlyDictionary<Guid, string> former) =>
        $"{Names(who, former)} left the group, so deleting this expense would change what they owe or are owed, and they " +
        $"can no longer settle it. Keep it, and {Correct}";

    public static string PaymentDelete(IEnumerable<Guid> who, IReadOnlyDictionary<Guid, string> former) =>
        $"{Names(who, former)} left the group, so deleting this payment would reopen a balance they can no longer settle. " +
        $"Keep it, and {Correct}";

    public static string PlanPaymentReverse(IEnumerable<Guid> who, IReadOnlyDictionary<Guid, string> former) =>
        $"{Names(who, former)} left the group, so reversing this payment would delete its expense and change what they owe " +
        $"or are owed. Keep it, and {Correct}";

    public static string RefundReverse(IEnumerable<Guid> who, IReadOnlyDictionary<Guid, string> former) =>
        $"{Names(who, former)} left the group, so reversing this refund would leave the pot owing them money they can no " +
        "longer collect. Keep it as recorded.";

    public static string TableSplit(IEnumerable<Guid> who, IReadOnlyDictionary<Guid, string> former) =>
        $"{Names(who, former)} left the group, so this bill can't be split onto them. Match any guest matched to them with a " +
        "current member and replace items they claimed so others can claim them; if they were paying, cancel the bill and " +
        "start it again.";

    public const string ScheduleResume = "Whoever set this schedule up left the group, so it can't add expenses again. Delete it and " +
        "set up a new one between current members.";

    /// <summary>"Sam", "Sam and Thandi", "Lee, Sam and Thandi": by name, so the same refusal always reads the same.</summary>
    private static string Names(IEnumerable<Guid> who, IReadOnlyDictionary<Guid, string> former)
    {
        var names = who.Distinct().Select(id => former[id]).Order(StringComparer.Ordinal).ToList();
        return names.Count == 1 ? names[0] : string.Join(", ", names.Take(names.Count - 1)) + " and " + names[^1];
    }
}
