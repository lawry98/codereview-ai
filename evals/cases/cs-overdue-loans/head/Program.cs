using Library.Api.Data;
using Library.Api.Loans;
using Library.Api.Notifications;
using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.EntityFrameworkCore;

var builder = WebApplication.CreateBuilder(args);

builder.Services.AddDbContext<LibraryDb>(options =>
    options.UseNpgsql(builder.Configuration.GetConnectionString("Library")));
builder.Services.AddSingleton(TimeProvider.System);
builder.Services.AddSingleton<IEmailSender, SmtpEmailSender>();
builder.Services.AddAuthentication(JwtBearerDefaults.AuthenticationScheme).AddJwtBearer();
builder.Services.AddAuthorizationBuilder()
    .AddPolicy("Staff", policy => policy.RequireRole("staff"));

var app = builder.Build();

app.UseAuthentication();
app.UseAuthorization();

app.MapGet("/api/members/{memberId:int}/loans", (int memberId, LibraryDb db, CancellationToken ct) =>
        db.Loans
            .Where(l => l.MemberId == memberId && l.ReturnedAt == null)
            .OrderBy(l => l.DueOn)
            .Select(l => new { l.Id, l.Title, l.DueOn })
            .ToListAsync(ct))
    .RequireAuthorization("Staff");
app.MapOverdueLoanEndpoints();

app.Run();
