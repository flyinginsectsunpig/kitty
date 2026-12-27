using Kitty.Ledger.Data;

namespace Kitty.Ledger.Features.Planning;

/// <summary>
/// A list's items, over the same writer, group lock, board version and operation IDs as every other plan write. A tick is
/// the state it should end in, never a toggle, so a repeated or crossed request cannot flip it back. Every item change runs
/// through the writer, where realtime delivery can join the same transaction; finishing a shop takes its ticked items off
/// in the same transaction as its one expense.
/// </summary>
public static class ListResources
{
    public static void MapListItems(this RouteGroupBuilder group)
    {
        group.MapPost("/plans/{planId:guid}/items", AddAsync).WithTags("Plans").WithName("AddListItem")
            .Produces<PlanResourceDetailDto>();
        group.MapPatch("/plans/{planId:guid}/items/{itemId:guid}", SetAsync).WithTags("Plans").WithName("SetListItem")
            .Produces<PlanResourceDetailDto>();
        group.MapPut("/plans/{planId:guid}/items/order", ReorderAsync).WithTags("Plans").WithName("ReorderListItems")
            .Produces<PlanResourceDetailDto>();
        group.MapPost("/plans/{planId:guid}/checkout", CheckoutAsync).WithTags("Plans").WithName("CheckoutList")
            .Produces<PlanResourceDetailDto>();
    }

    private static Task<IResult> AddAsync(Guid groupId, Guid planId, AddListItemRequest body, LedgerDbContext db,
        HttpContext http, TimeProvider clock, PlanWriter writer, CancellationToken ct) =>
        PlanResources.OperateAsync(groupId, planId, body.Id, body.Version, null, (_, cmd) => cmd with
        {
            Action = "add_item",
            List = new ListChange(Text: body.Text, Quantity: body.Quantity, EstimatedPriceMinor: body.EstimatedPriceMinor)
        }, db, http, clock, writer, ct);

    private static Task<IResult> SetAsync(Guid groupId, Guid planId, Guid itemId, SetListItemRequest body, LedgerDbContext db,
        HttpContext http, TimeProvider clock, PlanWriter writer, CancellationToken ct) =>
        PlanResources.OperateAsync(groupId, planId, body.Id, body.Version, null, (_, cmd) => cmd with
        {
            Action = body.Ticked switch
            {
                true => "tick_item", false => "untick_item", null => throw new PlanProblem("Send ticked as true or false.")
            },
            List = new ListChange(ItemId: itemId)
        }, db, http, clock, writer, ct);

    private static Task<IResult> ReorderAsync(Guid groupId, Guid planId, ReorderListItemsRequest body, LedgerDbContext db,
        HttpContext http, TimeProvider clock, PlanWriter writer, CancellationToken ct) =>
        PlanResources.OperateAsync(groupId, planId, body.Id, body.Version, null,
            (_, cmd) => cmd with { Action = "reorder_items", List = new ListChange(Order: body.ItemIds) }, db, http, clock, writer, ct);

    /// <summary>Finishes a shop; only this route carries what the writer needs to do it.</summary>
    private static Task<IResult> CheckoutAsync(Guid groupId, Guid planId, CheckoutListRequest body, LedgerDbContext db,
        HttpContext http, TimeProvider clock, PlanWriter writer, CancellationToken ct) =>
        PlanResources.OperateAsync(groupId, planId, body.Id, body.Version, body.Note, (_, cmd) => cmd with
        {
            Action = "checkout", AmountMinor = body.AmountMinor, Weights = body.Weights,
            Date = body.Date ?? throw new PlanProblem("Choose the date of the shop."),
            List = new ListChange(),
            Checkout = new CheckoutChange(body.Mode ?? throw new PlanProblem("Choose how the shop is paid: split, household or pot."),
                body.TickedIds ?? throw new PlanProblem("Send every ticked item on this list once."), body.BudgetId, body.PotId)
        }, db, http, clock, writer, ct);
}
