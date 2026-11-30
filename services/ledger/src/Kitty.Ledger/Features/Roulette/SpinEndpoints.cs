using System.Security.Cryptography;
using Kitty.Ledger.Data;
using Kitty.Ledger.Domain;
using Kitty.Ledger.Domain.Roulette;
using Kitty.Ledger.Features.Balances;
using Kitty.Ledger.Features.Expenses;
using Kitty.Ledger.Features.Groups;
using Kitty.Ledger.Infrastructure;
using Kitty.Ledger.Infrastructure.Audit;
using Kitty.Ledger.Infrastructure.Errors;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace Kitty.Ledger.Features.Roulette;

public sealed record SpinTicketsDto(Guid MemberId, int Tickets);

/// <summary>ExpectedTickets: the tickets the person was shown; the spin is refused if they've changed since.</summary>
public sealed record SpinWriteDto(Guid Id, string Mode, IReadOnlyList<Guid> MemberIds, IReadOnlyList<SpinTicketsDto> ExpectedTickets);

public sealed record SpinEntryDto(Guid MemberId, string DisplayName, int Tickets, double Chance);

public sealed record SpinPreviewDto(string Mode, IReadOnlyList<SpinEntryDto> Entries);

/// <summary>A recorded spin. It is also the activity entry's snapshot, so the feed can name everyone.</summary>
public sealed record SpinDto(Guid Id, string Mode, IReadOnlyList<SpinEntryDto> Entries, Guid WinnerMemberId, string WinnerDisplayName,
    Guid SpunByMemberId, string SpunByDisplayName, DateTimeOffset CreatedAt);

/// <summary>
/// "Who pays?" (phase 6b): the chances before a spin, and the spin itself. The ledger draws the winner and keeps the
/// spin only as its activity entry; nothing here touches anyone's balance.
/// </summary>
public static class SpinEndpoints
{
    public const string EntityType = "spin";
    private const string Equal = "equal";
    private const string Weighted = "weighted";

    public static void MapSpins(this RouteGroupBuilder group)
    {
        var spins = group.MapGroup("/spins").WithTags("Roulette");
        spins.MapGet("/preview", PreviewAsync).WithName("PreviewSpin").Produces<SpinPreviewDto>();
        spins.MapPost("/", CreateAsync).WithName("CreateSpin").Produces<SpinDto>(StatusCodes.Status201Created);
    }

    private static async Task<IResult> PreviewAsync(Guid groupId, LedgerDbContext db, CancellationToken ct,
        [FromQuery] string? mode = null, [FromQuery] Guid[]? memberIds = null)
    {
        var (entries, problem) = await OddsAsync(db, groupId, mode, memberIds, ct);
        return problem ?? Results.Ok(new SpinPreviewDto(mode!, entries!));
    }

    private static async Task<IResult> CreateAsync(Guid groupId, SpinWriteDto body, HttpContext http, LedgerDbContext db,
        AuditWriter audit, TimeProvider clock, CancellationToken ct)
    {
        if (body.Id == Guid.Empty) return ApiError.Validation("id must be a client-generated UUID.");
        var (entries, problem) = await OddsAsync(db, groupId, body.Mode, body.MemberIds, ct);
        if (problem is not null) return problem;
        if (body.ExpectedTickets is null || body.ExpectedTickets.Any(t => t is null))
            return ApiError.Validation("expectedTickets must list the tickets each person was shown.");
        if (await db.AuditEntries.AnyAsync(a => a.GroupId == groupId && a.EntityType == EntityType && a.EntityId == body.Id, ct))
            return ApiError.Conflict(ErrorCodes.AlreadyExists);

        var shown = body.ExpectedTickets.Select(t => (t.MemberId, t.Tickets)).ToHashSet();
        var now = entries!.Select(e => (e.MemberId, e.Tickets)).ToHashSet();
        if (shown.Count != body.ExpectedTickets.Count || !shown.SetEquals(now))
            return ApiError.Conflict(ErrorCodes.ChancesChanged, "The chances changed. Check them and spin again.");

        var winner = SpinOdds.Draw(entries!.Select(e => new SpinOdd(e.MemberId, e.Tickets, e.Chance)).ToList(), RandomNumberGenerator.GetInt32);
        var caller = GroupMemberFilter.CallerMember(http);
        var dto = new SpinDto(body.Id, body.Mode, entries!, winner, entries!.Single(e => e.MemberId == winner).DisplayName,
            caller.Member.Id, caller.Member.DisplayName, clock.NowMicros());

        audit.Record(caller.User.Id, groupId, EntityType, body.Id, AuditActions.Created, null, dto);
        await db.SaveChangesAsync(ct);
        return Results.Created($"/groups/{groupId}/spins/{body.Id}", dto);
    }

    /// <summary>Everyone's tickets for this spin, in member order, or the problem with the request.</summary>
    private static async Task<(IReadOnlyList<SpinEntryDto>? Entries, IResult? Problem)> OddsAsync(LedgerDbContext db, Guid groupId,
        string? mode, IReadOnlyList<Guid>? memberIds, CancellationToken ct)
    {
        if (mode is not (Equal or Weighted)) return (null, ApiError.Validation("mode must be 'equal' or 'weighted'."));
        var ids = MemberOrder.Sort((memberIds ?? []).Distinct());
        if (ids.Count < 2) return (null, ApiError.Validation("Pick at least two people."));

        var names = await db.Members.AsNoTracking().Where(m => m.GroupId == groupId && ids.Contains(m.Id))
            .ToDictionaryAsync(m => m.Id, m => m.DisplayName, ct);
        if (names.Count != ids.Count) return (null, ApiError.BadRequest(ErrorCodes.MemberNotInGroup, "Everyone in a spin must be in this group."));

        var spinMode = mode == Weighted ? SpinMode.Weighted : SpinMode.Equal;
        IReadOnlyDictionary<Guid, long> nets = new Dictionary<Guid, long>();
        if (spinMode == SpinMode.Weighted)
        {
            // The group's own currency: rows in other currencies count at their saved rate; ones with no rate are left out.
            var groupCurrency = await ExpenseEndpoints.GroupCurrencyAsync(db, groupId, ct);
            nets = (await BalanceQueries.LoadAsync(db, groupId, ct)).Converted(groupCurrency).Nets;
        }

        var odds = SpinOdds.Compute(spinMode, ids, nets);
        return (odds.Select(o => new SpinEntryDto(o.MemberId, names[o.MemberId], o.Tickets, o.Chance)).ToList(), null);
    }
}
