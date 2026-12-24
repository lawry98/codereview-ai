using System.Net.Mail;

namespace Library.Api.Notifications;

public interface IEmailSender
{
    Task SendAsync(string to, string subject, string body, CancellationToken ct = default);
}

/// <summary>Sends through the library's SMTP relay (Smtp:Host, Smtp:Port, Smtp:From).</summary>
public sealed class SmtpEmailSender(IConfiguration configuration) : IEmailSender
{
    public async Task SendAsync(string to, string subject, string body, CancellationToken ct = default)
    {
        using var client = new SmtpClient(configuration["Smtp:Host"], configuration.GetValue("Smtp:Port", 587))
        {
            EnableSsl = true,
        };
        using var message = new MailMessage(configuration["Smtp:From"]!, to, subject, body);
        await client.SendMailAsync(message, ct);
    }
}
