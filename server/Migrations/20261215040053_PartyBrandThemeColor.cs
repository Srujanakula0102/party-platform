using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace PartyPlatform.Migrations
{
    /// <inheritdoc />
    public partial class PartyBrandThemeColor : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<string>(
                name: "ThemeColor",
                table: "PartyBranding",
                type: "character varying(7)",
                maxLength: 7,
                nullable: true);

        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(
                name: "ThemeColor",
                table: "PartyBranding");
        }
    }
}
