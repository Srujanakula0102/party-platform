using System.Text;
using System.Text.Encodings.Web;
using Microsoft.EntityFrameworkCore;
using static PartyPlatform.ChiefDashboardApi;

namespace PartyPlatform;

internal static class ChiefVoterPrint
{
    internal static async Task<IResult> Show([AsParameters] DashboardFilters filter, string? language,
        HttpContext http, PlatformDb db, CancellationToken cancellation)
    {
        if (AuthApi.User(http).Account.Role != AccountRole.PartyChief) return Results.StatusCode(403);
        if (!ValidFilters(filter)) return Results.BadRequest(new { message = "Select valid dashboard filters." });

        var telugu = language == "te";
        var color = BrandingApi.EffectiveThemeColor(await db.PartyBranding.Where(x => x.Id == BrandingApi.SettingsId)
            .Select(x => x.ThemeColor).SingleAsync(cancellation));
        var rows = await (from voter in ChiefCallsApi.Candidates(db, filter)
                          join village in db.Villages on voter.VillageId equals village.Id
                          orderby village.Name, voter.Name, voter.Id
                          select new
                          {
                              voter.Name, voter.PhoneNumber,
                              Village = telugu ? village.TeluguName ?? village.Name : village.Name
                          }).ToListAsync(cancellation);

        string Label(string english, string translated) => telugu ? translated : english;
        var title = Label("Matching voters", "సరిపోలిన ఓటర్లు");
        var html = new StringBuilder($$"""
            <!doctype html>
            <html lang="{{Label("en", "te")}}">
            <meta charset="utf-8">
            <meta name="viewport" content="width=device-width, initial-scale=1">
            <title>{{title}}</title>
            <style>
              @page { size: A4; margin: 14mm; }
              :root { --theme: {{color}}; --ink: color-mix(in srgb, var(--theme) 42%, #211429); }
              body { font: 14px "Segoe UI", "Nirmala UI", "Noto Sans Telugu", sans-serif; color: #28212b; background: #f7f4ef; max-width: 850px; margin: 2rem auto; padding: 0 1rem; }
              main { background: white; border: 1px solid #e2dbe1; border-radius: .8rem; padding: clamp(.85rem, 3vw, 1.75rem); }
              .print-toolbar { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: .75rem; margin-bottom: 1rem; }
              .print-toolbar p { margin: 0; font-weight: 650; }
              h1 { font-size: 1.55rem; margin: 0 0 .35rem; }
              header p { margin: 0 0 1rem; }
              button { min-height: 2.75rem; padding: .5rem .85rem; background: var(--ink); color: white; font: inherit; border: 0; border-radius: .4rem; cursor: pointer; }
              table { width: 100%; border-collapse: collapse; table-layout: fixed; }
              th, td { border-bottom: 1px solid #c9c8d5; text-align: left; padding: .45rem .6rem; overflow-wrap: anywhere; }
              th { border-bottom: 2px solid #1e2039; }
              th:nth-child(2) { width: 26%; }
              th:nth-child(3) { width: 29%; }
              thead { display: table-header-group; }
              tr { break-inside: avoid; }
              @media print { body { background: white; margin: 0; padding: 0; font-size: 10pt; } main { padding: 0; border: 0; } .print-toolbar { display: none; } }
            </style>
            <body>
            <div class="print-toolbar">
              <p>{{Label("Filtered Voter Report — Print Preview", "ఫిల్టర్ చేసిన ఓటర్ల నివేదిక — ప్రింట్ ప్రివ్యూ")}}</p>
              <button type="button" onclick="window.print()">{{Label("Print / Save as PDF", "ప్రింట్ / PDF గా సేవ్ చేయండి")}}</button>
            </div>
            <main>
              <header><h1>{{title}}</h1><p>{{rows.Count}} {{Label("voter records", "ఓటరు రికార్డులు")}}</p></header>
              <table><thead><tr><th scope="col">{{Label("Name", "పేరు")}}</th><th scope="col">{{Label("Phone number", "ఫోన్ నంబర్")}}</th><th scope="col">{{Label("Village", "గ్రామం")}}</th></tr></thead><tbody>
            """);
        if (rows.Count == 0)
            html.Append($"<tr><td colspan=\"3\">{Label("No voters matched these filters.", "ఈ ఫిల్టర్లకు సరిపోలిన ఓటర్లు లేరు.")}</td></tr>");
        var encoder = HtmlEncoder.Default;
        foreach (var row in rows)
            html.Append($"<tr><td>{encoder.Encode(row.Name)}</td><td>{encoder.Encode(row.PhoneNumber ?? "—")}</td><td>{encoder.Encode(row.Village)}</td></tr>");

        html.Append("</tbody></table></main></body></html>");
        http.Response.Headers["Referrer-Policy"] = "no-referrer";
        return Results.Content(html.ToString(), "text/html; charset=utf-8");
    }
}
