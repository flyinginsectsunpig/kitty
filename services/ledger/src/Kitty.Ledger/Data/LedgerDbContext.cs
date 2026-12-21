using Kitty.Ledger.Data.Entities;
using Microsoft.EntityFrameworkCore;

namespace Kitty.Ledger.Data;

public sealed class LedgerDbContext(DbContextOptions<LedgerDbContext> options) : DbContext(options)
{
    private static readonly System.Text.Json.JsonSerializerOptions TemplateJson = new(System.Text.Json.JsonSerializerDefaults.Web)
    {
        Converters = { new System.Text.Json.Serialization.JsonStringEnumConverter(System.Text.Json.JsonNamingPolicy.CamelCase) },
    };

    public DbSet<PlanBoard> PlanBoards => Set<PlanBoard>();
    public DbSet<PlanEntry> PlanEntries => Set<PlanEntry>();
    public DbSet<PlanRecord> PlanRecords => Set<PlanRecord>();
    public DbSet<PlanListItem> PlanListItems => Set<PlanListItem>();
    public DbSet<DocumentFolder> DocumentFolders => Set<DocumentFolder>();
    public DbSet<SupportingDocument> SupportingDocuments => Set<SupportingDocument>();
    public DbSet<PaymentResponse> PaymentResponses => Set<PaymentResponse>();
    public DbSet<User> Users => Set<User>();
    public DbSet<Group> Groups => Set<Group>();
    public DbSet<Member> Members => Set<Member>();
    public DbSet<Invite> Invites => Set<Invite>();
    public DbSet<Expense> Expenses => Set<Expense>();
    public DbSet<Settlement> Settlements => Set<Settlement>();
    public DbSet<AuditEntry> AuditEntries => Set<AuditEntry>();
    public DbSet<IdempotencyRecord> IdempotencyRecords => Set<IdempotencyRecord>();
    public DbSet<ReceiptSession> ReceiptSessions => Set<ReceiptSession>();
    public DbSet<ReceiptItem> ReceiptItems => Set<ReceiptItem>();
    public DbSet<ItemClaim> ItemClaims => Set<ItemClaim>();
    public DbSet<Guest> Guests => Set<Guest>();
    public DbSet<OutboxMessage> OutboxMessages => Set<OutboxMessage>();
    public DbSet<ReceiptScan> ReceiptScans => Set<ReceiptScan>();
    public DbSet<InboxMessage> InboxMessages => Set<InboxMessage>();
    public DbSet<RecurringSchedule> RecurringSchedules => Set<RecurringSchedule>();
    public DbSet<NotificationSettings> NotificationSettings => Set<NotificationSettings>();
    public DbSet<PushDevice> PushDevices => Set<PushDevice>();
    public DbSet<WeeklySummary> WeeklySummaries => Set<WeeklySummary>();
    public DbSet<Reminder> Reminders => Set<Reminder>();

    protected override void OnModelCreating(ModelBuilder b)
    {
        b.Entity<PlanBoard>(e =>
        {
            e.HasKey(x => x.GroupId);
            e.HasOne<Group>().WithOne().HasForeignKey<PlanBoard>(x => x.GroupId);
            e.Property(x => x.Version).IsConcurrencyToken();
            e.HasMany(x => x.Items).WithOne().HasForeignKey(x => x.GroupId);
            e.HasMany(x => x.Events).WithOne().HasForeignKey(x => x.GroupId);
            e.HasMany(x => x.Alerts).WithOne().HasForeignKey(x => x.GroupId);
            e.HasMany(x => x.ListItems).WithOne().HasForeignKey(x => x.GroupId);
        });
        b.Entity<PlanRecord>(e =>
        {
            e.HasIndex(x => new { x.SeriesId, x.DueOn }).IsUnique();
            e.Property(x => x.BudgetPeriod).HasMaxLength(10);
            e.ToTable(t =>
            {
                t.HasCheckConstraint("CK_PlanRecords_AskPerMemberMinor", "\"AskPerMemberMinor\" IS NULL OR \"AskPerMemberMinor\" > 0");
                // Only an until budget has an end date, and it always has one.
                t.HasCheckConstraint("CK_PlanRecords_BudgetEndsOn", "(\"BudgetEndsOn\" IS NOT NULL) = (\"BudgetPeriod\" IS NOT DISTINCT FROM 'until')");
                t.HasCheckConstraint("CK_PlanRecords_BudgetPeriod", "\"BudgetPeriod\" IS NULL OR (\"Kind\" = 'budget' AND \"BudgetPeriod\" IN ('monthly', 'until'))");
                // A list holds no money: no target and no ask.
                t.HasCheckConstraint("CK_PlanRecords_List", "\"Kind\" <> 'list' OR (\"AmountMinor\" = 0 AND \"AskPerMemberMinor\" IS NULL)");
                // Only a finalised bill keeps the positive estimate it replaced.
                t.HasCheckConstraint("CK_PlanRecords_SeriesEstimateMinor",
                    "\"SeriesEstimateMinor\" IS NULL OR (\"SeriesEstimateMinor\" > 0 AND \"Kind\" = 'bill' AND NOT \"Estimated\")");
            });
        });
        b.Entity<PlanAlert>().HasKey(x => new { x.GroupId, x.MemberId });
        b.Entity<PlanListItem>(e =>
        {
            e.Property(x => x.Text).HasMaxLength(120);
            e.HasIndex(x => new { x.PlanId, x.Position });
            // Its list must exist and is never deleted under it; the writer finds items only on their own group's locked board.
            e.HasOne<PlanRecord>().WithMany().HasForeignKey(x => x.PlanId).OnDelete(DeleteBehavior.Restrict);
            e.ToTable(t =>
            {
                t.HasCheckConstraint("CK_PlanListItems_EstimatedPriceMinor", "\"EstimatedPriceMinor\" IS NULL OR \"EstimatedPriceMinor\" >= 0");
                t.HasCheckConstraint("CK_PlanListItems_Position", "\"Position\" >= 0");
                t.HasCheckConstraint("CK_PlanListItems_Quantity", "\"Quantity\" IS NULL OR \"Quantity\" > 0");
            });
        });
        b.Entity<PlanEntry>(e =>
        {
            e.HasIndex(x => new { x.GroupId, x.Sequence }).IsUnique();
            e.HasIndex(x => x.ExpenseId).IsUnique().HasFilter("\"Reversed\" = FALSE");
            e.HasOne<Expense>().WithMany().HasForeignKey(x => x.ExpenseId).OnDelete(DeleteBehavior.Restrict);
            e.HasOne<PlanRecord>().WithMany().HasForeignKey(x => x.ItemId).OnDelete(DeleteBehavior.Restrict);
        });
        b.Entity<DocumentFolder>(e =>
        {
            e.HasKey(x => new { x.GroupId, x.Kind, x.ParentId });
            e.Property(x => x.Version).IsConcurrencyToken();
            e.HasOne<Group>().WithMany().HasForeignKey(x => x.GroupId);
        });
        b.Entity<SupportingDocument>(e =>
        {
            e.HasOne<DocumentFolder>().WithMany().HasForeignKey(x => new { x.GroupId, x.Kind, x.ParentId });
            e.HasIndex(x => new { x.OwnerId, x.ExpiresAt });
            e.HasIndex(x => new { x.PurgedAt, x.ExpiresAt });
            e.HasIndex(x => x.ObjectId).IsUnique();
        });
        b.Entity<PaymentResponse>(e =>
        {
            e.HasOne<Settlement>().WithMany().HasForeignKey(x => x.SettlementId);
            e.HasIndex(x => new { x.SettlementId, x.Version }).IsUnique();
        });

        b.Entity<User>(e =>
        {
            e.HasIndex(u => u.KeycloakSub).IsUnique();
            e.Property(u => u.KeycloakSub).HasMaxLength(255);
            e.Property(u => u.DisplayName).HasMaxLength(100);
            e.Property(u => u.Email).HasMaxLength(320);
        });

        b.Entity<Group>(e =>
        {
            e.Property(g => g.Name).HasMaxLength(60);
            e.Property(g => g.BaseCurrency).HasMaxLength(3).IsFixedLength();
            e.Property(g => g.Colour).HasMaxLength(10);
            e.HasMany(g => g.Members).WithOne().HasForeignKey(m => m.GroupId).OnDelete(DeleteBehavior.Restrict);
            e.HasOne<User>().WithMany().HasForeignKey(g => g.CreatedByUserId).OnDelete(DeleteBehavior.Restrict);
        });

        b.Entity<Member>(e =>
        {
            e.Property(m => m.DisplayName).HasMaxLength(40);
            e.Property(m => m.PaymentDetails).HasMaxLength(500);
            // Postgres treats NULLs as distinct, so many placeholders per group are allowed.
            e.HasIndex(m => new { m.GroupId, m.UserId }).IsUnique();
            e.HasOne<User>().WithMany().HasForeignKey(m => m.UserId).OnDelete(DeleteBehavior.Restrict);
            e.Property(m => m.UserId).IsConcurrencyToken(); // a placeholder is claimed at most once
        });

        b.Entity<Invite>(e =>
        {
            e.HasIndex(i => i.Token).IsUnique();
            e.Property(i => i.Token).HasMaxLength(43);
            e.Property(i => i.UsedAt).IsConcurrencyToken(); // an invite is used at most once
            e.HasOne<Group>().WithMany().HasForeignKey(i => i.GroupId).OnDelete(DeleteBehavior.Restrict);
            e.HasOne<Member>().WithMany().HasForeignKey(i => i.MemberId).OnDelete(DeleteBehavior.Restrict);
        });

        b.Entity<Expense>(e =>
        {
            e.Property(x => x.Id).ValueGeneratedNever();
            e.Property(x => x.Description).HasMaxLength(120);
            e.Property(x => x.Category).HasMaxLength(20);
            e.Property(x => x.Currency).HasMaxLength(3).IsFixedLength();
            e.Property(x => x.SplitMethod).HasConversion<string>().HasMaxLength(10);
            e.Property(x => x.FxRate).HasPrecision(20, 10);
            e.Property(x => x.FxRateSource).HasMaxLength(6);
            e.Property(x => x.Version).IsConcurrencyToken();
            e.HasIndex(x => new { x.GroupId, x.OccurredOn, x.CreatedAt, x.Id });
            // One expense per schedule period, deleted ones included: a period someone deleted is not added again.
            e.HasIndex(x => new { x.RecurringScheduleId, x.RecurringPeriod }).IsUnique();
            // A budget tag is a plain id checked on write under the group lock: no foreign key, so nothing cascades from a plan.
            e.HasIndex(x => x.PlanId).HasFilter("\"PlanId\" IS NOT NULL");
            e.HasOne<Group>().WithMany().HasForeignKey(x => x.GroupId).OnDelete(DeleteBehavior.Restrict);
            e.OwnsMany(x => x.Payers, p =>
            {
                p.ToTable("ExpensePayers");
                p.WithOwner().HasForeignKey("ExpenseId");
                p.HasKey("ExpenseId", nameof(ExpensePayer.MemberId));
                p.HasOne<Member>().WithMany().HasForeignKey(x => x.MemberId).OnDelete(DeleteBehavior.Restrict);
            });
            e.OwnsMany(x => x.Shares, s =>
            {
                s.ToTable("ExpenseShares");
                s.WithOwner().HasForeignKey("ExpenseId");
                s.HasKey("ExpenseId", nameof(ExpenseShare.MemberId));
                s.HasOne<Member>().WithMany().HasForeignKey(x => x.MemberId).OnDelete(DeleteBehavior.Restrict);
            });
        });

        b.Entity<NotificationSettings>(e =>
        {
            e.HasKey(x => x.UserId);
            // Every publish bumps it: two changes racing from the same version can't both publish (pulse keeps the higher).
            e.Property(x => x.Version).IsConcurrencyToken();
            e.HasOne<User>().WithOne().HasForeignKey<NotificationSettings>(x => x.UserId).OnDelete(DeleteBehavior.Cascade);
        });

        b.Entity<WeeklySummary>(e =>
        {
            e.HasKey(x => new { x.UserId, x.Week });
            e.Property(x => x.Week).HasMaxLength(8);
        });

        b.Entity<Reminder>(e =>
        {
            e.HasKey(x => new { x.GroupId, x.FromMemberId, x.ToMemberId, x.Day });
            e.HasOne<Group>().WithMany().HasForeignKey(x => x.GroupId).OnDelete(DeleteBehavior.Cascade);
        });

        b.Entity<PushDevice>(e =>
        {
            e.HasKey(x => x.Token);
            e.Property(x => x.Token).HasMaxLength(4096);
            e.Property(x => x.Platform).HasMaxLength(10);
            e.HasIndex(x => x.UserId);
            e.HasOne<User>().WithMany().HasForeignKey(x => x.UserId).OnDelete(DeleteBehavior.Cascade);
        });

        b.Entity<RecurringSchedule>(e =>
        {
            e.Property(x => x.Id).ValueGeneratedNever();
            e.Property(x => x.Template).HasColumnType("jsonb").HasConversion(
                t => System.Text.Json.JsonSerializer.Serialize(t, TemplateJson),
                s => System.Text.Json.JsonSerializer.Deserialize<ExpenseTemplate>(s, TemplateJson)!);
            e.Property(x => x.Frequency).HasConversion<string>().HasMaxLength(10);
            e.Property(x => x.Version).IsConcurrencyToken();
            e.Ignore(x => x.Rule);
            e.HasIndex(x => x.GroupId);
            e.HasOne<Group>().WithMany().HasForeignKey(x => x.GroupId).OnDelete(DeleteBehavior.Restrict);
        });

        b.Entity<Settlement>(e =>
        {
            e.Property(x => x.Id).ValueGeneratedNever();
            e.Property(x => x.Currency).HasMaxLength(3).IsFixedLength();
            e.Property(x => x.FxRate).HasPrecision(20, 10);
            e.Property(x => x.FxRateSource).HasMaxLength(6);
            e.HasOne<Group>().WithMany().HasForeignKey(x => x.GroupId).OnDelete(DeleteBehavior.Restrict);
            e.HasOne<Member>().WithMany().HasForeignKey(x => x.FromMemberId).OnDelete(DeleteBehavior.Restrict);
            e.HasOne<Member>().WithMany().HasForeignKey(x => x.ToMemberId).OnDelete(DeleteBehavior.Restrict);
            e.OwnsMany(x => x.Covers, c =>
            {
                c.ToTable("SettlementCovers");
                c.WithOwner().HasForeignKey("SettlementId");
                c.HasKey("SettlementId", nameof(SettlementCover.ExpenseId));
                c.HasOne<Expense>().WithMany().HasForeignKey(x => x.ExpenseId).OnDelete(DeleteBehavior.Restrict);
            });
        });

        b.Entity<AuditEntry>(e =>
        {
            e.Property(a => a.EntityType).HasMaxLength(30);
            e.Property(a => a.Action).HasMaxLength(10);
            e.Property(a => a.Before).HasColumnType("jsonb");
            e.Property(a => a.After).HasColumnType("jsonb");
            e.HasIndex(a => new { a.GroupId, a.At });
        });

        b.Entity<ReceiptSession>(e =>
        {
            e.Property(x => x.Id).ValueGeneratedNever();
            e.Property(x => x.Title).HasMaxLength(80);
            e.Property(x => x.Currency).HasMaxLength(3).IsFixedLength();
            e.Property(x => x.Status).HasMaxLength(10);
            // Version is a change counter for clients, bumped atomically in SQL; claims must never conflict on it.
            e.HasIndex(x => new { x.GroupId, x.CreatedAt });
            e.HasOne<Group>().WithMany().HasForeignKey(x => x.GroupId).OnDelete(DeleteBehavior.Restrict);
            e.HasOne<Member>().WithMany().HasForeignKey(x => x.PayerMemberId).OnDelete(DeleteBehavior.Restrict);
            e.HasOne<Expense>().WithMany().HasForeignKey(x => x.ExpenseId).OnDelete(DeleteBehavior.Restrict);
            e.HasMany(x => x.Items).WithOne().HasForeignKey(i => i.SessionId).OnDelete(DeleteBehavior.Cascade);
            e.HasMany(x => x.Charges).WithOne().HasForeignKey(c => c.SessionId).OnDelete(DeleteBehavior.Cascade);
            e.HasMany(x => x.Guests).WithOne().HasForeignKey(gu => gu.SessionId).OnDelete(DeleteBehavior.Cascade);
        });

        b.Entity<ReceiptItem>(e =>
        {
            e.Property(x => x.Id).ValueGeneratedNever();
            e.Property(x => x.Description).HasMaxLength(80);
            e.HasMany(x => x.Claims).WithOne().HasForeignKey(c => c.ItemId).OnDelete(DeleteBehavior.Cascade);
        });

        b.Entity<ReceiptCharge>(e =>
        {
            e.Property(x => x.Id).ValueGeneratedNever();
            e.Property(x => x.Kind).HasMaxLength(10);
        });

        b.Entity<ItemClaim>(e =>
        {
            e.HasKey(x => new { x.ItemId, x.ClaimantKind, x.ClaimantId });
            e.Property(x => x.ClaimantKind).HasMaxLength(6);
        });

        b.Entity<Guest>(e =>
        {
            e.Property(x => x.Id).ValueGeneratedNever();
            e.Property(x => x.DisplayName).HasMaxLength(40);
            e.Property(x => x.TokenHash).HasMaxLength(64);
            e.HasIndex(x => x.TokenHash).IsUnique();
            e.HasOne<Member>().WithMany().HasForeignKey(x => x.MappedMemberId).OnDelete(DeleteBehavior.Restrict);
        });

        b.Entity<IdempotencyRecord>(e =>
        {
            e.HasKey(r => new { r.UserId, r.Key });
            e.Property(r => r.Key).HasMaxLength(255);
            e.Property(r => r.RequestHash).HasMaxLength(64);
            e.Property(r => r.Status).HasMaxLength(12);
            e.HasIndex(r => r.CreatedAt);
        });

        b.Entity<ReceiptScan>(e =>
        {
            e.Property(x => x.Id).ValueGeneratedNever();
            e.Property(x => x.BlobName).HasMaxLength(100);
            e.Property(x => x.ContentType).HasMaxLength(20);
            e.Property(x => x.Status).HasMaxLength(16);
            e.Property(x => x.FailureReason).HasMaxLength(32);
            e.Property(x => x.SuggestionJson).HasColumnType("jsonb");
            e.HasIndex(x => new { x.SessionId, x.CreatedAt });
            e.HasOne<ReceiptSession>().WithMany().HasForeignKey(x => x.SessionId).OnDelete(DeleteBehavior.Cascade);
        });

        b.Entity<InboxMessage>(e =>
        {
            e.HasKey(m => m.EventId);
            e.Property(m => m.EventId).HasMaxLength(64);
            e.Property(m => m.Topic).HasMaxLength(100);
        });

        b.Entity<OutboxMessage>(e =>
        {
            e.Property(m => m.Topic).HasMaxLength(100);
            e.Property(m => m.Key).HasMaxLength(100);
            e.Property(m => m.Type).HasMaxLength(200);
            // The relay only ever looks at unsent rows, oldest first.
            e.HasIndex(m => new { m.OccurredAt, m.Id }).HasFilter("\"SentAt\" IS NULL");
        });
    }
}
