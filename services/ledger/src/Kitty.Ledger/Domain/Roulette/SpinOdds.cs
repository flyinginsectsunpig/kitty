namespace Kitty.Ledger.Domain.Roulette;

public enum SpinMode { Equal, Weighted }

/// <summary>One person's place in a spin: whole tickets, and the share of all tickets they make.</summary>
public sealed record SpinOdd(Guid MemberId, int Tickets, double Chance);

/// <summary>"Who pays?": everyone's tickets, and the draw over them (phase 6b design).</summary>
public static class SpinOdds
{
    private const long MaxTickets = 10;

    /// <summary>
    /// Equal: one ticket each. Weighted: <c>1 + 9 × debt ÷ biggest debt</c> rounded to the nearest whole ticket (halves
    /// up), so someone square or owed keeps 1 and the biggest debtor gets 10. Debt is a negative net; a missing net is square.
    /// </summary>
    public static IReadOnlyList<SpinOdd> Compute(SpinMode mode, IReadOnlyList<Guid> memberIds, IReadOnlyDictionary<Guid, long> nets)
    {
        var debts = memberIds.Select(id => mode == SpinMode.Weighted ? Math.Max(0, -nets.GetValueOrDefault(id)) : 0).ToList();
        var biggest = debts.Count == 0 ? 0 : debts.Max();
        var tickets = debts.Select(d => biggest == 0 ? 1 : (int)(1 + ((MaxTickets - 1) * d + biggest / 2) / biggest)).ToList();
        var total = tickets.Sum();
        return memberIds.Select((id, i) => new SpinOdd(id, tickets[i], Math.Round((double)tickets[i] / total, 4))).ToList();
    }

    /// <summary>Picks a winner: <paramref name="next"/>(total) gives a ticket number in [0, total).</summary>
    public static Guid Draw(IReadOnlyList<SpinOdd> odds, Func<int, int> next)
    {
        var ticket = next(odds.Sum(o => o.Tickets));
        foreach (var o in odds)
        {
            if (ticket < o.Tickets) return o.MemberId;
            ticket -= o.Tickets;
        }
        throw new ArgumentOutOfRangeException(nameof(next), "The ticket drawn is past the last one.");
    }
}
