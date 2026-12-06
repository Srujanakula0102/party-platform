using System.Globalization;
using System.IO.Compression;
using System.Text.RegularExpressions;
using ClosedXML.Excel;

namespace PartyPlatform;

internal static partial class VoterWorkbook
{
    private const int MaxBytes = 5 * 1024 * 1024;
    private const int MaxRows = 10000;
    private static readonly string[][] Headers =
    [
        ["Serial No", "క్రమ సంఖ్య", "Serial Number", "Sl No"],
        ["Voter Name", "ఓటరు పేరు", "Name"],
        ["House Number", "ఇంటి సంఖ్య", "House No", "ఇంటి నంబర్"],
        ["Relation", "సంబంధం", "Relation Type"],
        ["Father / Husband Name", "తండ్రి / భర్త పేరు", "Relative Name", "Father Husband Name"],
        ["Voter ID", "ఓటరు ఐడి", "EPIC"],
        ["Age", "వయస్సు"],
        ["Gender", "లింగం"],
        ["Review Note", "సమీక్ష గమనిక"]
    ];

    internal sealed record Row(string SerialNo, string Name, string HouseNumber, string Relation,
        string RelativeName, string? VoterId, int? Age, string? Gender, string? ReviewNote);

    internal sealed record Parsed(string Name, List<Row> Rows, List<string> Errors, List<string> Warnings);

    internal static async Task<Parsed> Parse(HttpRequest request, CancellationToken cancellation)
    {
        if (!request.HasFormContentType)
            return new("", [], ["Upload an Excel workbook (.xlsx)."], []);

        if (request.HttpContext.Features.Get<Microsoft.AspNetCore.Http.Features.IHttpMaxRequestBodySizeFeature>() is { IsReadOnly: false } limit)
            limit.MaxRequestBodySize = MaxBytes + 65536;

        try
        {
            var form = await request.ReadFormAsync(cancellation);
            var file = form.Files.GetFile("file");
            if (file is null || file.Length is <= 0 or > MaxBytes ||
                !string.Equals(Path.GetExtension(file.FileName), ".xlsx", StringComparison.OrdinalIgnoreCase))
                return new("", [], ["Select an .xlsx file up to 5 MB."], []);

            using var buffer = new MemoryStream();
            await file.CopyToAsync(buffer, cancellation);
            buffer.Position = 0;
            using (var archive = new ZipArchive(buffer, ZipArchiveMode.Read, leaveOpen: true))
            {
                if (archive.Entries.Count > 200 || archive.Entries.Sum(entry => entry.Length) > 50 * 1024 * 1024)
                    return new("", [], ["The expanded workbook is too large."], []);
            }

            buffer.Position = 0;
            using var workbook = new XLWorkbook(buffer);
            var sheet = workbook.Worksheets.FirstOrDefault(x => !x.Name.Equals("Read Me", StringComparison.OrdinalIgnoreCase));
            if (sheet is null)
                return new("", [], ["The workbook has no voter sheet."], []);

            var lastRow = sheet.LastRowUsed()?.RowNumber() ?? 1;
            if (lastRow > MaxRows + 1 || (sheet.LastColumnUsed()?.ColumnNumber() ?? 0) > 80)
                return new("", [], ["Use at most 10,000 rows and 80 columns in the voter sheet."], []);

            var first = sheet.Row(1).CellsUsed().ToLookup(x => Header(x.GetString()), x => x.Address.ColumnNumber);
            var positions = Headers.Select(aliases => aliases.SelectMany(alias => first[Header(alias)]).Distinct().ToArray()).ToArray();
            if (positions.Take(5).Any(x => x.Length == 0) || positions.Any(x => x.Length > 1))
                return new("", [], ["Use the template's five required headers once each."], []);

            var rows = new List<Row>();
            var errors = new List<string>();
            var warnings = new List<string>();
            var serials = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            var voterIds = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            var occupants = new HashSet<(string Name, string Address)>();
            for (var index = 2; index <= lastRow; index++)
            {
                cancellation.ThrowIfCancellationRequested();
                var row = sheet.Row(index);
                if (positions.Where(x => x.Length == 1).Any(x => row.Cell(x[0]).HasFormula))
                {
                    errors.Add($"Row {index}: formulas are not supported in voter columns.");
                    continue;
                }
                var values = positions.Select(x => x.Length == 0 ? "" : row.Cell(x[0]).GetString().Trim()).ToArray();
                if (values.All(string.IsNullOrWhiteSpace)) continue;
                if (values.Take(5).Any(string.IsNullOrWhiteSpace) || values.Any(x => x.Length > 300))
                {
                    errors.Add($"Row {index}: fill the five required fields and use at most 300 characters per field.");
                    continue;
                }

                var house = Spaces().Replace(values[2], " ").ToUpperInvariant();
                int? age = null;
                if (values[6].Length > 0)
                {
                    if (!int.TryParse(values[6], NumberStyles.None, CultureInfo.InvariantCulture, out var parsed) || parsed is < 18 or > 120)
                    {
                        errors.Add($"Row {index}: age must be between 18 and 120.");
                        continue;
                    }
                    age = parsed;
                }

                if (!serials.Add(values[0]) || (values[5].Length > 0 && !voterIds.Add(values[5])))
                {
                    errors.Add($"Row {index}: duplicate serial number or voter ID.");
                    continue;
                }
                if (!occupants.Add((values[1].ToUpperInvariant(), house)))
                    warnings.Add($"Row {index}: repeated name and house number.");
                if (values[8].Length > 0)
                    warnings.Add($"Row {index}: has a review note.");
                rows.Add(new(values[0], values[1], house, values[3], values[4], Empty(values[5]), age, Empty(values[7]), Empty(values[8])));
            }

            if (rows.Count == 0) errors.Add("No valid voter rows were found.");
            return new(Path.GetFileName(file.FileName), rows, errors, warnings);
        }
        catch (Exception error) when (error is IOException or InvalidDataException or ArgumentException or InvalidOperationException
            or FormatException or NotSupportedException or System.Xml.XmlException or DocumentFormat.OpenXml.Packaging.OpenXmlPackageException)
        {
            return new("", [], ["Could not read this Excel workbook. Start with the template and save it as .xlsx."], []);
        }
    }

    internal static IResult Template(bool telugu)
    {
        using var workbook = new XLWorkbook();
        var sheet = workbook.Worksheets.Add("Voters");
        for (var index = 0; index < Headers.Length; index++)
            sheet.Cell(1, index + 1).Value = Headers[index][telugu ? 1 : 0];
        sheet.Row(1).Style.Font.Bold = true;
        var notes = workbook.Worksheets.Add("Read Me");
        notes.Cell(1, 1).Value = "Use the first sheet. The first five columns are required. Format identifiers and house numbers as text.";
        using var buffer = new MemoryStream();
        workbook.SaveAs(buffer);
        return Results.File(buffer.ToArray(), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            telugu ? "voters-template-te.xlsx" : "voters-template-en.xlsx");
    }

    private static string Header(string value) => Spaces().Replace(value.Trim(), " ").ToUpperInvariant();
    private static string? Empty(string value) => value.Length == 0 ? null : value;

    [GeneratedRegex(@"\s+")]
    private static partial Regex Spaces();
}