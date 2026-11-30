using System.Security.Cryptography;
using Kitty.Ledger.Domain.Roulette;

namespace Kitty.Ledger.UnitTests;

public class SpinOddsTests
{
    private static readonly Guid A = Guid.Parse("00000000-0000-0000-0000-00000000000a");
    private static readonly Guid B = Guid.Parse("00000000-0000-0000-0000-00000000000b");
    private static readonly Guid C = Guid.Parse("00000000-0000-0000-0000-00000000000c");

    private static int[] Tickets(SpinMode mode, Guid[] members, Dictionary<Guid, long> nets) =>
        SpinOdds.Compute(mode, members, nets).Select(o => o.Tickets).ToArray();

    [Fact]
    public void Equal_gives_everyone_one_ticket()
    {
        var odds = SpinOdds.Compute(SpinMode.Equal, [A, B], new Dictionary<Guid, long> { [A] = -500, [B] = 500 });
        Assert.Equal([1, 1], odds.Select(o => o.Tickets));
        Assert.Equal([0.5, 0.5], odds.Select(o => o.Chance));
        Assert.Equal([A, B], odds.Select(o => o.MemberId));
    }

    [Fact]
    public void Weighted_biggest_debtor_gets_ten_and_owed_gets_one() =>
        Assert.Equal([10, 4, 1], Tickets(SpinMode.Weighted, [A, B, C], new() { [A] = -10000, [B] = -3700, [C] = 13700 }));

    [Fact]
    public void Weighted_halves_round_up() =>
        Assert.Equal([10, 6], Tickets(SpinMode.Weighted, [A, B], new() { [A] = -100, [B] = -50 }));

    [Fact]
    public void Weighted_with_nobody_owing_is_equal()
    {
        Assert.Equal([1, 1, 1], Tickets(SpinMode.Weighted, [A, B, C], new() { [A] = 0, [B] = 100, [C] = 0 }));
        Assert.Equal([1, 1], Tickets(SpinMode.Weighted, [A, B], new()));
    }

    [Fact]
    public void Missing_net_counts_as_square() =>
        Assert.Equal([10, 1], Tickets(SpinMode.Weighted, [A, B], new() { [A] = -100 }));

    [Fact]
    public void Draw_walks_cumulative_tickets()
    {
        var odds = new[] { new SpinOdd(A, 10, 0), new SpinOdd(B, 4, 0), new SpinOdd(C, 1, 0) };
        Guid DrawWith(int r) => SpinOdds.Draw(odds, total =>
        {
            Assert.Equal(15, total);
            return r;
        });
        Assert.Equal(A, DrawWith(0));
        Assert.Equal(A, DrawWith(9));
        Assert.Equal(B, DrawWith(10));
        Assert.Equal(B, DrawWith(13));
        Assert.Equal(C, DrawWith(14));
    }

    [Fact]
    public void Draw_with_secure_random_matches_the_chances()
    {
        var odds = new[] { new SpinOdd(A, 10, 0), new SpinOdd(B, 1, 0) };
        const int draws = 20000;
        var wins = Enumerable.Range(0, draws).Count(_ => SpinOdds.Draw(odds, RandomNumberGenerator.GetInt32) == A);
        Assert.InRange((double)wins / draws, 10.0 / 11 - 0.02, 10.0 / 11 + 0.02);
    }

    [Fact]
    public void Weighted_debt_at_the_largest_amount_does_not_overflow() =>
        Assert.Equal([10, 1], Tickets(SpinMode.Weighted, [A, B], new() { [A] = -10_000_000_000, [B] = -1 }));
}
