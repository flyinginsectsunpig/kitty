using Kitty.Ledger.Data.Entities;
using Kitty.Ledger.Features.Planning;

namespace Kitty.Ledger.UnitTests;

public class SeriesEstimateUnitTests
{
    private static PlanRecord Seed(long amount, bool estimated, long? kept = null)
    {
        var id = Guid.NewGuid();
        return new PlanRecord
        {
            Id = id, SeriesId = id, Kind = "bill", Title = "Electricity", Category = "utilities",
            AmountMinor = amount, Estimated = estimated, SeriesEstimateMinor = kept, DueOn = new(2027, 1, 15)
        };
    }

    [Fact]
    public void An_unfinalised_estimate_seeds_later_months_with_itself()
    {
        Assert.Equal((120000L, true), PlanningCalendar.Defaults(Seed(120000, estimated: true)));
    }

    [Fact]
    public void A_finalised_seed_seeds_later_months_with_its_kept_estimate_not_its_total()
    {
        Assert.Equal((120000L, true), PlanningCalendar.Defaults(Seed(114000, estimated: false, kept: 120000)));
    }

    [Fact]
    public void An_exact_bill_repeats_its_amount_as_exact()
    {
        Assert.Equal((8000L, false), PlanningCalendar.Defaults(Seed(8000, estimated: false)));
    }

    [Fact]
    public void A_series_finalised_before_estimates_were_kept_repeats_its_total_without_guessing()
    {
        // Indistinguishable from an exact bill: nothing records that it was ever an estimate, so it stays as found.
        Assert.Equal((114000L, false), PlanningCalendar.Defaults(Seed(114000, estimated: false)));
    }

    [Fact]
    public void Defaults_never_change_the_seed()
    {
        var seed = Seed(114000, estimated: false, kept: 120000);

        PlanningCalendar.Defaults(seed);

        Assert.Equal((114000L, false, (long?)120000), (seed.AmountMinor, seed.Estimated, seed.SeriesEstimateMinor));
    }
}
