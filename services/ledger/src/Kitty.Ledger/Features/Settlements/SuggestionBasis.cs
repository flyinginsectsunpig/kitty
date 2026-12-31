using System.Security.Cryptography;
using System.Text;
using Kitty.Ledger.Data;
using Kitty.Ledger.Domain.Balances;
using Kitty.Ledger.Features.Balances;
using Microsoft.EntityFrameworkCore;

namespace Kitty.Ledger.Features.Settlements;

/// <summary>
/// What a suggested payment was worked out from, as an opaque version: marking it as paid sends the version back, and it is
/// refused once anything in that currency has changed. Deleted rows count too, so undoing a payment or adding the same expense
/// again never brings an old version back. A change in another currency leaves it alone.
/// </summary>
public static class SuggestionBasis
{
    /// <summary>
    /// Each currency's rows, digested. Read it with the balances in one snapshot, or under the group lock every ledger
    /// write takes.
    /// </summary>
    public static async Task<IReadOnlyDictionary<string, string>> LoadAsync(LedgerDbContext db, Guid groupId, CancellationToken ct)
    {
        var expenses = await db.Expenses.AsNoTracking().Where(e => e.GroupId == groupId)
            .Select(e => new { e.Id, e.Currency, e.Version, Deleted = e.DeletedAt != null }).ToListAsync(ct);
        var settlements = await db.Settlements.AsNoTracking().Where(s => s.GroupId == groupId)
            .Select(s => new { s.Id, s.Currency, Deleted = s.DeletedAt != null }).ToListAsync(ct);

        return expenses.Select(e => (Currency: e.Currency.Trim(), Row: $"expense:{e.Id:N}:{e.Version}:{e.Deleted}"))
            .Concat(settlements.Select(s => (Currency: s.Currency.Trim(), Row: $"settlement:{s.Id:N}:{s.Deleted}")))
            .GroupBy(r => r.Currency, r => r.Row, StringComparer.Ordinal)
            .ToDictionary(g => g.Key, g => Digest(g.Order(StringComparer.Ordinal)), StringComparer.Ordinal);
    }

    /// <summary>The payments that would settle one currency, each with its version.</summary>
    public static List<TransferDto> Transfers(Guid groupId, string currency, IReadOnlyDictionary<Guid, long> nets, string basis) =>
        DebtSimplifier.Simplify(nets).Select(t => new TransferDto(t.From, t.To, t.Minor,
            Digest([$"{groupId:N}", currency, $"{t.From:N}", $"{t.To:N}", $"{t.Minor}", basis]))).ToList();

    /// <summary>Whether this payment is one the ledger would suggest right now, at the version it was sent with. Asked under the group lock.</summary>
    public static async Task<bool> IsCurrentAsync(LedgerDbContext db, Guid groupId, SettlementWriteDto body, CancellationToken ct)
    {
        var nets = await BalanceQueries.NetByCurrencyAsync(db, groupId, ct);
        if (!nets.TryGetValue(body.Currency, out var net)) return false;
        var basis = await LoadAsync(db, groupId, ct);
        return Transfers(groupId, body.Currency, net, basis[body.Currency])
            .Contains(new TransferDto(body.FromMemberId, body.ToMemberId, body.AmountMinor, body.SuggestionVersion));
    }

    /// <summary>
    /// Whether a payment that says neither which suggestion it is nor that it was entered by hand (an app from before versions)
    /// may be one already recorded: the same money between the same two. With nothing else ever in the group, no suggestion
    /// could have led to it. Asked under the group lock.
    /// </summary>
    public static async Task<bool> MayRepeatAsync(LedgerDbContext db, Guid groupId, SettlementWriteDto body, CancellationToken ct)
    {
        var recorded = await db.Settlements.AsNoTracking().Where(s => s.GroupId == groupId)
            .Select(s => new
            {
                Same = s.DeletedAt == null && s.FromMemberId == body.FromMemberId && s.ToMemberId == body.ToMemberId &&
                    s.Currency == body.Currency && s.AmountMinor == body.AmountMinor,
            }).ToListAsync(ct);
        return recorded.Any(s => s.Same) &&
            (recorded.Any(s => !s.Same) || await db.Expenses.AsNoTracking().AnyAsync(e => e.GroupId == groupId, ct));
    }

    private static string Digest(IEnumerable<string> parts) =>
        Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(string.Join('\n', parts))));
}
