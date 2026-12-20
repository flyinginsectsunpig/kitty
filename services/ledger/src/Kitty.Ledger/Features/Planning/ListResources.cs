using Kitty.Ledger.Data;

namespace Kitty.Ledger.Features.Planning;

/// <summary>
/// A list's items, over the same writer, group lock, board version and operation IDs as every other plan write. A tick is
/// the state it should end in, never a toggle, so a repeated or crossed request cannot flip it back. Every item change runs
/// through the writer's one list method, where finishing a shop and realtime delivery can join the same transaction.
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
}
