using Microsoft.EntityFrameworkCore;
using Npgsql;

namespace PartyPlatform;

public sealed class TestCallJob
{
    public Guid BatchId { get; set; }
    public int Position { get; set; }
    public string? Outcome { get; set; }
}

internal sealed class TestCallWorker(IServiceScopeFactory scopes, ILogger<TestCallWorker> logger) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromSeconds(2));
        while (await timer.WaitForNextTickAsync(stoppingToken))
        {
            try
            {
                await using var scope = scopes.CreateAsyncScope();
                var db = scope.ServiceProvider.GetRequiredService<PlatformDb>();
                await db.Database.ExecuteSqlRawAsync("""
                    WITH pending AS (
                        SELECT job."BatchId", job."Position"
                        FROM "TestCallJobs" job
                        JOIN "TestCallBatches" batch ON batch."Id" = job."BatchId"
                        WHERE job."Outcome" IS NULL
                        ORDER BY batch."CreatedAt", job."BatchId", job."Position"
                        LIMIT 20
                        FOR UPDATE OF job SKIP LOCKED
                    )
                    UPDATE "TestCallJobs" job
                    SET "Outcome" = CASE job."Position" % 4
                        WHEN 0 THEN 'Completed' WHEN 1 THEN 'Busy' WHEN 2 THEN 'NoAnswer' ELSE 'Failed' END
                    FROM pending
                    WHERE job."BatchId" = pending."BatchId" AND job."Position" = pending."Position"
                    """, stoppingToken);
            }
            catch (NpgsqlException) when (!stoppingToken.IsCancellationRequested)
            {
                logger.LogWarning("The simulated call queue could not reach its database table. Check the connection and database migrations.");
                await Task.Delay(TimeSpan.FromSeconds(15), stoppingToken);
            }
        }
    }
}
