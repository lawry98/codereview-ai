using Microsoft.EntityFrameworkCore;

namespace Library.Api.Data;

public class LibraryDb(DbContextOptions<LibraryDb> options) : DbContext(options)
{
    public DbSet<Member> Members => Set<Member>();
    public DbSet<Loan> Loans => Set<Loan>();
}

public class Member
{
    public int Id { get; set; }
    public required string Name { get; set; }
    public required string Email { get; set; }
}

public class Loan
{
    public int Id { get; set; }
    public int MemberId { get; set; }
    public Member Member { get; set; } = null!;
    public required string Title { get; set; }
    public DateOnly DueOn { get; set; }
    public DateTime? ReturnedAt { get; set; }

    public bool IsOverdueOn(DateOnly day) => ReturnedAt is null && DueOn < day;
}
