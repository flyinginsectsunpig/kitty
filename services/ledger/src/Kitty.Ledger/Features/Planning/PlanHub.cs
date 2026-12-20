using Kitty.Ledger.Data;
using Microsoft.AspNetCore.SignalR;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;

namespace Kitty.Ledger.Features.Planning;

public sealed record PlanChanged(Guid GroupId, int Version);

/// <summary>
/// Live plan updates for current members (bearer token only; no guests). A connection joins its own member's channel in a
/// group, never one the group shares, and each committed change goes to the channels of whoever is a member once it has
/// committed, so a removed member hears nothing further even while still connected. Events carry only the group and board
/// version; clients re-read through REST, so authorization for the plan's contents lives in one place.
/// </summary>
public sealed class PlanHub(LedgerDbContext db) : Hub
{
    public const string Path = "/hubs/plans";

    /// <summary>One member's row in one group as held by one user, so a row that ever changed hands gets a new channel.</summary>
    internal static string Channel(Guid groupId, Guid memberId, Guid? userId) => $"plan:{groupId}:{memberId}:{userId}";

    private static string Joined(Guid groupId) => $"plan:{groupId}";

    public async Task JoinGroup(Guid groupId)
    {
        var ct = Context.ConnectionAborted;
        var sub = Context.User?.FindFirst("sub")?.Value;
        // The member a write requires: this user's row in the group, not one they have been removed from.
        var member = sub is null ? null : await db.Members.AsNoTracking()
            .Where(m => m.GroupId == groupId && m.FormerUserId == null && db.Users.Any(u => u.Id == m.UserId && u.KeycloakSub == sub))
            .Select(m => new { m.Id, m.UserId }).SingleOrDefaultAsync(ct);
        var channel = member is null ? null : Channel(groupId, member.Id, member.UserId);
        // A refused join also drops whatever this connection held for the group before.
        if (Context.Items.TryGetValue(Joined(groupId), out var held) && held is string previous && previous != channel)
        {
            await Groups.RemoveFromGroupAsync(Context.ConnectionId, previous, ct);
            Context.Items.Remove(Joined(groupId));
        }
        if (channel is null) throw new HubException("not_found");
        await Groups.AddToGroupAsync(Context.ConnectionId, channel, ct);
        Context.Items[Joined(groupId)] = channel;
    }

    public async Task LeaveGroup(Guid groupId)
    {
        if (!Context.Items.TryGetValue(Joined(groupId), out var held) || held is not string channel) return;
        await Groups.RemoveFromGroupAsync(Context.ConnectionId, channel);
        Context.Items.Remove(Joined(groupId));
    }
}

/// <summary>
/// Announces committed plan changes. Recipients are read again after the commit, one channel per current member, so a member
/// removed by this change or any earlier one is never sent it, however many connections or servers still hold them.
/// </summary>
public sealed class PlanNotifier(IHubContext<PlanHub> hub, ILogger<PlanNotifier> logger)
{
    /// <summary>How long a write waits, once committed, for its announcement.</summary>
    internal static readonly TimeSpan Limit = TimeSpan.FromSeconds(2);

    /// <summary>Never throws: the change is committed either way, so a lost announcement only costs clients a refresh.</summary>
    internal static async Task AfterCommitAsync(LedgerDbContext db, Guid groupId, int version)
    {
        // The commit path is static: the context reaches the request's services through its application service provider.
        PlanNotifier notifier;
        try { notifier = db.GetService<PlanNotifier>(); }
        catch (InvalidOperationException) { return; }
        await notifier.NotifyAsync(db, groupId, version);
    }

    public async Task NotifyAsync(LedgerDbContext db, Guid groupId, int version)
    {
        // Not the request's token: a caller who hangs up after the commit still leaves a change the others should hear of.
        using var limit = new CancellationTokenSource(Limit);
        try
        {
            var members = await db.Members.AsNoTracking().Where(m => m.GroupId == groupId && m.FormerUserId == null)
                .Select(m => new { m.Id, m.UserId }).ToListAsync(limit.Token);
            if (members.Count == 0) return;
            await hub.Clients.Groups(members.Select(m => PlanHub.Channel(groupId, m.Id, m.UserId)).ToList())
                .SendAsync("PlanChanged", new PlanChanged(groupId, version), limit.Token).WaitAsync(limit.Token);
        }
        catch (Exception ex)
        {
            // Ids and the exception's type only: never what changed, nor a backplane's connection details.
            logger.LogWarning("Plan change {Version} in group {GroupId} committed but was not announced: {Error}",
                version, groupId, ex.GetType().Name);
        }
    }
}
