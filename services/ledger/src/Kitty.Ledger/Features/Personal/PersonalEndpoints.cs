using System.Globalization;
using Kitty.Ledger.Data;
using Kitty.Ledger.Data.Entities;
using Kitty.Ledger.Domain;
using Kitty.Ledger.Domain.Personal;
using Kitty.Ledger.Domain.Splits;
using Kitty.Ledger.Infrastructure.Auth;
using Kitty.Ledger.Infrastructure.Errors;
using Microsoft.EntityFrameworkCore;

namespace Kitty.Ledger.Features.Personal;

/// <summary>
/// Someone's own bills and pay (redesign piece 2). Private: every query is scoped to the caller, and another person's bill
/// is "not found". Periods and due dates are worked out on read from the phone's date; nothing is scheduled.
/// </summary>
public static class PersonalEndpoints
{
    public static void MapPersonal(this IEndpointRouteBuilder app)
    {
        var me = app.MapGroup("/me").WithTags("Personal");
        me.MapGet("/personal", ReadAsync).WithName("GetPersonal").Produces<PersonalDto>();
        me.MapPost("/bills", CreateAsync).WithName("CreateBill").Produces<BillLineDto>(StatusCodes.Status201Created);
        me.MapPut("/bills/{billId:guid}", UpdateAsync).WithName("UpdateBill").Produces<BillLineDto>();
        me.MapDelete("/bills/{billId:guid}", DeleteAsync).WithName("DeleteBill").Produces(StatusCodes.Status204NoContent);
        me.MapPut("/bills/{billId:guid}/payments/{dueOn}", PayAsync).WithName("PayBill").Produces(StatusCodes.Status204NoContent);
        me.MapDelete("/bills/{billId:guid}/payments/{dueOn}", UnpayAsync).WithName("UnpayBill").Produces(StatusCodes.Status204NoContent);
        me.MapPut("/pay", SetPayAsync).WithName("SetPay").Produces<PayDto>();
        me.MapDelete("/pay", ClearPayAsync).WithName("ClearPay").Produces(StatusCodes.Status204NoContent);
    }

    private static async Task<IResult> ReadAsync(string? today, ICurrentUser current, LedgerDbContext db, CancellationToken ct)
    {
        if (!TryDate(today, out var day)) return ApiError.Validation("today must be a date, yyyy-MM-dd.");
        var user = await current.GetAsync(ct);
        var pay = await db.PaySettings.AsNoTracking().FirstOrDefaultAsync(p => p.UserId == user.Id, ct);
        var period = PayPeriods.For(pay?.Payday ?? 1, day);

        // Ticks this period, for any of the person's bills: a bill deleted or moved after it was paid still counts here.
        var payments = await (from p in db.BillPayments.AsNoTracking()
                              join b in db.Bills on p.BillId equals b.Id
                              where b.UserId == user.Id && p.DueOn >= period.Start && p.DueOn <= period.End
                              select p).ToListAsync(ct);
        var paidIds = payments.Select(p => p.BillId).ToList();
        var bills = await db.Bills.AsNoTracking()
            .Where(b => b.UserId == user.Id && (b.DeletedAt == null || paidIds.Contains(b.Id))).ToListAsync(ct);

        var now = new List<BillLineDto>();
        var later = new List<BillLineDto>();
        foreach (var b in bills)
        {
            var paid = payments.FirstOrDefault(p => p.BillId == b.Id);
            if (b.DeletedAt is not null) now.Add(Line(b, paid!.DueOn, paid, removed: true));
            else if (paid is not null) now.Add(Line(b, Due(b, period) ?? paid.DueOn, paid));
            else if (b.Repeat == BillRepeat.Once && b.OnDate > period.End) later.Add(Line(b, b.OnDate.Value, null));
            else if (Due(b, period) is { } due) now.Add(Line(b, due, null));
        }
        return Results.Ok(new PersonalDto(
            pay is null ? null : ToDto(pay),
            new PeriodDto(period.Start, period.End),
            now.OrderBy(l => l.Paid).ThenBy(l => l.DueOn).ThenBy(l => l.Name, StringComparer.Ordinal).ToList(),
            later.OrderBy(l => l.DueOn).ThenBy(l => l.Name, StringComparer.Ordinal).ToList()));
    }

    private static async Task<IResult> CreateAsync(CreateBillDto body, ICurrentUser current, LedgerDbContext db, CancellationToken ct)
    {
        if (Invalid(body.Name, body.ExpectedMinor, body.Currency, body.Repeat, body.DayOfMonth, body.OnDate, body.Today) is { } error)
            return ApiError.Validation(error);
        var user = await current.GetAsync(ct);
        if (await BeforePeriodAsync(db, user.Id, body.Repeat, body.OnDate, body.Today, ct)) return ApiError.Validation(PastOneOff);
        if (await db.Bills.AnyAsync(b => b.Id == body.Id, ct)) return ApiError.Validation("A bill with this id already exists.");

        var bill = new Bill
        {
            Id = body.Id, UserId = user.Id, Name = body.Name.Trim(), Currency = body.Currency, CreatedAt = DateTimeOffset.UtcNow,
        };
        Apply(bill, body.ExpectedMinor, body.Varies, body.Repeat, body.DayOfMonth, body.OnDate);
        db.Bills.Add(bill);
        await db.SaveChangesAsync(ct);
        return Results.Created($"/me/bills/{bill.Id}", await LineAsync(db, user.Id, bill, body.Today, ct));
    }

    private static async Task<IResult> UpdateAsync(Guid billId, UpdateBillDto body, ICurrentUser current, LedgerDbContext db, CancellationToken ct)
    {
        if (Invalid(body.Name, body.ExpectedMinor, body.Currency, body.Repeat, body.DayOfMonth, body.OnDate, body.Today) is { } error)
            return ApiError.Validation(error);
        var user = await current.GetAsync(ct);
        var bill = await FindAsync(db, user.Id, billId, ct);
        if (bill is null) return ApiError.NotFound();
        if (await BeforePeriodAsync(db, user.Id, body.Repeat, body.OnDate, body.Today, ct)) return ApiError.Validation(PastOneOff);

        bill.Name = body.Name.Trim();
        bill.Currency = body.Currency;
        Apply(bill, body.ExpectedMinor, body.Varies, body.Repeat, body.DayOfMonth, body.OnDate);
        await db.SaveChangesAsync(ct);
        return Results.Ok(await LineAsync(db, user.Id, bill, body.Today, ct));
    }

    private static async Task<IResult> DeleteAsync(Guid billId, ICurrentUser current, LedgerDbContext db, CancellationToken ct)
    {
        var user = await current.GetAsync(ct);
        var bill = await FindAsync(db, user.Id, billId, ct);
        if (bill is null) return ApiError.NotFound();
        bill.DeletedAt = DateTimeOffset.UtcNow;
        await db.SaveChangesAsync(ct);
        return Results.NoContent();
    }

    private static async Task<IResult> PayAsync(Guid billId, string dueOn, PayBillDto body, ICurrentUser current, LedgerDbContext db, CancellationToken ct)
    {
        if (!TryDate(dueOn, out var due)) return ApiError.Validation("dueOn must be a date, yyyy-MM-dd.");
        if (body.ActualMinor is <= 0 or > SplitCalculator.MaxTotalMinor) return ApiError.Validation("actualMinor must be positive.");
        var user = await current.GetAsync(ct);
        if (await FindAsync(db, user.Id, billId, ct) is null) return ApiError.NotFound();

        var payment = await db.BillPayments.FirstOrDefaultAsync(p => p.BillId == billId && p.DueOn == due, ct);
        if (payment is null) db.BillPayments.Add(new BillPayment { BillId = billId, DueOn = due, ActualMinor = body.ActualMinor, PaidAt = DateTimeOffset.UtcNow });
        else payment.ActualMinor = body.ActualMinor;
        await db.SaveChangesAsync(ct);
        return Results.NoContent();
    }

    private static async Task<IResult> UnpayAsync(Guid billId, string dueOn, ICurrentUser current, LedgerDbContext db, CancellationToken ct)
    {
        if (!TryDate(dueOn, out var due)) return ApiError.Validation("dueOn must be a date, yyyy-MM-dd.");
        var user = await current.GetAsync(ct);
        if (await FindAsync(db, user.Id, billId, ct) is null) return ApiError.NotFound();
        await db.BillPayments.Where(p => p.BillId == billId && p.DueOn == due).ExecuteDeleteAsync(ct);
        return Results.NoContent();
    }

    private static async Task<IResult> SetPayAsync(PayDto body, ICurrentUser current, LedgerDbContext db, CancellationToken ct)
    {
        if (body.PayMinor is <= 0 or > SplitCalculator.MaxTotalMinor) return ApiError.Validation("payMinor must be positive.");
        if (body.Payday is < 1 or > 31) return ApiError.Validation("payday must be 1–31.");
        if (!Currencies.IsSupported(body.Currency)) return ApiError.Validation("Unknown currency.");
        var user = await current.GetAsync(ct);
        var pay = await db.PaySettings.FirstOrDefaultAsync(p => p.UserId == user.Id, ct);
        if (pay is null) db.PaySettings.Add(pay = new PaySettings { UserId = user.Id, Currency = body.Currency });
        pay.PayMinor = body.PayMinor;
        pay.Currency = body.Currency;
        pay.Payday = body.Payday;
        await db.SaveChangesAsync(ct);
        return Results.Ok(ToDto(pay));
    }

    private static async Task<IResult> ClearPayAsync(ICurrentUser current, LedgerDbContext db, CancellationToken ct)
    {
        var user = await current.GetAsync(ct);
        await db.PaySettings.Where(p => p.UserId == user.Id).ExecuteDeleteAsync(ct);
        return Results.NoContent();
    }

    /// <summary>When a bill falls due in a period, or null if it doesn't (a one-off dated outside it).</summary>
    private static DateOnly? Due(Bill b, Period p) => b.Repeat == BillRepeat.Monthly
        ? PayPeriods.MonthlyDue(b.DayOfMonth!.Value, p)
        : b.OnDate is { } on && on >= p.Start && on <= p.End ? on : null;

    /// <summary>One bill as it stands in the period containing <paramref name="today"/>.</summary>
    private static async Task<BillLineDto> LineAsync(LedgerDbContext db, Guid userId, Bill b, DateOnly today, CancellationToken ct)
    {
        var payday = await db.PaySettings.Where(p => p.UserId == userId).Select(p => (int?)p.Payday).FirstOrDefaultAsync(ct);
        var period = PayPeriods.For(payday ?? 1, today);
        var due = Due(b, period) ?? b.OnDate!.Value;
        var payment = await db.BillPayments.AsNoTracking()
            .FirstOrDefaultAsync(p => p.BillId == b.Id && p.DueOn >= period.Start && p.DueOn <= period.End, ct);
        return Line(b, Due(b, period) ?? payment?.DueOn ?? due, payment);
    }

    private static BillLineDto Line(Bill b, DateOnly due, BillPayment? payment, bool removed = false) =>
        new(b.Id, b.Name, b.ExpectedMinor, b.Currency.Trim(), b.Varies, b.Repeat == BillRepeat.Monthly ? "monthly" : "once",
            b.DayOfMonth, b.OnDate, due, payment is not null, payment?.ActualMinor, payment?.DueOn, removed);

    private const string PastOneOff = "onDate is before this pay period: a one-off bill can't be dated in the past.";

    /// <summary>A one-off dated before the current period would never show anywhere (no carry-over), so it's refused.</summary>
    private static async Task<bool> BeforePeriodAsync(LedgerDbContext db, Guid userId, string? repeat, DateOnly? on, DateOnly today, CancellationToken ct)
    {
        if (repeat != "once" || on is null) return false;
        var payday = await db.PaySettings.Where(p => p.UserId == userId).Select(p => (int?)p.Payday).FirstOrDefaultAsync(ct);
        return on < PayPeriods.For(payday ?? 1, today).Start;
    }

    private static PayDto ToDto(PaySettings p) => new(p.PayMinor, p.Currency.Trim(), p.Payday);

    private static Task<Bill?> FindAsync(LedgerDbContext db, Guid userId, Guid billId, CancellationToken ct) =>
        db.Bills.FirstOrDefaultAsync(b => b.Id == billId && b.UserId == userId && b.DeletedAt == null, ct);

    private static void Apply(Bill bill, long expected, bool varies, string repeat, int? day, DateOnly? on)
    {
        bill.ExpectedMinor = expected;
        bill.Varies = varies;
        bill.Repeat = repeat == "monthly" ? BillRepeat.Monthly : BillRepeat.Once;
        bill.DayOfMonth = bill.Repeat == BillRepeat.Monthly ? day : null;
        bill.OnDate = bill.Repeat == BillRepeat.Once ? on : null;
    }

    /// <summary>Why a bill can't be saved, or null.</summary>
    private static string? Invalid(string? name, long expected, string? currency, string? repeat, int? day, DateOnly? on, DateOnly today)
    {
        var trimmed = name?.Trim() ?? "";
        if (trimmed.Length is < 1 or > 100) return "name must be 1–100 characters.";
        if (expected is <= 0 or > SplitCalculator.MaxTotalMinor) return "expectedMinor must be positive.";
        if (currency is null || !Currencies.IsSupported(currency)) return "Unknown currency.";
        return repeat switch
        {
            "monthly" when day is >= 1 and <= 31 => null,
            "monthly" => "dayOfMonth must be 1–31 for a monthly bill.",
            "once" when on is null => "onDate is needed for a one-off bill.",
            "once" when on > today.AddDays(366) => "onDate can be at most a year away.",
            "once" => null,
            _ => "repeat must be \"monthly\" or \"once\".",
        };
    }

    private static bool TryDate(string? s, out DateOnly date) =>
        DateOnly.TryParseExact(s, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out date);
}
