using System;
using Microsoft.EntityFrameworkCore.Migrations;
using Npgsql.EntityFrameworkCore.PostgreSQL.Metadata;

#nullable disable

namespace PartyPlatform.Migrations
{
    /// <inheritdoc />
    public partial class PartyBrandPersonalization : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "PartyBranding",
                columns: table => new
                {
                    Id = table.Column<int>(type: "integer", nullable: false)
                        .Annotation("Npgsql:ValueGenerationStrategy", NpgsqlValueGenerationStrategy.IdentityByDefaultColumn),
                    PartyName = table.Column<string>(type: "character varying(120)", maxLength: 120, nullable: true),
                    Logo = table.Column<byte[]>(type: "bytea", nullable: true),
                    LogoMediaType = table.Column<string>(type: "character varying(24)", maxLength: 24, nullable: true),
                    Revision = table.Column<Guid>(type: "uuid", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_PartyBranding", x => x.Id);
                });

            migrationBuilder.InsertData(
                table: "PartyBranding",
                columns: new[] { "Id", "Logo", "LogoMediaType", "PartyName", "Revision" },
                values: new object[] { 1, null, null, null, new Guid("00000000-0000-0000-0000-000000000000") });
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "PartyBranding");
        }
    }
}
