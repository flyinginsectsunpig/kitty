namespace Kitty.Ledger.Data.Entities;

// One version per parent serialises changes to the evidence a recipient sees.
public sealed class DocumentFolder
{
    public Guid GroupId { get; set; }
    public required string Kind { get; set; }
    public Guid ParentId { get; set; }
    public int Version { get; set; }
}

public sealed class SupportingDocument
{
    public Guid Id { get; set; }
    public Guid GroupId { get; set; }
    public required string Kind { get; set; }
    public Guid ParentId { get; set; }
    public Guid OwnerId { get; set; }
    public Guid? RecipientId { get; set; }
    public bool GroupVisible { get; set; }
    public required string MediaType { get; set; }
    public required string Digest { get; set; }
    public int Size { get; set; }
    public int Version { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
    public DateTimeOffset ExpiresAt { get; set; }
    public DateTimeOffset? WithdrawnAt { get; set; }
    public DateTimeOffset? PurgedAt { get; set; }
    public Guid ObjectId { get; set; }
}

public sealed class PaymentResponse
{
    public Guid Id { get; set; }
    public Guid SettlementId { get; set; }
    public Guid RecipientId { get; set; }
    public Guid PayerId { get; set; }
    public bool Received { get; set; }
    public int Version { get; set; }
    public DateTimeOffset At { get; set; }
}
