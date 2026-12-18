using System.Security.Cryptography;
using Kitty.Ledger.Data;
using Kitty.Ledger.Data.Entities;
using Kitty.Ledger.Features.Groups;
using Kitty.Ledger.Infrastructure.Errors;
using Microsoft.EntityFrameworkCore;
using Npgsql;

namespace Kitty.Ledger.Features.Documents;

public sealed record DocumentDto(Guid Id, string MediaType, int Size, DateTimeOffset ExpiresAt, bool CanWithdraw,
    bool GroupVisible, bool SharedWithRecipient, int Version);
public sealed record FolderDto(int Version, bool CanUpload, bool CanRespond, Guid? RecipientId,
    string Status, int ResponseVersion, DocumentDto[] Documents);
public sealed record DocumentUpload(Guid Id, int Version, byte[] Content, bool GroupVisible, Guid? ReplaceId = null, Guid? ExpectedRecipientId = null);
public sealed record DocumentContent(string MediaType, byte[] Content);
public sealed record ResponseWrite(Guid Id, int Version, bool Received);

public static class DocumentEndpoints
{
    public static void MapDocuments(this RouteGroupBuilder group)
    {
        var routes = group.MapGroup("/documents/{kind}/{parentId:guid}").WithTags("Documents");
        routes.MapGet("/", ListAsync).WithName("GetDocuments").Produces<FolderDto>();
        routes.MapPost("/", UploadAsync).WithName("AttachDocument").Produces(204);
        routes.MapGet("/{documentId:guid}", ReadAsync).WithName("DownloadDocument").Produces<DocumentContent>();
        routes.MapDelete("/{documentId:guid}", WithdrawAsync).WithName("WithdrawDocument").Produces(204);
        routes.MapPost("/response", RespondAsync).WithName("RespondToPayment").Produces(204);
    }

    private sealed record Access(Guid Actor, Guid? Payer, Guid? Recipient, bool CanUpload, bool CanRespond);

    private static async Task<Access?> AuthoriseAsync(Guid groupId, string kind, Guid parentId, HttpContext http,
        LedgerDbContext db, CancellationToken ct)
    {
        http.Response.Headers.CacheControl = "private, no-store";
        var caller = GroupMemberFilter.CallerMember(http);
        var actor = caller.User.Id;
        if (kind == "expense")
        {
            var expense = await db.Expenses.Where(e => e.GroupId == groupId && e.Id == parentId && e.DeletedAt == null)
                .Select(e => new { CanUpload = e.CreatedByUserId == actor || e.Payers.Any(p => p.MemberId == caller.Member.Id) })
                .SingleOrDefaultAsync(ct);
            return expense is null ? null : new Access(actor, null, null, expense.CanUpload, false);
        }
        if (kind == "bill")
        {
            var bill = await db.PlanRecords.AsNoTracking().SingleOrDefaultAsync(i => i.GroupId == groupId &&
                i.Id == parentId && (i.Kind == "bill" || i.Kind == "collection"), ct);
            return bill is null ? null : new Access(actor, null, null, bill.CreatorId == caller.Member.Id ||
                bill.ClaimedBy == caller.Member.Id || bill.HolderId == caller.Member.Id, false);
        }
        if (kind == "entry")
        {
            var entry = await db.PlanEntries.AsNoTracking().SingleOrDefaultAsync(e => e.GroupId == groupId &&
                e.Id == parentId && !e.Reversed && e.AmountMinor > 0, ct);
            if (entry == null || (entry.ActorId != caller.Member.Id && entry.MemberId != caller.Member.Id)) return null;
            var payer = await db.Members.Where(m => m.GroupId == groupId && m.Id == entry.ActorId).Select(m => m.UserId).SingleAsync(ct);
            var recipient = await db.Members.Where(m => m.GroupId == groupId && m.Id == entry.MemberId &&
                m.Id != entry.ActorId).Select(m => m.UserId).SingleOrDefaultAsync(ct);
            return new Access(actor, payer, recipient, entry.ActorId == caller.Member.Id, false);
        }
        if (kind != "payment") return null;
        var pair = await (from s in db.Settlements
                          join p in db.Members on s.FromMemberId equals p.Id
                          join r in db.Members on s.ToMemberId equals r.Id
                          where s.GroupId == groupId && s.Id == parentId && s.DeletedAt == null &&
                              p.GroupId == groupId && r.GroupId == groupId && (p.UserId == actor || r.UserId == actor)
                          select new { Payer = p.UserId, Recipient = r.UserId }).SingleOrDefaultAsync(ct);
        return pair is null ? null : new Access(actor, pair.Payer, pair.Recipient, pair.Payer == actor,
            pair.Recipient == actor && pair.Payer != null);
    }

    private static IQueryable<SupportingDocument> Visible(LedgerDbContext db, Guid groupId, string kind, Guid parentId,
        Access access, DateTimeOffset now) =>
        db.SupportingDocuments.Where(d => d.GroupId == groupId && d.Kind == kind && d.ParentId == parentId &&
            d.WithdrawnAt == null && d.PurgedAt == null && d.ExpiresAt > now &&
            (d.OwnerId == access.Actor || ((kind == "expense" || kind == "bill") && d.GroupVisible) ||
             ((kind == "payment" || kind == "entry") && d.OwnerId == access.Payer && d.RecipientId == access.Actor)));

    private static async Task<IResult> ListAsync(Guid groupId, string kind, Guid parentId, HttpContext http,
        LedgerDbContext db, TimeProvider clock, CancellationToken ct)
    {
        var access = await AuthoriseAsync(groupId, kind, parentId, http, db, ct);
        if (access is null) return ApiError.NotFound();
        var version = await db.DocumentFolders.Where(f => f.GroupId == groupId && f.Kind == kind && f.ParentId == parentId)
            .Select(f => f.Version).SingleOrDefaultAsync(ct);
        var docs = await Visible(db, groupId, kind, parentId, access, clock.GetUtcNow()).OrderBy(d => d.Version)
            .Select(d => new DocumentDto(d.Id, d.MediaType, d.Size, d.ExpiresAt, d.OwnerId == access.Actor,
                d.GroupVisible, d.RecipientId != null, kind != "payment" ? 0 : d.Version)).ToArrayAsync(ct);
        var response = kind == "payment" ? await db.PaymentResponses.Where(r => r.SettlementId == parentId &&
            r.RecipientId == access.Recipient && r.PayerId == access.Payer).OrderByDescending(r => r.Version).FirstOrDefaultAsync(ct) : null;
        return Results.Ok(new FolderDto(kind != "payment" ? 0 : version, access.CanUpload, access.CanRespond, access.Recipient,
            response is null ? "pending" : response.Received ? "received" : "disputed", response?.Version ?? 0, docs));
    }

    private static async Task<IResult> ReadAsync(Guid groupId, string kind, Guid parentId, Guid documentId,
        HttpContext http, LedgerDbContext db, DocumentStorage storage, TimeProvider clock, CancellationToken ct)
    {
        var access = await AuthoriseAsync(groupId, kind, parentId, http, db, ct);
        if (access is null) return ApiError.NotFound();
        var doc = await Visible(db, groupId, kind, parentId, access, clock.GetUtcNow()).SingleOrDefaultAsync(d => d.Id == documentId, ct);
        if (doc is null) return ApiError.NotFound();
        var bytes = await storage.ReadAsync(doc.ObjectId, ct);
        if (Convert.ToHexString(SHA256.HashData(bytes)) != doc.Digest) return Results.StatusCode(503);
        return Results.Ok(new DocumentContent(doc.MediaType, bytes));
    }

    private static IResult Changed() => ApiError.Conflict("documents_changed", "Refresh before changing this record.");

    private static async Task<bool> AdvanceAsync(LedgerDbContext db, Guid groupId, string kind, Guid parentId, int version, CancellationToken ct)
    {
        var folder = await db.DocumentFolders.FindAsync([groupId, kind, parentId], ct);
        if (kind == "payment" && (folder?.Version ?? 0) != version) return false;
        if (folder is null)
            db.DocumentFolders.Add(new DocumentFolder { GroupId = groupId, Kind = kind, ParentId = parentId, Version = 1 });
        else folder.Version++;
        return true;
    }

    private static async Task<IResult> SaveAsync(LedgerDbContext db, CancellationToken ct)
    {
        try
        {
            await db.SaveChangesAsync(ct);
            return Results.NoContent();
        }
        catch (DbUpdateConcurrencyException) { return Changed(); }
        catch (DbUpdateException ex) when (ex.InnerException is PostgresException { SqlState: PostgresErrorCodes.UniqueViolation })
        {
            return Changed();
        }
    }

    private static async Task<IResult> UploadAsync(Guid groupId, string kind, Guid parentId, DocumentUpload body,
        HttpContext http, LedgerDbContext db, DocumentStorage storage, IDocumentInspection inspection, TimeProvider clock, CancellationToken ct)
    {
        var access = await AuthoriseAsync(groupId, kind, parentId, http, db, ct);
        if (access is not { CanUpload: true }) return ApiError.NotFound();
        if (body.Id == Guid.Empty || ((kind == "payment" || kind == "entry") && body.GroupVisible) || body.Content is null ||
            DocumentFormats.Detect(body.Content) is null)
            return ApiError.Validation("Choose a supported file up to 10 MiB and check its audience.");
        var now = clock.GetUtcNow();
        if (body.ExpectedRecipientId != access.Recipient) return Changed();
        if (!await AdvanceAsync(db, groupId, kind, parentId, body.Version, ct)) return Changed();
        if (body.ReplaceId is Guid replace)
        {
            var old = await Visible(db, groupId, kind, parentId, access, now)
                .SingleOrDefaultAsync(d => d.Id == replace && d.OwnerId == access.Actor, ct);
            if (old is null) return ApiError.NotFound();
            old.WithdrawnAt = now;
        }
        var active = db.SupportingDocuments.Where(d => d.WithdrawnAt == null && d.ExpiresAt > now && d.Id != (body.ReplaceId ?? Guid.Empty));
        if (await active.CountAsync(d => d.OwnerId == access.Actor, ct) >= 250 ||
            await active.CountAsync(d => d.GroupId == groupId, ct) >= 1000 ||
            await active.CountAsync(d => d.GroupId == groupId && d.Kind == kind && d.ParentId == parentId, ct) >= 8)
            return ApiError.Problem(413, "document_limit");
        byte[]? clean;
        try { clean = await inspection.InspectAsync(body.Content, ct); }
        catch (IOException) { return ApiError.Problem(503, "inspection_unavailable"); }
        if (clean is null || DocumentFormats.Detect(clean) is not { } type)
            return ApiError.Validation("File rejected during inspection.");
        var objectId = Guid.NewGuid();
        await storage.SaveAsync(objectId, clean, ct);
        db.SupportingDocuments.Add(new SupportingDocument
        {
            Id = body.Id, GroupId = groupId, Kind = kind, ParentId = parentId, OwnerId = access.Actor,
            RecipientId = access.Recipient, GroupVisible = body.GroupVisible, Version = kind != "payment" ? 0 : body.Version + 1,
            ObjectId = objectId, CreatedAt = now, ExpiresAt = now.AddMonths(12), Size = clean.Length,
            MediaType = type, Digest = Convert.ToHexString(SHA256.HashData(clean))
        });
        var result = await SaveAsync(db, ct);
        if (result is not IStatusCodeHttpResult { StatusCode: 204 }) await storage.DeleteAsync(objectId, ct);
        return result;
    }

    private static async Task<IResult> WithdrawAsync(Guid groupId, string kind, Guid parentId, Guid documentId,
        int version, HttpContext http, LedgerDbContext db, TimeProvider clock, CancellationToken ct)
    {
        var access = await AuthoriseAsync(groupId, kind, parentId, http, db, ct);
        if (access is null) return ApiError.NotFound();
        var now = clock.GetUtcNow();
        var doc = await Visible(db, groupId, kind, parentId, access, now)
            .SingleOrDefaultAsync(d => d.Id == documentId && d.OwnerId == access.Actor, ct);
        if (doc is null) return ApiError.NotFound();
        if (!await AdvanceAsync(db, groupId, kind, parentId, version, ct)) return Changed();
        doc.WithdrawnAt = now;
        return await SaveAsync(db, ct);
    }

    private static async Task<IResult> RespondAsync(Guid groupId, string kind, Guid parentId, ResponseWrite body,
        HttpContext http, LedgerDbContext db, TimeProvider clock, CancellationToken ct)
    {
        var access = await AuthoriseAsync(groupId, kind, parentId, http, db, ct);
        if (access is not { CanRespond: true, Payer: Guid payer }) return ApiError.NotFound();
        if (body.Id == Guid.Empty || !await AdvanceAsync(db, groupId, kind, parentId, body.Version, ct)) return Changed();
        db.PaymentResponses.Add(new PaymentResponse { Id = body.Id, SettlementId = parentId,
            RecipientId = access.Actor, PayerId = payer, Received = body.Received, Version = body.Version + 1, At = clock.GetUtcNow() });
        return await SaveAsync(db, ct);
    }
}
