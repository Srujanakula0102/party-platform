using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace PartyPlatform.Migrations
{
    /// <inheritdoc />
    public partial class WhatsAppTestMessagesAndFilters : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.RenameColumn(
                name: "AudioHash",
                table: "TestCallBatches",
                newName: "ContentHash");

            migrationBuilder.AddColumn<string>(
                name: "Channel",
                table: "TestCallBatches",
                type: "text",
                nullable: false,
                defaultValue: "PhoneCall");

            migrationBuilder.AddColumn<string>(
                name: "FilterSnapshot",
                table: "TestCallBatches",
                type: "text",
                nullable: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(
                name: "Channel",
                table: "TestCallBatches");

            migrationBuilder.DropColumn(
                name: "FilterSnapshot",
                table: "TestCallBatches");

            migrationBuilder.RenameColumn(
                name: "ContentHash",
                table: "TestCallBatches",
                newName: "AudioHash");
        }
    }
}
