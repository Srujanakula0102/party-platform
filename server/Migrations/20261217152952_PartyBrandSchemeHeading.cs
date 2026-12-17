using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace PartyPlatform.Migrations
{
    /// <inheritdoc />
    public partial class PartyBrandSchemeHeading : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<string>(
                name: "SchemeHeadingMode",
                table: "PartyBranding",
                type: "character varying(8)",
                maxLength: 8,
                nullable: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(
                name: "SchemeHeadingMode",
                table: "PartyBranding");
        }
    }
}
