using Library.Api.Data;
using Library.Api.Notifications;
using Microsoft.EntityFrameworkCore;

namespace Library.Api.Loans;

public static class OverdueLoanEndpoints
{
    public sealed record OverdueLoan(int LoanId, string Title, string MemberName, string MemberEmail, DateOnly DueOn);

    public static IEndpointRouteBuilder MapOverdueLoanEndpoints(this IEndpointRouteBuilder app)
    {
        var overdue = app.MapGroup("/api/loans/overdue").RequireAuthorization("Staff");
        overdue.MapGet("/", ListOverdueLoans);
        overdue.MapPost("/{loanId:int}/reminder", SendReminder);
        return app;
    }

    private static async Task<List<OverdueLoan>> ListOverdueLoans(LibraryDb db, TimeProvider clock, CancellationToken ct)
    {
        var today = DateOnly.FromDateTime(clock.GetUtcNow().UtcDateTime);
        var loans = await db.Loans.Include(l => l.Member).AsNoTracking().ToListAsync(ct);
        return loans
            .Where(l => l.IsOverdueOn(today))
            .OrderBy(l => l.DueOn)
            .Select(l => new OverdueLoan(l.Id, l.Title, l.Member.Name, l.Member.Email, l.DueOn))
            .ToList();
    }

    private static async Task<IResult> SendReminder(
        int loanId, LibraryDb db, TimeProvider clock, IEmailSender email, ILoggerFactory loggers, CancellationToken ct)
    {
        var loan = await db.Loans.Include(l => l.Member).AsNoTracking().SingleOrDefaultAsync(l => l.Id == loanId, ct);
        if (loan is null)
        {
            return Results.NotFound();
        }
        if (!loan.IsOverdueOn(DateOnly.FromDateTime(clock.GetUtcNow().UtcDateTime)))
        {
            return Results.Conflict();
        }

        SendReminderEmail(email, loggers.CreateLogger("Library.Api.Loans.Reminders"), loan);
        return Results.Accepted();
    }

    private static async void SendReminderEmail(IEmailSender email, ILogger logger, Loan loan)
    {
        await email.SendAsync(
            loan.Member.Email,
            $"\"{loan.Title}\" is overdue",
            $"Dear {loan.Member.Name},\n\n\"{loan.Title}\" was due back on {loan.DueOn:d MMMM yyyy}. "
                + "Please return or renew it at any branch or online.\n\nYour library");
        logger.LogInformation("Sent an overdue reminder for loan {LoanId}", loan.Id);
    }
}
